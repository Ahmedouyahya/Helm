import { HelmError, shortUrl, truncate } from "@helm/shared";
import { isScriptable } from "../../common/scriptable.ts";
import type { ApprovalDecision } from "../../common/types.ts";
import { OPEN_LOAD_TIMEOUT_MS, TABS_NUDGE } from "../core/config.ts";
import { inheritDocs } from "../core/documents.ts";
import { deepSupported, NO_DEEP, NO_DEEP_HINT } from "../core/firefox.ts";
import { originOf, siteOf, store } from "../core/store.ts";
import { enforce } from "../policy/enforce.ts";
import { closeTabs, count, giveBack, groupTab, heldByOther, openTab, own, placing, tabsOf } from "../services/agent-tabs.ts";
import { requestApproval } from "../services/approvals.ts";
import { disableDeep, enableDeep } from "../services/deep/lifecycle.ts";
import { expectDownloads } from "../services/downloads.ts";
import { asHelm, isAway, keepingPlace } from "../services/front.ts";
import { withMemory } from "../services/memory.ts";
import { getTab, pageAfter, snapshotAfter, snapshotText, viewer, waitForLoad, waitForStart } from "../services/page.ts";
import { injectHooks, pushOverlay, syncOverlays } from "../services/tabs.ts";
import { pruneWatches } from "../services/watch.ts";
import { normalizeUrl, ok, sleep } from "./common.ts";
import { arrived, noPage } from "./page.ts";
import { type Ctx, say, type ToolSpecs } from "./types.ts";

/** The tabs this session opened that are still there. */
async function openTabs(ctx: Ctx): Promise<chrome.tabs.Tab[]> {
  const ids = tabsOf(ctx.session?.id).filter((id) => store.peek(id)?.owned);
  return (await Promise.all(ids.map((id) => chrome.tabs.get(id).catch(() => null)))).filter((t) => t !== null);
}

/** The user's limit on tabs per agent. Called in the turn that opens the tab, so calls sent together count each other. */
async function mayOpen(ctx: Ctx): Promise<void> {
  const limit = store.settings.tabLimit;
  const open = limit ? await openTabs(ctx) : [];
  if (limit && open.length >= limit)
    throw new HelmError(
      "DENIED",
      `You have ${count(open.length)} open, the most the user allows for one agent.`,
      `Close the ones you are done with (browser_tab_close {tabId}, or {all:true, keep:[…]}) and open this one again, or use browser_navigate in one of them:\n${open.map((t) => tabLine(t)).join("\n")}`,
    );
}

/** Did a page come into this new tab? Not when the address was a file: then the tab closes, or stays blank. */
async function committed(tabId: number, signal: AbortSignal): Promise<boolean> {
  for (const until = Date.now() + 1500; ; await sleep(30, signal)) {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t || t.url === "about:blank") return false;
    if (t.url || Date.now() > until) return true;
  }
}

/** The tab in which this agent, in this session or one that ended, already shows an address. */
async function showing(url: string, ctx: Ctx): Promise<number | undefined> {
  for (const [id, m] of store.tabs) {
    if (!m.owned || m.keep || (m.lease && m.lease.session !== ctx.session?.id && m.agent !== ctx.agent) || heldByOther(id, ctx)) continue;
    const t = await chrome.tabs.get(id).catch(() => null);
    if (t && sameAddress(t.url, url)) return id;
  }
  return undefined;
}

function sameAddress(a: string | undefined, b: string): boolean {
  if (!a || !URL.canParse(a) || !URL.canParse(b)) return false;
  return new URL(a).href === new URL(b).href;
}

/** What the agent should know about its other tabs when it opens one more. */
function openNote(url: string, others: chrome.tabs.Tab[]): string {
  const same = url === "about:blank" ? undefined : others.find((t) => t.url === url);
  const notes = [
    same ? `Your tab ${same.id} already shows this address.` : "",
    others.length + 1 >= TABS_NUDGE ? `You have ${others.length + 1} tabs open; close those you are done with (browser_tab_close).` : "",
  ].filter(Boolean);
  return notes.length ? `\n${notes.join(" ")}` : "";
}

/** Another agent's tab is not this one's to end, also while that agent is thinking. */
function assertNotAnothers(tabId: number, ctx: Ctx): void {
  const other = heldByOther(tabId, ctx);
  if (other)
    throw new HelmError("NEED_GRANT", `Tab ${tabId} belongs to ${other}, another agent.`, "Leave it to that agent, or to the user.");
}

/** Closing a tab the user opened, or asked to keep, takes the user's yes, or a setting that says so. */
async function mayCloseTheirs(tab: chrome.tabs.Tab, ctx: Ctx): Promise<void> {
  const rule = store.settings.closeMyTabs;
  if (rule === "allow") return;
  const back = `If you are only done with it, give it back: browser_tab_close {keep:[${tab.id}]}.`;
  if (rule === "never") throw new HelmError("DENIED", `Tab ${tab.id} is the user's, and they do not let agents close their tabs.`, back);
  ctx.summary("Waiting for you to allow closing your tab");
  const answer = await requestApproval("close", tab.id as number, {
    agent: ctx.agent,
    signal: ctx.signal,
    reason: `Close "${truncate(tab.title ?? "", 80)}". You ${store.peek(tab.id as number)?.owned ? "chose to keep it open" : "opened this tab"}.`,
  });
  if (answer === "deny") throw new HelmError("DENIED", `The user wants to keep tab ${tab.id} open.`, back);
  await confirmSameSite(tab.id as number, tab.url);
}

/** A part of a path that reads as a word or a short number; anything else may be a key or a token. */
const PLAIN = /^(?:[a-z][a-z_-]{0,23}(?:\.[a-z]{2,4})?|[a-z]{0,3}\d{1,6})?$/i;

/** The address without its query and fragment, and only the plain parts of its path. */
function bareUrl(u: string): string {
  try {
    const { protocol, host, pathname } = new URL(u);
    if (!host) return `${protocol}...`;
    return `${protocol}//${host}${pathname
      .split("/")
      .map((s) => (PLAIN.test(s) ? s : "..."))
      .join("/")}`;
  } catch {
    return "";
  }
}

function tabLine(t: chrome.tabs.Tab, session?: string): string {
  const id = t.id ?? -1;
  const m = store.peek(id);
  const flags = [
    t.active ? "active" : "",
    m?.owned ? "owned" : "",
    store.isGranted(id, t.url) ? "granted" : "",
    session && m?.lease?.session === session ? "yours" : "",
    m?.deep ? "deep" : "",
    t.pinned ? "pinned" : "",
    m?.label ? `label="${m.label}"` : "",
  ].filter(Boolean);
  // the address of a tab that is not the agent's to drive may carry session ids and tokens
  const url = m?.owned || store.isGranted(id, t.url) ? (t.url ?? "") : bareUrl(t.url ?? "");
  return `[${id}] ${truncate(t.title || "(untitled)", 70)} - ${shortUrl(url, 80)}${flags.length ? `  (${flags.join(", ")})` : ""}`;
}

const HOUR_MS = 3600_000;

export const tabTools = {
  browser_tabs: {
    describe: say("Listing tabs", "Listed tabs"),
    scope: "none",
    async run(a, ctx) {
      const tabs = await chrome.tabs.query(a.all === false ? { lastFocusedWindow: true } : {});
      const byWin = new Map<number, chrome.tabs.Tab[]>();
      for (const t of tabs) {
        const list = byWin.get(t.windowId) ?? [];
        list.push(t);
        byWin.set(t.windowId, list);
      }
      const lines: string[] = [];
      for (const [w, list] of byWin) {
        if (byWin.size > 1) lines.push(`Window ${w}:`);
        for (const t of list) lines.push(`${byWin.size > 1 ? "  " : ""}${tabLine(t, ctx.session?.id)}`);
      }
      const granted = tabs.filter((t) => t.id !== undefined && store.isGranted(t.id, t.url)).length;
      lines.push("", `${tabs.length} tabs · ${granted} usable by Helm. Use browser_tab_claim for others.`);
      return ok(lines.join("\n"), `Listed ${tabs.length} tabs`);
    },
  },

  browser_tab_open: {
    describe: (a) => {
      const what = a.url ? shortUrl(a.url) : "a new tab";
      return say(`Opening ${what}`, `Opened ${what}`);
    },
    scope: "none",
    async run(a, ctx) {
      const url = a.url ? normalizeUrl(a.url) : "about:blank";
      const there = a.new || url === "about:blank" ? undefined : await showing(url, ctx);
      if (there !== undefined) {
        own(there, ctx);
        const t = await getTab(there);
        if (a.active && !isAway(t.windowId)) await asHelm(() => chrome.tabs.update(there, { active: true }), there);
        await enforce({ moment: "after", tabId: there, url: t.url, agent: ctx.agent, signal: ctx.signal });
        const head = `Tab ${there} already shows ${shortUrl(url, 100)}, so no new one was opened. It was not loaded again (browser_history {action:"reload"} does that); new:true opens a second tab.`;
        return ok(
          a.snapshot === false ? head : `${head}\n\n${await pageAfter(there, viewer(ctx), a.snapshot === "full")}`,
          `Went back to ${shortUrl(url)}`,
        );
      }
      const others = await openTabs(ctx);
      const since = Date.now();
      const tab = await openTab({
        url,
        // a user who went to another tab stays there
        active: (a.active ?? store.settings.mode === "demo") && !isAway(a.windowId),
        windowId: a.windowId,
        agent: ctx.agent,
        session: ctx.session,
        may: () => mayOpen(ctx),
      });
      if (tab?.id === undefined) throw new HelmError("INTERNAL", "The browser did not return a tab id.");
      (await expectDownloads(tab.id, ctx, url))();
      ctx.summary(`Opening ${shortUrl(url)}`);
      let note = "";
      if (url !== "about:blank") {
        try {
          await waitForStart(tab.id, ctx.signal);
          note = await arrived(tab.id, await waitForLoad(tab.id, OPEN_LOAD_TIMEOUT_MS));
        } catch (e) {
          // Chromium closes a tab whose address turned out to be a file to save
          if (!(e instanceof HelmError && e.code === "NO_TAB")) throw e;
          return ok(await noPage(url, tab.id, since), `${shortUrl(url)} was not a page`);
        }
        // Firefox leaves the tab, blank; Chromium closes it a moment later, and until then it has no address at all
        if (!(await committed(tab.id, ctx.signal))) {
          await chrome.tabs.remove(tab.id).catch(() => {});
          return ok(await noPage(url, tab.id, since), `${shortUrl(url)} was not a page`);
        }
      }
      const t = await getTab(tab.id);
      if (isScriptable(t.url)) {
        await injectHooks(tab.id);
        await pushOverlay(tab.id, true);
      }
      syncOverlays();
      // a new tab on a sensitive site is asked about before its content goes back
      await enforce({ moment: "after", tabId: tab.id, url: t.url, agent: ctx.agent, signal: ctx.signal });
      const head = `Opened tab ${tab.id}${url !== "about:blank" ? ` → ${shortUrl(t.url ?? url, 100)}${note}` : ""}.${openNote(url, others)}`;
      const text = a.snapshot === false ? head : `${head}\n\n${await snapshotAfter(tab.id, viewer(ctx))}`;
      return ok(await withMemory(tab.id, text), `Opened ${shortUrl(t.url ?? url)}`);
    },
  },

  browser_tab_claim: {
    describe: (a) => say(`Asking to drive tab ${a.tabId}`, `Asked to drive tab ${a.tabId}`),
    scope: "tab",
    claim: true,
    async run(a, ctx) {
      const tab = await getTab(a.tabId);
      if (store.isGranted(a.tabId, tab.url)) {
        // the checks every other call on a tab gets: not another agent's, and a yes for a sensitive page
        await enforce({ moment: "before", tabId: a.tabId, url: tab.url, session: ctx.session?.id, agent: ctx.agent, signal: ctx.signal });
        const m = store.meta(a.tabId);
        m.lastUsed = Date.now();
        if (ctx.session) m.lease = { session: ctx.session.id, agent: ctx.agent, at: Date.now() };
        return ok(
          `Tab ${a.tabId} is already granted.\n\n${await snapshotText(a.tabId, { seenBy: viewer(ctx) })}`,
          `Tab ${a.tabId} already granted`,
        );
      }
      const rule = store.settings.claimTabs;
      if (rule === "never")
        throw new HelmError(
          "DENIED",
          "The user keeps their own tabs to themselves.",
          "Open the address in a tab of your own with browser_tab_open. Only the user can change this, in the Helm panel under Settings.",
        );
      let decision: ApprovalDecision = "once";
      if (rule === "ask" || store.isSensitive(tab.url)) {
        ctx.summary(`Waiting for you to allow ${shortUrl(tab.url ?? "")}`);
        decision = await requestApproval("claim", a.tabId, { reason: a.reason, agent: ctx.agent, signal: ctx.signal });
      }
      if (decision === "deny") {
        throw new HelmError(
          "NEED_GRANT",
          `The user declined (or did not answer) access to tab ${a.tabId}.`,
          "Do not ask again right away. Open your own tab with browser_tab_open or ask the user in chat.",
        );
      }
      await confirmSameSite(a.tabId, tab.url);
      const m = store.meta(a.tabId);
      const site = siteOf(tab.url);
      const hour = decision === "hour" && site !== null;
      if (hour) store.hourGrants.set(site, Date.now() + HOUR_MS);
      // the hour ends for this tab too
      else m.grantOnce = true;
      m.agent = ctx.agent;
      m.lastUsed = Date.now();
      m.since = Date.now();
      if (ctx.session) m.lease = { session: ctx.session.id, agent: ctx.agent, at: Date.now() };
      if (decision === "always" && site) store.grants.add(site);
      store.changed();
      await injectHooks(a.tabId);
      await pushOverlay(a.tabId, true);
      return ok(
        `Granted (${decision === "always" ? "always for this site" : hour ? "this site, for one hour" : "this tab"}). It is the user's: when you are done, give it back with browser_tab_close {keep:[${a.tabId}]}.\n\n${await snapshotText(a.tabId, { seenBy: viewer(ctx) })}`,
        `Got access to ${shortUrl(tab.url ?? "")}`,
      );
    },
  },

  browser_tab_focus: {
    describe: (a) => say(`Focusing tab ${a.tabId}`, `Focused tab ${a.tabId}`),
    scope: "tab",
    changes: false,
    async run(_a, ctx) {
      const t = await getTab(ctx.tabId);
      if (isAway(t.windowId))
        return ok(
          `Tab ${ctx.tabId} (${truncate(t.title ?? "", 60)}) stays in the background: the user went to another tab, and Helm does not pull them back. Every tool works on it there. If they should look at it, tell them so.`,
          `Left tab ${ctx.tabId} in the background: you are in another tab`,
        );
      await asHelm(() => chrome.tabs.update(ctx.tabId, { active: true }), ctx.tabId);
      await chrome.windows.update(t.windowId, { focused: true }).catch(() => {});
      return ok(`Focused tab ${ctx.tabId} (${truncate(t.title ?? "", 60)}).`);
    },
  },

  browser_tab_close: {
    describe: (a) => {
      if (a.tabId !== undefined) return say(`Closing tab ${a.tabId}`, `Closed tab ${a.tabId}`);
      return a.all ? say("Closing the agent's tabs", "Closed the agent's tabs") : say("Handing tabs over", "Handed tabs over");
    },
    scope: (a) => (a.tabId !== undefined ? "tab" : "none"),
    changes: false,
    // a call takes over a quiet tab before it runs; whose tab this is has to be asked first
    claim: true,
    async run(a, ctx) {
      const keep = [...new Set(a.keep ?? [])];
      if (a.tabId !== undefined && keep.includes(a.tabId))
        throw new HelmError("INVALID_ARGS", `Tab ${a.tabId} cannot be closed and kept.`, "keep alone leaves it open for the user.");
      // a tab that is gone, or already the user's again, needs no keeping: it must not stop the rest from closing
      const keeping: number[] = [];
      for (const id of keep) {
        const t = await getTab(id).catch(() => null);
        if (!t) continue;
        assertNotAnothers(id, ctx);
        if (store.isGranted(id, t.url)) keeping.push(id);
      }

      const close: number[] = [];
      const back: number[] = [];
      /** may be closed without asking: opened by an agent, and not pinned by the user in the panel */
      const ours = (id: number) => Boolean(store.peek(id)?.owned && !store.peek(id)?.keep);
      if (a.tabId !== undefined) {
        const t = await getTab(a.tabId);
        await enforce({ moment: "resolve", tabId: a.tabId, url: t.url, agent: ctx.agent });
        assertNotAnothers(a.tabId, ctx);
        if (!ours(a.tabId)) await mayCloseTheirs(t, ctx);
        close.push(a.tabId);
      }
      // the user's own tabs, and those they want kept, are never swept up in "all": they are given back
      if (a.all) for (const id of tabsOf(ctx.session?.id)) if (!keep.includes(id)) (ours(id) ? close : back).push(id);

      const closed = await closeTabs(close, "agent");
      for (const id of [...back, ...keeping]) await giveBack(id);
      if (back.length || keeping.length) {
        await pruneWatches();
        syncOverlays();
      }
      const said = [
        closed.length === 1 ? `Closed tab ${closed[0]?.tabId} (${shortUrl(closed[0]?.url ?? "")}).` : "",
        closed.length > 1 ? `Closed ${count(closed.length)}: ${closed.map((c) => c.tabId).join(", ")}.` : "",
        back.length ? `Gave ${count(back.length)} back to the user: ${back.join(", ")}.` : "",
        keeping.length ? `Left open for the user: ${keeping.join(", ")}. That is the user's now.` : "",
      ].filter(Boolean);
      return ok(
        said.join("\n") || "You have no tabs to close.",
        closed.length === 1 && said.length === 1
          ? `Closed ${shortUrl(closed[0]?.url ?? "")}`
          : [
              closed.length ? `Closed ${count(closed.length)}` : "",
              back.length + keeping.length ? `left ${count(back.length + keeping.length)} to you` : "",
            ]
              .filter(Boolean)
              .join(", ") || "No tabs to close",
      );
    },
  },

  browser_tab_update: {
    describe: (a) => say(`Updating tab ${a.tabId ?? ""}`.trim(), `Updated tab ${a.tabId ?? ""}`.trim()),
    scope: "tab",
    changes: false,
    async run(a, ctx) {
      const out: string[] = [];
      if (a.pinned !== undefined || a.muted !== undefined) {
        await chrome.tabs.update(ctx.tabId, {
          ...(a.pinned !== undefined ? { pinned: a.pinned } : {}),
          ...(a.muted !== undefined ? { muted: a.muted } : {}),
        });
        if (a.pinned !== undefined) out.push(a.pinned ? "pinned" : "unpinned");
        if (a.muted !== undefined) out.push(a.muted ? "muted" : "unmuted");
      }
      if (a.label !== undefined) {
        store.meta(ctx.tabId).label = a.label || undefined;
        out.push(a.label ? `labelled "${a.label}"` : "label cleared");
        store.changed();
      }
      if (a.duplicate) {
        const d = await placing(async () => {
          await mayOpen(ctx);
          const copy = await keepingPlace(
            (await getTab(ctx.tabId)).windowId,
            () => chrome.tabs.duplicate(ctx.tabId),
            (t) => t?.id,
          );
          if (copy?.id !== undefined) own(copy.id, ctx, false);
          return copy;
        });
        if (d?.id !== undefined) {
          // a duplicate restores the page's form values: a secret typed there comes along
          inheritDocs(ctx.tabId, d.id);
          void groupTab(d.id, d.windowId, ctx);
          out.push(`duplicated as tab ${d.id}`);
        }
      }
      return ok(`Tab ${ctx.tabId}: ${out.join(", ") || "no change"}.`);
    },
  },

  browser_tab_move: {
    describe: (a) => say(`Moving tab ${a.tabId}`, `Moved tab ${a.tabId}`),
    scope: "tab",
    changes: false,
    async run(a, ctx) {
      const moved = await chrome.tabs.move(ctx.tabId, { index: a.index ?? -1, ...(a.windowId ? { windowId: a.windowId } : {}) });
      const m = Array.isArray(moved) ? moved[0] : moved;
      return ok(`Moved tab ${ctx.tabId} to index ${m?.index} in window ${m?.windowId}.`);
    },
  },

  browser_tab_group: {
    describe: (a) => (a.ungroup ? say("Ungrouping tabs", "Ungrouped tabs") : say("Grouping tabs", "Grouped tabs")),
    scope: "none",
    async run(a) {
      for (const id of a.tabIds) {
        const t = await getTab(id);
        if (!store.isGranted(id, t.url)) throw new HelmError("NEED_GRANT", `Tab ${id} is not granted to Helm.`);
      }
      const ids = a.tabIds as [number, ...number[]];
      if (a.ungroup) {
        await chrome.tabs.ungroup(ids);
        return ok(`Ungrouped ${ids.length} tab(s).`);
      }
      const groupId = await chrome.tabs.group({ tabIds: ids });
      await chrome.tabGroups.update(groupId, { ...(a.title ? { title: a.title } : {}), ...(a.color ? { color: a.color } : {}) });
      return ok(`Grouped ${ids.length} tab(s) as group ${groupId}${a.title ? ` "${a.title}"` : ""}.`);
    },
  },

  browser_tab_restore: {
    describe: (a) => (a.list ? say("Listing closed tabs", "Listed closed tabs") : say("Restoring a closed tab", "Restored a closed tab")),
    scope: "none",
    async run(a) {
      if (a.list) {
        const items = await chrome.sessions.getRecentlyClosed({ maxResults: 15 });
        if (!items.length) return ok("Nothing was closed recently.");
        return ok(
          items
            .map((s) =>
              s.tab
                ? `tab  ${s.tab.sessionId} - ${truncate(s.tab.title ?? "", 60)} (${shortUrl(s.tab.url ?? "")})`
                : `win  ${s.window?.sessionId} - ${s.window?.tabs?.length ?? 0} tabs`,
            )
            .join("\n"),
        );
      }
      // A restored tab is the user's (it may hold anything they closed), so it is not auto-granted.
      let id = a.sessionId;
      if (!id) {
        // Firefox restores only what it is told to; Chromium would pick this one by itself
        const [last] = await chrome.sessions.getRecentlyClosed({ maxResults: 1 });
        id = last?.tab?.sessionId ?? last?.window?.sessionId;
        if (!id) return ok("Nothing was closed recently.");
      }
      const r = await keepingPlace(
        undefined,
        () => chrome.sessions.restore(id),
        (s) => s.tab?.id,
      );
      const note = "It is a user tab: call browser_tab_claim to act on it.";
      return ok(r.tab ? `Restored tab ${r.tab.id} (${shortUrl(r.tab.url ?? "")}). ${note}` : `Restored window ${r.window?.id}. ${note}`);
    },
  },

  browser_window_open: {
    describe: say("Opening a window", "Opened a window"),
    scope: "none",
    async run(a, ctx) {
      const url = a.url ? normalizeUrl(a.url) : undefined;
      const w = await placing(async () => {
        await mayOpen(ctx);
        const made = await chrome.windows
          .create({
            url,
            incognito: a.incognito,
            width: a.width,
            height: a.height,
            state: a.state,
            focused: !isAway(),
          })
          .catch((e) => {
            // Firefox refuses the window; Chromium opens a normal one, which is reported below
            if (a.incognito && /incognito/i.test(String(e)))
              throw new HelmError(
                "UNSUPPORTED",
                "Helm may not open private windows.",
                'The user can allow it: about:addons, Helm, "Run in Private Windows".',
              );
            throw e;
          });
        const id = made?.tabs?.[0]?.id;
        if (id !== undefined) own(id, ctx);
        return made;
      });
      const tab = w?.tabs?.[0];
      // the address may turn out to be a file: then the user's rule for downloads holds here too
      if (tab?.id !== undefined && url) (await expectDownloads(tab.id, ctx, url))();
      if (a.incognito && w && !w.incognito)
        return ok(`Opened window ${w.id} (incognito is not allowed for Helm; enable "Allow in Private" for the extension).`);
      return ok(`Opened window ${w?.id}${tab?.id !== undefined ? ` with tab ${tab.id}` : ""}.`);
    },
  },

  browser_window_list: {
    describe: say("Listing windows", "Listed windows"),
    scope: "none",
    async run() {
      const wins = await chrome.windows.getAll({ populate: true });
      return ok(
        wins
          .map(
            (w) =>
              `Window ${w.id}${w.focused ? " (focused)" : ""}${w.incognito ? " (private)" : ""} · ${w.state} · ${w.width}×${w.height}\n${(w.tabs ?? []).map((t) => `  ${tabLine(t)}`).join("\n")}`,
          )
          .join("\n\n"),
      );
    },
  },

  browser_deep_mode: {
    describe: (a) => (a.enable ? say("Enabling deep mode", "Enabled deep mode") : say("Disabling deep mode", "Disabled deep mode")),
    scope: "tab",
    changes: false,
    async run(a, ctx) {
      if (!a.enable) {
        await disableDeep(ctx.tabId);
        return ok(`Deep mode is off for tab ${ctx.tabId}.`, "Turned deep mode off");
      }
      // before the user is asked: a yes could not be carried out
      if (!deepSupported()) throw new HelmError("UNSUPPORTED", NO_DEEP, NO_DEEP_HINT);
      if (store.peek(ctx.tabId)?.deep) return ok(`Deep mode is already on for tab ${ctx.tabId}.`);
      const tab = await getTab(ctx.tabId);
      if (!store.deepAllowed(tab.url)) {
        ctx.summary("Waiting for you to allow deep mode");
        const d = await requestApproval("deep", ctx.tabId, {
          agent: ctx.agent,
          signal: ctx.signal,
          reason: "Trusted input, full-page screenshots, network bodies and interception.",
        });
        if (d === "deny") throw new HelmError("DENIED", "The user declined deep mode for this tab.");
        await confirmSameSite(ctx.tabId, tab.url);
        // "always" applies to the site the user saw, and only to http(s) sites; revocable in Settings
        const site = siteOf(tab.url);
        if (d === "always" && site && !store.settings.deepSites.includes(site)) {
          store.settings.deepSites = [...store.settings.deepSites, site];
          store.changed();
        }
      }
      await enableDeep(ctx.tabId);
      return ok(`Deep mode is on for tab ${ctx.tabId}. The browser shows a debugging banner while it is on.`, "Turned deep mode on");
    },
  },

  browser_search_history: {
    describe: (a) => say(`Searching ${a.source}`, `Searched ${a.source}`),
    scope: "none",
    async run(a) {
      const limit = a.limit ?? 25;
      if (a.source === "history") {
        const items = await chrome.history.search({ text: a.query ?? "", maxResults: limit, startTime: 0 });
        if (!items.length) return ok("No history matches.");
        return ok(
          items
            .map(
              (h) =>
                `${new Date(h.lastVisitTime ?? 0).toISOString().slice(0, 16).replace("T", " ")}  ${truncate(h.title || "(untitled)", 60)} - ${h.url}`,
            )
            .join("\n"),
        );
      }
      const items = a.query ? await chrome.bookmarks.search(a.query) : await chrome.bookmarks.getRecent(limit);
      const list = items.filter((b) => b.url).slice(0, limit);
      if (!list.length) return ok("No bookmarks match.");
      return ok(list.map((b) => `${truncate(b.title || "(untitled)", 60)} - ${b.url}`).join("\n"));
    },
  },
} satisfies ToolSpecs;

/**
 * An approval answers for the page the user saw. If the tab went to another site while the card
 * was open, the answer does not carry over: the agent has to ask again.
 */
async function confirmSameSite(tabId: number, shownUrl: string | undefined): Promise<void> {
  const now = await getTab(tabId);
  if (originOf(now.url) === originOf(shownUrl)) return;
  throw new HelmError(
    "DENIED",
    `Tab ${tabId} moved to ${shortUrl(now.url ?? "")} while the user was deciding about ${shortUrl(shownUrl ?? "")}.`,
    "The approval was for the previous site. Ask again if you still need it.",
  );
}
