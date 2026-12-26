import { capText, diffSnapshots, HelmError, quote, READ_CAP, shortUrl, type ToolArgs, truncate } from "@helm/shared";
import { isScriptable } from "../../common/scriptable.ts";
import type { Until } from "../../content/await.ts";
import { NAV_LOAD_TIMEOUT_MS } from "../core/config.ts";
import { forgetFailure, loadFailure } from "../core/load-state.ts";
import { siteOf, store } from "../core/store.ts";
import { frameWith, seconds, untilText, type WaitEnd, waitForPage } from "../services/await.ts";
import { downloadLines, expectDownloads } from "../services/downloads.ts";
import { evalInTab } from "../services/eval.ts";
import { findMemory, forget, goMemory, noteMemory, routeMemory, showMemory, siteUrl } from "../services/memory.ts";
import { codeArrived, isNetworkIdle } from "../services/network.ts";
import {
  childFrames,
  getTab,
  navCount,
  notLoaded,
  pageAfter,
  send,
  sendStable,
  snapshotAfter,
  snapshotText,
  viewer,
  waitForCommit,
  waitForLoad,
} from "../services/page.ts";
import { scrubSecrets } from "../services/secrets.ts";
import { defaultTab } from "../services/tabs.ts";
import { maybeViewer, PDF_TEXT, viewerFile } from "../services/viewer-file.ts";
import { guardScript, normalizeUrl, noteActedOn, ok, pageOf, settle, sleep, target, targetName } from "./common.ts";
import { byAction, type Ctx, type HandlerResult, say, type ToolSpecs } from "./types.ts";

const notMet = (ms: number, why: string) =>
  new HelmError(
    "TIMEOUT",
    `Condition not met after ${ms} ms${why ? ` (${why})` : ""}.`,
    "Take a snapshot to see the current state; adjust the condition or timeoutMs.",
  );

function waitText(a: ToolArgs<"browser_wait_for">): string {
  const { text, textGone, selector, label, url } = a;
  if (text || textGone || selector || label || url) return untilText({ text, textGone, selector, label, url });
  if (a.any?.length) return a.any.map(untilText).join(" or ");
  return a.change ? "a change" : a.networkIdle ? "network idle" : "a condition";
}

/** How long a named value may take to show up, and how long it may be. */
const VALUE_WAIT_MS = 8_000;
const VALUE_CHARS = 500;

/** Read one value under a name. It may still be on its way (an order number after "Buy"), so an empty one is waited for. */
/**
 * The stretch of a page's text that was asked for. Cut only what scrubSecrets has been over: half a saved
 * value is not recognised, and reading on from inside it would give it away.
 */
function part(whole: string, from: number, max: number): string {
  const left = whole.length - from - max;
  if (left > 0) return `${whole.slice(from, from + max)}\n… [truncated ${left} chars; read on with offset:${from + max}]`;
  return whole.slice(from) || "(no readable text)";
}

async function readValue(name: string, a: { ref?: string; selector?: string; match?: string }, ctx: Ctx): Promise<HandlerResult> {
  if (a.match !== undefined) {
    try {
      new RegExp(a.match);
    } catch (e) {
      throw new HelmError("INVALID_ARGS", `match is not a regular expression: ${(e as Error).message}`);
    }
  }
  const until = Date.now() + VALUE_WAIT_MS;
  let { frameId, t } = target({ ref: a.ref, selector: a.selector });
  let last: unknown;
  let got: { value: string; place?: string } | undefined;
  while (!got) {
    ctx.signal.throwIfAborted();
    // a selector may be inside a frame; a page of its own is looked at first
    if (a.selector && !a.ref) frameId = (await frameWith(ctx.tabId, { selector: a.selector }, 0, ctx.signal).catch(() => null)) ?? 0;
    const r = await sendStable(ctx.tabId, frameId, "read", { ...t, match: a.match, value: true }).catch((e) => {
      last = e;
      return null;
    });
    if (r?.value) got = { value: scrubSecrets(r.value), place: r.place };
    else if (Date.now() > until) break;
    else await sleep(200, ctx.signal);
  }
  if (!got) {
    if (last instanceof HelmError && last.code !== "ELEMENT_NOT_FOUND") throw last;
    const where = targetName(a) || "the page";
    throw new HelmError(
      "ELEMENT_NOT_FOUND",
      a.match ? `Nothing in ${where} matches ${a.match}.` : `${where} has no text to read.`,
      "Look with browser_read without as, then correct the selector or the expression.",
    );
  }
  if (got.value.length > VALUE_CHARS)
    throw new HelmError(
      "INVALID_ARGS",
      `That is ${got.value.length} characters of text; a named value has at most ${VALUE_CHARS}.`,
      "Name a smaller element, or pick the part you need with match.",
    );
  // a flow finds the place by its path: what an element like this is called is the value itself
  if (got.place) noteActedOn(ctx.activityId, { role: "text", name: "", selector: got.place });
  return {
    ...ok(`{{${name}}} = ${quote(got.value)}`, `Read {{${name}}}: ${truncate(got.value, 60)}`),
    value: { name, value: got.value },
  };
}

export const pageTools = {
  browser_navigate: {
    describe: (a) => say(`Navigating to ${shortUrl(a.url)}`, `Navigated to ${shortUrl(a.url)}`),
    scope: "tab",
    changes: false,
    async run(a, ctx) {
      const url = normalizeUrl(a.url);
      const before = navCount.get(ctx.tabId) ?? 0;
      const from = (await getTab(ctx.tabId)).url ?? "";
      forgetFailure(ctx.tabId);
      const since = Date.now();
      const over = await expectDownloads(ctx.tabId, ctx, from, url);
      // going to another #part of the same page replaces nothing, so there is no commit to wait for
      const samePage = url.includes("#") && url !== from && url.split("#")[0] === from.split("#")[0];
      let note = "";
      try {
        await chrome.tabs.update(ctx.tabId, { url });
        if (!samePage) await waitForCommit(ctx.tabId, before, ctx.signal);
        note = await arrived(ctx.tabId, await waitForLoad(ctx.tabId, NAV_LOAD_TIMEOUT_MS));
      } finally {
        // also when no page came: left open, the user's own downloads from this site would count as the agent's
        over();
      }
      const tab = await getTab(ctx.tabId);
      if (!samePage && (navCount.get(ctx.tabId) ?? 0) === before && tab.url === from && url !== from)
        return ok(`${await noPage(url, ctx.tabId, since)}\nThe tab still shows ${shortUrl(from, 100)}.`, `${shortUrl(url)} was not a page`);
      const head = `Navigated to ${shortUrl(tab.url ?? url, 100)}${note}.`;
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
    changes: false,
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
      const note = await arrived(ctx.tabId, await waitForLoad(ctx.tabId, NAV_LOAD_TIMEOUT_MS));
      const tab = await getTab(ctx.tabId);
      const verb = a.action === "reload" ? "Reloaded" : a.action === "back" ? "Went back to" : "Went forward to";
      const head = `${verb} ${shortUrl(tab.url ?? "", 100)}${note}.`;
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
    describe: (a) => (a.as ? say(`Reading {{${a.as}}}`, `Read {{${a.as}}}`) : say("Reading the page", "Read the page")),
    scope: "tab",
    async run(a, ctx) {
      if (a.as) return readValue(a.as, a, ctx);
      const { frameId, t } = target({ ref: a.ref, selector: a.selector });
      const r = await sendStable(ctx.tabId, frameId, "read", t).catch(async (e) => {
        const file = maybeViewer(e) && !a.ref && !a.selector ? await viewerFile(ctx.tabId) : null;
        if (!file) throw e;
        const tab = await getTab(ctx.tabId);
        const text = file.kind === "pdf" ? PDF_TEXT : file.text;
        return { text, source: file.kind === "pdf" ? "PDF viewer" : "JSON file", url: tab.url ?? "", title: tab.title ?? "", pdf: false };
      });
      const text = r.pdf ? PDF_TEXT : part(scrubSecrets(r.text), a.offset ?? 0, a.maxChars ?? READ_CAP);
      return ok(
        `URL: ${r.url}\nTitle: ${r.title}\nSource: ${r.source}\n\n${text}`,
        `Read ${text.length.toLocaleString()} chars from ${r.source}`,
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
      const top = await sendStable(ctx.tabId, 0, "find", a);
      const limit = a.limit ?? 20;
      // the page itself first; its frames are searched while there is room for more
      const frames = top.count < limit ? await childFrames(ctx.tabId) : [];
      const inside = await Promise.all(
        frames.map(async (f) => {
          const r = await send(ctx.tabId, f.frameId, "find", { ...a, limit: limit - top.count }, 2500).catch(() => null);
          return r?.count ? { count: r.count, text: r.text.replace(/^\[(e\d+)\]/gm, `[$1@${f.frameId}]`), url: f.url } : null;
        }),
      );
      const found = inside.filter((r) => r !== null);
      const count = found.reduce((n, r) => n + r.count, top.count);
      const text = [top.count || !found.length ? top.text : "", ...found.map((r) => `In the frame ${shortUrl(r.url, 80)}:\n${r.text}`)];
      return ok(text.filter(Boolean).join("\n"), `Found ${count} match${count === 1 ? "" : "es"} for "${a.text}"`);
    },
  },

  browser_extract: {
    describe: (a) => say(`Extracting ${a.kind}`, `Extracted ${a.kind}`),
    scope: "tab",
    async run(a, ctx) {
      const { frameId, t } = target({ ref: a.ref });
      const r = await sendStable(ctx.tabId, frameId, "extract", { kind: a.kind, ...t });
      return ok(capText(scrubSecrets(r.text), a.maxChars ?? 40_000), `Extracted ${r.count} ${a.kind}`);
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
      const what = waitText(a);
      return say(`Waiting for ${what}`, `Waited for ${what}`);
    },
    scope: "tab",
    changes: (a) => a.fn !== undefined,
    caps: (a) => (a.fn !== undefined ? ["script"] : []),
    async run(a, ctx) {
      const { text, textGone, selector, label, url } = a;
      const own = { text, textGone, selector, label, url };
      const any = [...(Object.values(own).some(Boolean) ? [own] : []), ...(a.any ?? [])];
      if (!any.length && !a.change && !a.networkIdle && !a.fn)
        throw new HelmError("INVALID_ARGS", "Say what to wait for: text, textGone, selector, label, url, any, change, networkIdle or fn.");
      if (any.some((u) => !Object.values(u).some(Boolean))) throw new HelmError("INVALID_ARGS", "An entry of any is empty.");
      const timeout = a.timeoutMs ?? 10_000;
      let deadline = Date.now() + timeout;
      let seen: WaitEnd | null = null;
      // the page may have changed since the agent last saw it: that is the change it waits for
      if (a.change && !any.length && !a.within && store.lastSnapshot.get(ctx.tabId)?.session === viewer(ctx)) {
        const now = await pageAfter(ctx.tabId, viewer(ctx));
        if (!now.startsWith("Page unchanged")) return ok(`The page changed since your last look.\n${now}`, "The page had changed already");
      }
      if (any.length || a.change) {
        seen = await waitForPage(ctx.tabId, { any, change: a.change, within: a.within, ms: timeout }, ctx.signal);
        if (seen.alert)
          throw new HelmError(
            "EXPECT_FAILED",
            `Stopped waiting after ${seconds(seen.ms)}: the page reported ${quote(seen.alert)}.`,
            "If that has nothing to do with what you wait for, call browser_wait_for again: it is not reported twice.",
          );
        if (seen.met < 0) throw notMet(timeout, seen.why);
      }
      let last = "";
      let idleSince = 0;
      const asking = Date.now();
      const asked = a.fn ? await guardScript(ctx, a.fn) : undefined;
      if (asked) deadline += Date.now() - asking;
      while (a.fn || a.networkIdle) {
        last = "";
        // it runs again and again, and the yes was for this page only
        if (asked && (await pageOf(ctx.tabId, 0, true)) !== asked)
          throw new HelmError(
            "DENIED",
            "The page changed, so the script the user allowed there was stopped.",
            "Look at the page and ask again.",
          );
        if (a.fn && !(await evalInTab(ctx.tabId, a.fn, 0).catch(() => false))) last = "fn is falsy";
        if (!last && a.networkIdle) {
          if (!isNetworkIdle(ctx.tabId)) idleSince = 0;
          else idleSince ||= Date.now();
          if (!idleSince || Date.now() - idleSince < 300) last = "network busy";
        }
        if (!last) break;
        if (Date.now() > deadline) throw notMet(timeout, last);
        await sleep(100, ctx.signal);
      }
      const r = await settle(ctx, null, false, a.snapshot);
      const which =
        seen && any.length > 1 && seen.met < any.length ? `: ${untilText(any[seen.met] as Until)} (${seen.met + 1} of ${any.length})` : "";
      const head = seen ? `Condition met after ${seconds(seen.ms)}${which}.` : "Condition met.";
      const where = seen?.where?.length ? `\nWhere it happened:\n${seen.where.map((l) => `  ${l}`).join("\n")}` : "";
      return ok(`${head}${where}\n${r.text}`.trim(), `Condition met${which}`);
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
        go: [`Going to ${truncate(a.to ?? "", 40)}`, `Went to ${truncate(a.to ?? "", 40)}`],
        find: [`Searching site memory for "${truncate(a.query ?? "", 40)}"`, `Searched site memory for "${truncate(a.query ?? "", 40)}"`],
        route: [`Looking up a route to ${truncate(a.to ?? "", 40)}`, `Looked up a route to ${truncate(a.to ?? "", 40)}`],
        note: ["Saving a note to site memory", "Saved a note to site memory"],
        forget: ["Forgetting site memory", "Forgot site memory"],
      }),
    // going somewhere acts on the tab, so it takes the tab's turn; the rest only reads or writes what is remembered
    scope: (a) => (a.action === "go" ? "tab" : "none"),
    changes: false,
    async run(a, ctx) {
      if (a.action === "go") return ok(await goMemory(ctx.url, a.to ?? "", ctx.run));
      if (a.action === "find") {
        const at = a.site ? siteUrl(a.site) : (await getTab(a.tabId ?? (await defaultTab(ctx))).catch(() => null))?.url;
        return ok(await findMemory(at, a.query ?? ""));
      }
      // the site named, else the site of the tab the agent is using
      const url = a.site ? siteUrl(a.site) : (await getTab(a.tabId ?? (await defaultTab(ctx)))).url;
      if (a.action === "show") return ok(await showMemory(url));
      if (a.action === "route") return ok(await routeMemory(url, a.to ?? ""));
      if (a.action === "note") {
        const tab = a.site ? null : await getTab(a.tabId ?? (await defaultTab(ctx)));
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

/** What to say when an address gave no page to show: usually it was a file. */
export async function noPage(url: string, tabId: number, since: number): Promise<string> {
  const files = await downloadLines(tabId, since);
  if (files.length) return `${shortUrl(url, 100)} is a file, not a page.\n${files.join("\n")}`;
  return `${shortUrl(url, 100)} opened no page: it started a download, or the server had nothing to show. See browser_download {action:"list"}.`;
}

/** How long a loaded page may go on fetching scripts before it is taken as it is. */
const PARTS_CAP_MS = 1500;

/**
 * After a load, give client-rendered pages a moment to paint (pending work done and DOM quiet, cap 2 s).
 * Returns what the agent should know about the load, in brackets, or "". Throws when no page came.
 */
export async function arrived(tabId: number, loaded: boolean): Promise<string> {
  const { url } = await getTab(tabId);
  const settle = () => send(tabId, 0, "idle", { afterLoad: true, capMs: 2000 }, 8000).catch(() => null);
  let page = isScriptable(url) ? await settle() : null;
  // parts the page pulls in by import() come after its own files, and bring content of their own
  for (const until = Date.now() + PARTS_CAP_MS; page && !codeArrived(tabId) && Date.now() < until; ) {
    await sleep(50);
    if (codeArrived(tabId)) page = await settle();
  }
  const tab = await getTab(tabId);
  const failure = loadFailure(tabId);
  if (failure) throw notLoaded(tab, failure);
  const notes = [
    page?.status ? `HTTP ${page.status}` : "",
    loaded || tab.status === "complete" ? "" : "usable, though some of its files are still loading",
  ].filter(Boolean);
  return notes.length ? ` (${notes.join("; ")})` : "";
}
