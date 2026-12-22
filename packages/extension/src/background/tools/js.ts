import { HelmError, shortUrl, truncate } from "@helm/shared";
import { NAV_LOAD_TIMEOUT_MS } from "../core/config.ts";
import { store } from "../core/store.ts";
import { currentTab } from "../services/agent-tabs.ts";
import { readHookLogs } from "../services/console.ts";
import {
  bare,
  cookieScope,
  cookieUrl,
  guardSensitiveHosts,
  hostOf,
  receives,
  requireInScope,
  requireWritable,
} from "../services/cookies.ts";
import { evalInTab } from "../services/eval.ts";
import { getTab, navCount, sendStable, snapshotText, viewer, waitForCommit, waitForLoad } from "../services/page.ts";
import { guardScript, ok } from "./common.ts";
import { byAction, say, type ToolSpecs } from "./types.ts";

function fmtValue(v: unknown): string {
  if (v === undefined || v === "undefined") return "undefined";
  if (typeof v === "string") return v;
  return JSON.stringify(v, null, 2);
}

export const jsTools = {
  browser_eval: {
    describe: (a) => {
      const code = truncate(a.code.replace(/\s+/g, " "), 50);
      return say(`Running JS: ${code}`, `Ran JS: ${code}`);
    },
    scope: "tab",
    caps: ["script"],
    async run(a, ctx) {
      await guardScript(ctx, a.code, a.frameId);
      const v = await evalInTab(ctx.tabId, a.code, a.frameId ?? 0);
      const text = fmtValue(v);
      return ok(
        text.length > 50_000 ? `${text.slice(0, 50_000)}\n… [truncated]` : text,
        `Ran JS → ${truncate(text.replace(/\s+/g, " "), 40)}`,
      );
    },
  },

  browser_inject: {
    describe: (a) =>
      a.css !== undefined || a.remove ? say("Injecting CSS", "Injected CSS") : say("Injecting a script", "Injected a script"),
    scope: "tab",
    caps: ["script"],
    async run(a, ctx) {
      if (a.js) await guardScript(ctx, a.js);
      const out: string[] = [];
      if (a.css !== undefined || a.remove) {
        await sendStable(ctx.tabId, 0, "injectCss", { css: a.css ?? "", remove: Boolean(a.remove) });
        out.push(a.remove ? "Removed injected CSS." : `Injected ${a.css?.length ?? 0} chars of CSS.`);
      }
      if (a.js) {
        const v = await evalInTab(ctx.tabId, a.js);
        out.push(`Ran script → ${truncate(fmtValue(v), 300)}`);
      }
      if (!out.length) throw new HelmError("INVALID_ARGS", "Give css, js, or remove:true.");
      return ok(out.join("\n"));
    },
  },

  browser_console: {
    describe: (a) =>
      a.action === "clear" ? say("Clearing the console", "Cleared the console") : say("Reading the console", "Read the console"),
    scope: "tab",
    async run(a, ctx) {
      if (a.action === "clear") {
        await readHookLogs(ctx.tabId, true);
        return ok("Console buffer cleared.");
      }
      let list = await readHookLogs(ctx.tabId, false);
      const level = a.level ?? "all";
      if (level !== "all") list = list.filter((e) => e.level === level);
      if (a.pattern) {
        const p = a.pattern.toLowerCase();
        list = list.filter((e) => e.text.toLowerCase().includes(p));
      }
      const limit = a.limit ?? 100;
      const shown = list.slice(-limit);
      if (!shown.length)
        return ok(
          `No console messages${level !== "all" ? ` at level ${level}` : ""} since Helm attached to this page.`,
          "Read console (empty)",
        );
      const lines = shown.map(
        (e) =>
          `${new Date(e.at).toISOString().slice(11, 23)} ${e.level.toUpperCase().padEnd(5)} ${e.text}${e.stack ? `\n    ${e.stack.split("\n").join("\n    ")}` : ""}`,
      );
      return ok(
        `${list.length > shown.length ? `(last ${shown.length} of ${list.length})\n` : ""}${lines.join("\n")}`,
        `Read ${shown.length} console message(s)`,
      );
    },
  },

  browser_cookies: {
    describe: (a) =>
      byAction(a.action, {
        list: ["Listing cookies", "Listed cookies"],
        set: ["Setting a cookie", "Set a cookie"],
        remove: ["Removing a cookie", "Removed a cookie"],
        clear: ["Clearing cookies", "Cleared cookies"],
      }),
    scope: "none",
    async run(a, ctx) {
      let url = a.url ?? a.cookie?.url;
      if (!url && !a.domain) {
        // default to the site of the tab Helm used last
        const tabId = currentTab(ctx);
        if (tabId !== undefined) url = (await getTab(tabId).catch(() => null))?.url;
      }
      if (!url && !a.domain) throw new HelmError("INVALID_ARGS", "Give url or domain (no Helm tab to default to).");
      const scope = await cookieScope();
      const asked = url ? hostOf(url) : (a.domain as string);
      requireInScope(asked, scope);
      const filter: chrome.cookies.GetAllDetails = {};
      if (url) filter.url = url;
      if (a.domain) filter.domain = a.domain;
      if (a.name) filter.name = a.name;
      const visible = async () => {
        const list = (await chrome.cookies.getAll(filter)).filter((c) => scope.some((s) => receives(s.host, c)));
        await guardSensitiveHosts([asked, ...list.map((c) => c.domain)], scope, ctx.agent, ctx.signal);
        return list;
      };
      if (a.action === "list") {
        const list = await visible();
        if (!list.length) return ok(`No cookies for ${url ? shortUrl(url) : a.domain}.`);
        return ok(
          list
            .map(
              (c) =>
                `${c.name}=${truncate(c.value, 120)}  · ${c.domain}${c.path} ${c.secure ? "secure " : ""}${c.httpOnly ? "httpOnly " : ""}${c.sameSite} ${c.session ? "session" : `exp ${new Date((c.expirationDate ?? 0) * 1000).toISOString().slice(0, 10)}`}`,
            )
            .join("\n"),
          `Listed ${list.length} cookie(s)`,
        );
      }
      if (a.action === "set") {
        if (!a.cookie) throw new HelmError("INVALID_ARGS", "set needs cookie {name, value, url|domain}.");
        const c = a.cookie;
        const curl = c.url ?? url ?? (c.domain ? `https://${bare(c.domain)}${c.path ?? "/"}` : undefined);
        if (!curl) throw new HelmError("INVALID_ARGS", "set needs a url or domain.");
        const targets = [hostOf(curl), ...(c.domain ? [c.domain] : [])];
        for (const t of targets) requireInScope(t, scope);
        requireWritable([c.domain ? { domain: c.domain } : { domain: hostOf(curl), hostOnly: true }]);
        await guardSensitiveHosts(targets, scope, ctx.agent, ctx.signal);
        const r = await chrome.cookies.set({
          url: curl,
          name: c.name,
          value: c.value,
          domain: c.domain,
          path: c.path,
          secure: c.secure,
          httpOnly: c.httpOnly,
          sameSite: c.sameSite,
          expirationDate: c.expirationDate,
        });
        if (!r) throw new HelmError("INVALID_ARGS", "The browser rejected the cookie (check domain/secure/sameSite).");
        return ok(`Set cookie ${r.name} on ${r.domain}${r.path}.`);
      }
      if (a.action === "remove" && !a.name) throw new HelmError("INVALID_ARGS", "remove needs name (use action clear to remove all).");
      const list = await visible();
      const targets = a.action === "remove" && a.name ? list.filter((c) => c.name === a.name) : list;
      requireWritable(targets);
      for (const c of targets) await chrome.cookies.remove({ url: cookieUrl(c), name: c.name, storeId: c.storeId });
      return ok(`Removed ${targets.length} cookie(s).`);
    },
  },

  browser_storage: {
    describe: (a) => {
      const where = `${a.area} storage`;
      return a.action === "set"
        ? say(`Writing ${where}`, `Wrote ${where}`)
        : a.action === "remove" || a.action === "clear"
          ? say(`Clearing ${where}`, `Cleared ${where}`)
          : say(`Reading ${where}`, `Read ${where}`);
    },
    scope: "tab",
    changes: (a) => a.action === "set" || a.action === "remove" || a.action === "clear",
    async run(a, ctx) {
      const r = await sendStable(ctx.tabId, 0, "storage", a, 20_000);
      return ok(r.text);
    },
  },

  browser_checkpoint: {
    describe: (a) => {
      const name = a.name ? ` "${a.name}"` : "";
      return byAction(a.action, {
        save: [`Saving checkpoint${name}`, `Saved checkpoint${name}`],
        restore: [`Restoring checkpoint${name}`, `Restored checkpoint${name}`],
        delete: [`Deleting checkpoint${name}`, `Deleted checkpoint${name}`],
        list: ["Listing checkpoints", "Listed checkpoints"],
      });
    },
    scope: "tab",
    changes: (a) => a.action === "restore",
    run: (a, ctx) =>
      withCheckpoints(async (all) => {
        if (a.action === "list") {
          const names = Object.entries(all);
          if (!names.length) return ok("No checkpoints saved.");
          return ok(
            names
              .map(([n, c]) => `${n} - ${shortUrl(c.url)} · ${c.cookies.length} cookies · ${new Date(c.at).toISOString().slice(0, 16)}`)
              .join("\n"),
          );
        }
        const name = a.name ?? "";
        if (a.action === "delete") {
          delete all[name];
          return ok(`Deleted checkpoint "${name}".`);
        }
        if (a.action === "save") {
          const tab = await getTab(ctx.tabId);
          if (!tab.url) throw new HelmError("NO_TAB", "The tab has no URL.");
          const cookies = await chrome.cookies.getAll({ url: tab.url });
          const storage = await sendStable(ctx.tabId, 0, "storageDump", {});
          all[name] = { url: tab.url, cookies, local: storage.local, session: storage.session, at: Date.now() };
          return ok(
            `Saved checkpoint "${name}": ${shortUrl(tab.url)} · ${cookies.length} cookies · ${Object.keys(storage.local).length} localStorage · ${Object.keys(storage.session).length} sessionStorage keys.`,
            `Saved checkpoint "${name}"`,
          );
        }
        const cp = all[name];
        if (!cp) throw new HelmError("INVALID_ARGS", `No checkpoint named "${name}".`, "Use action list to see saved checkpoints.");
        await restoreCheckpoint(cp, ctx.tabId, ctx.agent, ctx.signal);
        return ok(
          `Restored checkpoint "${name}".\n\n${await snapshotText(ctx.tabId, { seenBy: viewer(ctx) })}`,
          `Restored checkpoint "${name}"`,
        );
      }),
  },
} satisfies ToolSpecs;

interface Checkpoint {
  url: string;
  cookies: chrome.cookies.Cookie[];
  local: Record<string, string>;
  session: Record<string, string>;
  at: number;
}

const CHECKPOINTS_KEY = "checkpoints";
let checkpointLock: Promise<unknown> = Promise.resolve();

/**
 * Read-modify-write of the saved checkpoints, one at a time (saves on different tabs run in
 * parallel queues and would otherwise overwrite each other). Writes back only if `fn` succeeds.
 */
function withCheckpoints<T>(fn: (all: Record<string, Checkpoint>) => Promise<T>): Promise<T> {
  const run = checkpointLock.then(async () => {
    const all = ((await chrome.storage.local.get(CHECKPOINTS_KEY))[CHECKPOINTS_KEY] ?? {}) as Record<string, Checkpoint>;
    const before = JSON.stringify(all);
    const out = await fn(all);
    if (JSON.stringify(all) !== before) await chrome.storage.local.set({ [CHECKPOINTS_KEY]: all });
    return out;
  });
  checkpointLock = run.catch(() => {});
  return run;
}

/**
 * Put a tab back into a saved state. Cookies get the same consent model as browser_cookies: the
 * checkpoint's site must be one Helm may act on, sensitive sites need their approval, and only
 * cookies that site would receive are removed or restored.
 */
async function restoreCheckpoint(cp: Checkpoint, tabId: number, agent: string, signal: AbortSignal): Promise<void> {
  const host = hostOf(cp.url);
  const scope = await cookieScope();
  requireInScope(host, scope);
  await guardSensitiveHosts([host, ...cp.cookies.map((c) => c.domain)], scope, agent, signal);
  requireWritable([{ domain: host, hostOnly: true }, ...cp.cookies.filter((c) => receives(host, c))]);
  for (const c of await chrome.cookies.getAll({ url: cp.url })) {
    if (receives(host, c)) await chrome.cookies.remove({ url: cookieUrl(c), name: c.name, storeId: c.storeId });
  }
  for (const c of cp.cookies) {
    if (!receives(host, c)) continue;
    await chrome.cookies
      .set({
        url: cookieUrl(c),
        name: c.name,
        value: c.value,
        domain: c.hostOnly ? undefined : c.domain,
        path: c.path,
        secure: c.secure,
        httpOnly: c.httpOnly,
        sameSite: c.sameSite,
        expirationDate: c.session ? undefined : c.expirationDate,
        storeId: c.storeId,
      })
      .catch(() => {});
  }
  // storage: load the origin, write storage, then land on the saved URL
  const tab = await getTab(tabId);
  const sameOrigin = (() => {
    try {
      return new URL(tab.url ?? "").origin === new URL(cp.url).origin;
    } catch {
      return false;
    }
  })();
  const go = async () => {
    const before = navCount.get(tabId) ?? 0;
    await chrome.tabs.update(tabId, { url: cp.url });
    await waitForCommit(tabId, before, signal);
    await waitForLoad(tabId, NAV_LOAD_TIMEOUT_MS);
  };
  if (!sameOrigin) await go();
  await sendStable(tabId, 0, "storageLoad", { local: cp.local, session: cp.session });
  await go();
  store.lastSnapshot.delete(tabId);
}
