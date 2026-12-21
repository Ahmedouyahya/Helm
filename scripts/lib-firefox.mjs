// Runs Firefox with the unpacked extension in a throwaway profile, and evaluates code in the extension's
// background page. Used by the E2E suite; speaks Firefox's own remote debugging protocol (the one web-ext uses),
// because WebDriver cannot reach an extension's background page.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** @returns {string | null} */
export function findFirefox() {
  const c = [
    process.env.HELM_FIREFOX_BIN,
    "/usr/bin/firefox",
    "/usr/bin/firefox-esr",
    "/snap/bin/firefox",
    "/Applications/Firefox.app/Contents/MacOS/firefox",
    "C:\\Program Files\\Mozilla Firefox\\firefox.exe",
  ];
  return c.find((p) => p && existsSync(p)) ?? null;
}

/** Packets are `<byte length>:<json>` in both directions. An actor answers requests in order. */
class Rdp {
  /** @param {net.Socket} socket */
  constructor(socket) {
    this.socket = socket;
    this.buf = Buffer.alloc(0);
    /** @type {Map<string, { resolve: (v: any) => void, reject: (e: Error) => void }[]>} */
    this.waiting = new Map();
    /** @type {Set<(p: any) => void>} */
    this.listeners = new Set();
    socket.on("data", (d) => this.read(d));
    socket.on("close", () => {
      for (const list of this.waiting.values()) for (const w of list) w.reject(new Error("Firefox closed the debugging connection"));
    });
  }

  /** @param {Buffer} d */
  read(d) {
    this.buf = Buffer.concat([this.buf, d]);
    for (;;) {
      const colon = this.buf.indexOf(":");
      if (colon < 0) return;
      const end = colon + 1 + Number(this.buf.toString("latin1", 0, colon));
      if (this.buf.length < end) return;
      const p = JSON.parse(this.buf.toString("utf8", colon + 1, end));
      this.buf = this.buf.subarray(end);
      // an event carries a type; an answer does not
      const waiter = p.type && !p.error ? undefined : this.waiting.get(p.from)?.shift();
      if (!waiter) for (const fn of this.listeners) fn(p);
      else if (p.error) waiter.reject(new Error(`${p.error}: ${p.message ?? ""}`));
      else waiter.resolve(p);
    }
  }

  /** @param {string} to @param {string} type @param {object} [args] @returns {Promise<any>} */
  request(to, type, args = {}) {
    const body = Buffer.from(JSON.stringify({ to, type, ...args }));
    this.socket.write(Buffer.concat([Buffer.from(`${body.length}:`), body]));
    return new Promise((resolve, reject) => {
      const list = this.waiting.get(to) ?? [];
      list.push({ resolve, reject });
      this.waiting.set(to, list);
    });
  }

  /** The next event `match` accepts. @param {(p: any) => boolean} match @returns {Promise<any>} */
  event(match, ms = 10_000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.listeners.delete(fn);
        reject(new Error("no answer from Firefox"));
      }, ms);
      /** @param {any} p */
      const fn = (p) => {
        if (!match(p)) return;
        clearTimeout(timer);
        this.listeners.delete(fn);
        resolve(p);
      };
      this.listeners.add(fn);
    });
  }
}

/** @returns {Promise<number>} */
function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = /** @type {net.AddressInfo} */ (s.address());
      s.close(() => resolve(port));
    });
  });
}

/**
 * @param {{ extDir: string, headful?: boolean, prefs?: Record<string, string | number | boolean> }} o
 */
export async function launchFirefox({ extDir, headful = false, prefs = {} }) {
  const bin = findFirefox();
  if (!bin) throw new Error("Firefox not found; set HELM_FIREFOX_BIN");
  const profile = mkdtempSync(join(tmpdir(), "helm-e2e-ff-"));
  const downloads = mkdtempSync(join(tmpdir(), "helm-e2e-dl-"));
  const all = {
    "devtools.debugger.remote-enabled": true,
    "devtools.debugger.prompt-connection": false,
    "devtools.chrome.enabled": true,
    "browser.shell.checkDefaultBrowser": false,
    "browser.startup.homepage_override.mstone": "ignore",
    "browser.startup.page": 0,
    "browser.aboutwelcome.enabled": false,
    "datareporting.policy.dataSubmissionEnabled": false,
    "toolkit.telemetry.reportingpolicy.firstRun": false,
    "app.update.enabled": false,
    "app.normandy.enabled": false,
    "browser.download.folderList": 2,
    "browser.download.dir": downloads,
    "browser.download.useDownloadDir": true,
    ...prefs,
  };
  writeFileSync(
    join(profile, "user.js"),
    Object.entries(all)
      .map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`)
      .join("\n"),
  );
  const port = await freePort();
  const proc = spawn(
    bin,
    [
      "--no-remote",
      "--profile",
      profile,
      "--start-debugger-server",
      String(port),
      "--width=1280",
      "--height=900",
      ...(headful ? [] : ["--headless"]),
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"], detached: true, env: { ...process.env, MOZ_CRASHREPORTER_DISABLE: "1" } },
  );
  let output = "";
  for (const s of [proc.stdout, proc.stderr]) s.on("data", (d) => (output = (output + d).slice(-20_000)));

  const kill = async () => {
    const group = (/** @type {NodeJS.Signals} */ sig) => {
      try {
        process.kill(-(/** @type {number} */ (proc.pid)), sig);
      } catch {}
    };
    group("SIGTERM");
    const exited = new Promise((r) => (proc.exitCode !== null ? r(null) : proc.once("exit", r)));
    await Promise.race([exited, sleep(4000)]);
    group("SIGKILL");
    await sleep(200);
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    rmSync(downloads, { recursive: true, force: true });
  };

  /** @returns {Promise<Rdp>} */
  const connect = async () => {
    for (let i = 0; i < 150; i++) {
      const socket = await new Promise((resolve) => {
        const s = net.connect(port, "127.0.0.1");
        s.once("connect", () => resolve(s));
        s.once("error", () => resolve(null));
      });
      if (socket) {
        const rdp = new Rdp(socket);
        await rdp.event((p) => p.from === "root");
        return rdp;
      }
      await sleep(100);
    }
    throw new Error(`Firefox did not open its debugging port:\n${output.slice(-2000)}`);
  };

  try {
    let rdp = await connect();
    const { addonsActor } = await rdp.request("root", "getRoot");
    const { addon } = await rdp.request(addonsActor, "installTemporaryAddon", { addonPath: extDir, openDevTools: false });

    /** @type {string | null} */
    let consoleActor = null;
    const attach = async () => {
      const { addons } = await rdp.request("root", "listAddons");
      const actor = addons.find((/** @type {any} */ a) => a.id === addon.id)?.actor;
      if (!actor) throw new Error("the extension is not installed");
      const watcher = await rdp.request(actor, "getWatcher", { isServerTargetSwitchingEnabled: true });
      const found = rdp.event(
        (p) => p.type === "target-available-form" && /_generated_background_page|background/.test(p.target?.url ?? ""),
      );
      await rdp.request(watcher.actor, "watchTargets", { targetType: "frame" });
      consoleActor = (await found).target.consoleActor;
    };
    await attach();

    /**
     * Run code on a console actor. The answer is an event of its own, which may come before the request returns.
     * @param {string} actor @param {string} text @returns {Promise<any>}
     */
    const evaluate = async (actor, text) => {
      /** @type {any[]} */
      const early = [];
      const keep = (/** @type {any} */ p) => p.type === "evaluationResult" && early.push(p);
      rdp.listeners.add(keep);
      try {
        const { resultID } = await rdp.request(actor, "evaluateJSAsync", { text, mapped: { await: true } });
        return (
          early.find((p) => p.resultID === resultID) ??
          (await rdp.event((p) => p.type === "evaluationResult" && p.resultID === resultID, 60_000))
        );
      } finally {
        rdp.listeners.delete(keep);
      }
    };

    /**
     * Evaluate an expression in the background page, awaiting it if it is a promise.
     * @param {string} expression
     */
    const evalSw = async (expression) => {
      if (!consoleActor) await attach();
      const actor = /** @type {string} */ (consoleActor);
      // the result crosses as JSON, so it does not need the protocol's object previews
      const text = `(async () => { const v = await (${expression}); return JSON.stringify({ v }); })()`;
      const r = await evaluate(actor, text);
      if (r.hasException || r.topLevelAwaitRejected) throw new Error(`background eval failed: ${JSON.stringify(r.exceptionMessage ?? r)}`);
      let json = r.result;
      if (json?.type === "longString") json = (await rdp.request(json.actor, "substring", { start: 0, end: json.length })).substring;
      return JSON.parse(json).v;
    };

    /**
     * Evaluate an expression in the browser's own process, for what only the user can do by clicking.
     * @param {string} expression
     */
    const evalChrome = async (expression) => {
      const { processDescriptor } = await rdp.request("root", "getProcess", { id: 0 });
      const { process: target } = await rdp.request(processDescriptor.actor, "getTarget");
      const text = `(async () => { const v = await (${expression}); return JSON.stringify({ v }); })()`;
      const r = await evaluate(target.consoleActor, text);
      if (r.hasException || r.topLevelAwaitRejected) throw new Error(`browser eval failed: ${JSON.stringify(r.exceptionMessage ?? r)}`);
      let json = r.result;
      if (json?.type === "longString") json = (await rdp.request(json.actor, "substring", { start: 0, end: json.length })).substring;
      return JSON.parse(json).v;
    };

    return {
      /** Give the extension an optional permission, as the user would in Firefox's own prompt. @param {string} name */
      grant: (name) =>
        evalChrome(
          `ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs").ExtensionPermissions.add(${JSON.stringify(addon.id)}, { permissions: [${JSON.stringify(name)}], origins: [], data_collection: [] }, WebExtensionPolicy.getByID(${JSON.stringify(addon.id)}).extension)`,
        ),
      proc,
      profile,
      downloads,
      evalSw,
      evalChrome,
      /** Real input for the tab in front, as from the user's own mouse and keyboard. @param {{ x: number, y: number } | { key: string } | { text: string }} what */
      input: (what) =>
        evalChrome(`(async () => {
          const what = ${JSON.stringify(what)};
          const w = Services.wm.getMostRecentWindow("navigator:browser");
          const b = w.gBrowser.selectedBrowser;
          b.focus();
          if ("x" in what) {
            const r = b.getBoundingClientRect();
            for (const type of ["mousemove", "mousedown", "mouseup"]) {
              const at = [type, r.x + what.x, r.y + what.y];
              if (w.windowUtils.sendMouseEvent) w.windowUtils.sendMouseEvent(...at, 0, type === "mousemove" ? 0 : 1, 0);
              else w.synthesizeMouseEvent(...at, { button: 0, clickCount: type === "mousemove" ? 0 : 1 });
            }
            return;
          }
          const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
          tip.beginInputTransactionForTests(w);
          for (const key of "key" in what ? [what.key] : [...what.text]) {
            const e = new w.KeyboardEvent("", { key, code: key.length > 1 ? key : "" });
            tip.keydown(e);
            tip.keyup(e);
          }
        })()`),
      output: () => output,
      /** Drop the debugger: while it is attached Firefox never suspends the background page. */
      detach: () => {
        rdp.socket.destroy();
        consoleActor = null;
      },
      reattach: async () => {
        rdp = await connect();
        await attach();
      },
      close: async () => {
        rdp.socket.destroy();
        await kill();
      },
    };
  } catch (e) {
    await kill();
    throw e;
  }
}
