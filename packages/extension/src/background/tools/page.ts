import { capText, diffSnapshots, HelmError, shortUrl, truncate } from "@helm/shared";
import { siteOf, store } from "../core/store.ts";
import { evalInTab } from "../services/eval.ts";
import { forget, noteMemory, routeMemory, showMemory, siteUrl } from "../services/memory.ts";
import { isNetworkIdle } from "../services/network.ts";
import {
  getTab,
  isScriptable,
  NavLost,
  navCount,
  send,
  sendStable,
  snapshotAfter,
  snapshotText,
  viewer,
  waitForLoad,
} from "../services/page.ts";
import { defaultTab } from "../services/tabs.ts";
import { normalizeUrl, ok, settle, sleep, target, targetName } from "./common.ts";
import { byAction, say, type ToolSpecs } from "./types.ts";

export const pageTools = {
  browser_navigate: {
    describe: (a) => say(`Navigating to ${shortUrl(a.url)}`, `Navigated to ${shortUrl(a.url)}`),
    scope: "tab",
    async run(a, ctx) {
      const url = normalizeUrl(a.url);
      const before = navCount.get(ctx.tabId) ?? 0;
      await chrome.tabs.update(ctx.tabId, { url });
      // wait for the commit, then the load
      const deadline = Date.now() + 2000;
      while ((navCount.get(ctx.tabId) ?? 0) === before && Date.now() < deadline) await sleep(25, ctx.signal);
      const loaded = await waitForLoad(ctx.tabId, 30_000);
      await settleDom(ctx.tabId);
      const tab = await getTab(ctx.tabId);
      const head = `Navigated to ${shortUrl(tab.url ?? url, 100)}${loaded ? "" : " (still loading after 30 s)"}.`;
      if (a.snapshot === false) return ok(head, `Navigated to ${shortUrl(tab.url ?? url)}`);
      return ok(`${head}\n\n${await snapshotAfter(ctx.tabId, viewer(ctx))}`, `Navigated to ${shortUrl(tab.url ?? url)}`);
    },
  },

  browser_history: {
    describe: (a) =>
      a.action === "reload"
        ? say("Reloading", "Reloaded")
        : a.action === "back"
          ? say("Going back", "Went back")
          : say("Going forward", "Went forward"),
    scope: "tab",
    async run(a, ctx) {
      const before = navCount.get(ctx.tabId) ?? 0;
      const urlBefore = (await getTab(ctx.tabId)).url;
      if (a.action === "reload") await chrome.tabs.reload(ctx.tabId, { bypassCache: Boolean(a.hard) });
      else await goHistory(ctx.tabId, a.action === "back" ? -1 : 1);
      const deadline = Date.now() + 1500;
      while ((navCount.get(ctx.tabId) ?? 0) === before && (await getTab(ctx.tabId)).url === urlBefore && Date.now() < deadline)
        await sleep(25, ctx.signal);
      if (a.action !== "reload" && (navCount.get(ctx.tabId) ?? 0) === before && (await getTab(ctx.tabId)).url === urlBefore)
        throw new HelmError("NAVIGATION_FAILED", `There is no ${a.action === "back" ? "previous" : "next"} page in this tab's history.`);
      await waitForLoad(ctx.tabId, 30_000);
      await settleDom(ctx.tabId);
      const tab = await getTab(ctx.tabId);
      const verb = a.action === "reload" ? "Reloaded" : a.action === "back" ? "Went back to" : "Went forward to";
      const head = `${verb} ${shortUrl(tab.url ?? "", 100)}.`;
      if (a.snapshot === false) return ok(head);
      return ok(`${head}\n\n${await snapshotAfter(ctx.tabId, viewer(ctx))}`, `${verb} ${shortUrl(tab.url ?? "")}`);
    },
  },

  browser_snapshot: {
    describe: (a) => {
      const what = a.mode === "full" ? "a full snapshot" : "a snapshot";
      return say(`Taking ${what}`, `Took ${what}`);
    },
    scope: "tab",
    async run(a, ctx) {
      const t0 = performance.now();
      const text = await snapshotText(ctx.tabId, { mode: a.mode, ref: a.ref, seenBy: viewer(ctx) });
      const n = (text.match(/^\s*\[e\d+/gm) ?? []).length;
      return ok(text, `Snapshot · ${n} elements · ${Math.round(performance.now() - t0)} ms`);
    },
  },

  browser_read: {
    describe: say("Reading the page", "Read the page"),
    scope: "tab",
    async run(a, ctx) {
      const { frameId, t } = target({ ref: a.ref, selector: a.selector });
      const r = await sendStable(ctx.tabId, frameId, "read", {
        ...t,
        maxChars: a.maxChars,
      });
      return ok(
        `URL: ${r.url}\nTitle: ${r.title}\nSource: ${r.source}\n\n${r.text}`,
        `Read ${r.text.length.toLocaleString()} chars from ${r.source}`,
      );
    },
  },

  browser_inspect: {
    describe: (a) => say(`Inspecting ${targetName(a)}`, `Inspected ${targetName(a)}`),
    scope: "tab",
    async run(a, ctx) {
      const { frameId, t } = target(a);
      const r = await sendStable(ctx.tabId, frameId, "inspect", t);
      return ok(r.text, `Inspected ${r.name}`);
    },
  },

  browser_find: {
    describe: (a) => say(`Finding "${truncate(a.text, 40)}"`, `Searched for "${truncate(a.text, 40)}"`),
    scope: "tab",
    async run(a, ctx) {
      const r = await sendStable(ctx.tabId, 0, "find", a);
      return ok(r.text, `Found ${r.count} match${r.count === 1 ? "" : "es"} for "${a.text}"`);
    },
  },

  browser_extract: {
    describe: (a) => say(`Extracting ${a.kind}`, `Extracted ${a.kind}`),
    scope: "tab",
    async run(a, ctx) {
      const { frameId, t } = target({ ref: a.ref });
      const r = await sendStable(ctx.tabId, frameId, "extract", { kind: a.kind, ...t });
      return ok(capText(r.text, a.maxChars ?? 40_000), `Extracted ${r.count} ${a.kind}`);
    },
  },

  browser_diff: {
    describe: say("Diffing the page", "Diffed the page"),
    scope: "tab",
    async run(_a, ctx) {
      const last = store.lastSnapshot.get(ctx.tabId);
      const prev = last?.session === viewer(ctx) ? last.text : undefined;
      const now = await snapshotText(ctx.tabId, { seenBy: viewer(ctx) });
      if (!prev) return ok(`No earlier snapshot for this tab (it navigated or this is the first look). Current page:\n\n${now}`);
      return ok(diffSnapshots(prev, now), "Diffed the page");
    },
  },

  browser_frames: {
    describe: say("Listing frames", "Listed frames"),
    scope: "tab",
    async run(_a, ctx) {
      const frames = (await chrome.webNavigation.getAllFrames({ tabId: ctx.tabId })) ?? [];
      const byParent = new Map<number, typeof frames>();
      for (const f of frames) {
        const list = byParent.get(f.parentFrameId) ?? [];
        list.push(f);
        byParent.set(f.parentFrameId, list);
      }
      const lines: string[] = [];
      const walk = (parent: number, depth: number) => {
        for (const f of byParent.get(parent) ?? []) {
          lines.push(`${"  ".repeat(depth)}frame ${f.frameId}${f.frameId === 0 ? " (top)" : ""} · ${shortUrl(f.url, 100)}`);
          walk(f.frameId, depth + 1);
        }
      };
      walk(-1, 0);
      return ok(
        `${lines.join("\n")}\n\nTarget a frame's elements with refs like e3@<frameId> (they appear in browser_snapshot).`,
        `Listed ${frames.length} frames`,
      );
    },
  },

  browser_wait_for: {
    describe: (a) => {
      const what = a.text
        ? `"${truncate(a.text, 30)}"`
        : (a.selector ?? a.url ?? (a.networkIdle ? "network idle" : a.textGone ? `"${truncate(a.textGone, 30)}" to go` : "a condition"));
      return say(`Waiting for ${what}`, `Waited for ${what}`);
    },
    scope: "tab",
    caps: (a) => (a.fn !== undefined ? ["script"] : []),
    async run(a, ctx) {
      const timeout = a.timeoutMs ?? 10_000;
      const deadline = Date.now() + timeout;
      const cond = { text: a.text, textGone: a.textGone, selector: a.selector, url: a.url };
      const hasDom = Boolean(a.text || a.textGone || a.selector || a.url);
      let last = "";
      let idleSince = 0;
      for (;;) {
        let met = true;
        if (hasDom) {
          try {
            const tab = await getTab(ctx.tabId);
            if (!isScriptable(tab.url) || tab.status === "loading") met = false;
            else {
              const r = await send(ctx.tabId, 0, "check", cond, 3000);
              met = r.met;
              last = r.why;
            }
          } catch (e) {
            if (!(e instanceof NavLost) && !(e instanceof HelmError && e.code === "TIMEOUT")) throw e;
            met = false;
          }
        }
        if (met && a.fn) {
          try {
            met = Boolean(await evalInTab(ctx.tabId, a.fn, 0));
          } catch {
            met = false;
          }
          if (!met) last = `fn is falsy`;
        }
        if (met && a.networkIdle) {
          if (isNetworkIdle(ctx.tabId)) {
            if (!idleSince) idleSince = Date.now();
            met = Date.now() - idleSince >= 300;
          } else {
            idleSince = 0;
            met = false;
          }
          if (!met) last = "network busy";
        }
        if (met) break;
        if (Date.now() > deadline)
          throw new HelmError(
            "TIMEOUT",
            `Condition not met after ${timeout} ms${last ? ` (${last})` : ""}.`,
            "Take a snapshot to see the current state; adjust the condition or timeoutMs.",
          );
        await sleep(100, ctx.signal);
      }
      const r = await settle(ctx, null, false, a.snapshot);
      return ok(`Condition met.\n${r.text}`.trim(), "Condition met");
    },
  },

  browser_expect: {
    describe: (a) => say(`Checking ${a.assertions.length} expectation(s)`, `Checked ${a.assertions.length} expectation(s)`),
    scope: "tab",
    async run(a, ctx) {
      const r = await sendStable(ctx.tabId, 0, "expect", { assertions: a.assertions });
      const lines = r.results.map((x) => `${x.ok ? "PASS" : "FAIL"} ${x.msg}`);
      const failed = r.results.filter((x) => !x.ok).length;
      if (failed) throw new HelmError("EXPECT_FAILED", `${failed} of ${r.results.length} expectation(s) failed:\n${lines.join("\n")}`);
      return ok(`All ${r.results.length} expectation(s) passed:\n${lines.join("\n")}`, `${r.results.length} expectation(s) passed`);
    },
  },

  browser_memory: {
    describe: (a) =>
      byAction(a.action, {
        show: ["Reading site memory", "Read site memory"],
        route: [`Looking up a route to ${truncate(a.to ?? "", 40)}`, `Looked up a route to ${truncate(a.to ?? "", 40)}`],
        note: ["Saving a note to site memory", "Saved a note to site memory"],
        forget: ["Forgetting site memory", "Forgot site memory"],
      }),
    scope: "none",
    async run(a) {
      // the site named, else the site of the tab the agent is using
      const url = a.site ? siteUrl(a.site) : (await getTab(a.tabId ?? (await defaultTab()))).url;
      if (a.action === "show") return ok(await showMemory(url));
      if (a.action === "route") return ok(await routeMemory(url, a.to ?? ""));
      if (a.action === "note") {
        const tab = a.site ? null : await getTab(a.tabId ?? (await defaultTab()));
        if (tab?.incognito) throw new HelmError("DENIED", "Nothing is remembered for private windows.");
        return ok(await noteMemory(url, a.text ?? "", a.page));
      }
      const site = siteOf(url);
      if (!site) throw new HelmError("INVALID_ARGS", "Give a site, or open a website first.");
      const n = await forget(site);
      return ok(n ? `Forgot everything remembered for ${site}.` : `Nothing was remembered for ${site}.`);
    },
  },
} satisfies ToolSpecs;

/**
 * Back/forward from inside the page. chrome.tabs.goBack skips entries created without a user
 * gesture (Chrome's history intervention), which synthetic clicks produce; history.go() does not.
 */
async function goHistory(tabId: number, delta: number): Promise<void> {
  const tab = await getTab(tabId);
  if (isScriptable(tab.url)) {
    try {
      await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func: (d: number) => history.go(d), args: [delta] });
      return;
    } catch {
      /* fall through */
    }
  }
  await (delta < 0 ? chrome.tabs.goBack(tabId) : chrome.tabs.goForward(tabId)).catch(() => {});
}

/** After a load, give client-rendered pages a moment to paint (pending work done and DOM quiet, cap 2 s). */
export async function settleDom(tabId: number): Promise<void> {
  const tab = await getTab(tabId);
  if (!isScriptable(tab.url)) return;
  await send(tabId, 0, "idle", { afterLoad: true, capMs: 2000 }, 5000).catch(() => {});
}
