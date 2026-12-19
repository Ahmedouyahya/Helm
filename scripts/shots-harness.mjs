// Shared setup for the screenshot scripts: the E2E build in a real headless browser, a fixture
// server, the side panel at side-panel size, and (on request) the bridge with an MCP client.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import WebSocket from "ws";

export const root = fileURLToPath(new URL("..", import.meta.url));
const extDir = join(root, "packages/extension/dist-e2e");
const bridgeEntry = join(root, "packages/bridge/dist/index.js");
const fixtures = join(root, "tests/fixtures");
const EXT_ID = /EXTENSION_ID = "([^"]+)"/.exec(readFileSync(join(root, "packages/shared/src/identity.ts"), "utf8"))?.[1];
/** @param {number} ms */
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  /** @param {string} url */
  constructor(url) {
    this.ws = new WebSocket(url, { perMessageDeflate: false });
    this.id = 0;
    /** @type {Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>} */
    this.pending = new Map();
    this.ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      const p = m.id && this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
    });
  }
  open() {
    return new Promise((r, j) => {
      this.ws.once("open", r);
      this.ws.once("error", j);
    });
  }
  /**
   * @param {string} method
   * @param {object} [params]
   * @param {string} [sessionId]
   * @returns {Promise<any>}
   */
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
}

/**
 * @param {{
 *   out: string;
 *   host?: string;
 *   html?: (text: string) => string;
 * }} opts
 *   host: serve the fixtures under this name (mapped to the local server), so pages read like a real site
 *   html: rewrite each fixture page before it is served (titles, names)
 */
export async function startShots(opts) {
  if (
    spawnSync(process.execPath, [join(root, "packages/extension/build.mjs")], { env: { ...process.env, HELM_E2E: "1" }, stdio: "inherit" })
      .status !== 0
  )
    process.exit(2);
  mkdirSync(opts.out, { recursive: true });

  /** @type {http.Server} */
  const server = await new Promise((r) => {
    const s = http.createServer((req, res) => {
      const p = new URL(req.url ?? "/", "http://x").pathname;
      const file = join(fixtures, p === "/" ? "form.html" : p);
      if (!file.startsWith(fixtures) || !existsSync(file)) return void res.writeHead(404).end();
      const html = extname(file) === ".html";
      res.writeHead(200, { "content-type": html ? "text/html; charset=utf-8" : "text/plain" });
      const body = readFileSync(file);
      res.end(html && opts.html ? opts.html(body.toString("utf8")) : body);
    });
    s.listen(0, "127.0.0.1", () => r(s));
  });
  const serverPort = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
  const base = opts.host ? `http://${opts.host}` : `http://127.0.0.1:${serverPort}`;
  const port = 19000 + Math.floor(Math.random() * 1000);

  const browserBin = [process.env.HELM_BROWSER, "/usr/bin/brave-browser", "/usr/bin/chromium", "/usr/bin/google-chrome"].find(
    (p) => p && existsSync(p),
  );
  if (!browserBin) throw new Error("No Chromium-based browser found; set HELM_BROWSER");
  const profile = mkdtempSync(join(tmpdir(), "helm-shots-"));
  const proc = spawn(
    browserBin,
    [
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--remote-debugging-port=0",
      `--disable-extensions-except=${extDir}`,
      `--load-extension=${extDir}`,
      "--window-size=1280,900",
      "--headless=new",
      ...(opts.host ? [`--host-resolver-rules=MAP ${opts.host} 127.0.0.1:${serverPort}`] : []),
      "about:blank",
    ],
    { stdio: "ignore", detached: true },
  );
  const portFile = join(profile, "DevToolsActivePort");
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await sleep(100);
  const [dport, dpath] = readFileSync(portFile, "utf8").trim().split("\n");
  const cdp = new Cdp(`ws://127.0.0.1:${dport}${dpath}`);
  await cdp.open();

  /** @param {(t: any) => boolean} pred */
  async function target(pred) {
    for (let i = 0; i < 60; i++) {
      const { targetInfos } = await cdp.send("Target.getTargets");
      const t = targetInfos.find(pred);
      if (t) return t;
      await sleep(200);
    }
    throw new Error("target not found");
  }
  /** @param {string} targetId */
  async function attach(targetId) {
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    /** @param {string} expression */
    const evaluate = async (expression) => {
      const r = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    };
    return { sessionId, targetId, evaluate };
  }

  const sw = await attach((await target((t) => t.type === "service_worker" && t.url.startsWith(`chrome-extension://${EXT_ID}/`))).targetId);
  for (let i = 0; i < 50 && !(await sw.evaluate("typeof __helm !== 'undefined'").catch(() => false)); i++) await sleep(100);
  await sw.evaluate(
    `(async () => { await __helm.store.ready; Object.assign(__helm.store.settings, { port: ${port}, notifications: false }); __helm.store.conn.port = ${port}; return true })()`,
  );

  // the panel, at side-panel size
  const { targetId: panelId } = await cdp.send("Target.createTarget", { url: `chrome-extension://${EXT_ID}/panel.html` });
  const panel = await attach(panelId);
  /** @param {number} width @param {number} height */
  const panelSize = (width, height) =>
    cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false }, panel.sessionId);
  await panelSize(400, 820);
  await sleep(800);

  /**
   * @param {string} name
   * @param {{ sessionId: string; targetId?: string }} [who]
   */
  async function shot(name, who = panel) {
    // background tabs pause animation frames: bring the page shown to the front first
    await cdp.send("Target.activateTarget", { targetId: who === panel ? panelId : (who.targetId ?? panelId) });
    await sleep(450);
    const { data } = await cdp.send("Page.captureScreenshot", { format: "png" }, who.sessionId);
    const file = join(opts.out, `${name}.png`);
    writeFileSync(file, Buffer.from(data, "base64"));
    console.log(`shot ${name}`);
    return file;
  }
  /** @param {string} label */
  const clickNav = (label) =>
    panel.evaluate(
      `[...document.querySelectorAll('nav[aria-label="Views"] button')].find(b => b.textContent.includes(${JSON.stringify(label)}))?.click()`,
    );
  /** A page tab at the size a laptop window shows. @param {string} targetId */
  async function page(targetId) {
    const pg = await attach(targetId);
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }, pg.sessionId);
    return pg;
  }

  /** @type {Client | null} */
  let client = null;
  /** Start the bridge and connect an MCP client with this name; returns `call(tool, args)`. @param {string} name */
  async function connectAgent(name) {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [bridgeEntry],
      env: { ...process.env, HELM_PORT: String(port), HELM_LOG_LEVEL: "warn" },
      stderr: "inherit",
    });
    client = new Client({ name, version: "1.0.0" });
    await client.connect(transport);
    await sw.evaluate("__helm.reconnect()");
    for (let i = 0; i < 100 && (await sw.evaluate("__helm.store.conn.status")) !== "connected"; i++) await sleep(100);
    /**
     * @param {string} tool
     * @param {Record<string, unknown>} [args]
     */
    return async (tool, args = {}) => {
      const r = /** @type {{ content: { type: string; text?: string }[] }} */ (
        await /** @type {Client} */ (client).callTool({ name: tool, arguments: args }, undefined, { timeout: 180_000 })
      );
      return r.content
        .filter((c) => c.type === "text")
        .map((c) => c.text)
        .join("\n");
    };
  }
  const disconnectAgent = async () => {
    await client?.close();
    client = null;
  };

  async function close() {
    await disconnectAgent().catch(() => {});
    try {
      process.kill(-(proc.pid ?? 0), "SIGKILL");
    } catch {}
    server.close();
    rmSync(profile, { recursive: true, force: true });
  }

  return { cdp, sw, panel, panelId, panelSize, base, port, target, attach, page, shot, clickNav, connectAgent, disconnectAgent, close };
}
