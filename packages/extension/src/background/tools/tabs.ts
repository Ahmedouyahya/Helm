import { HelmError, shortUrl, truncate } from "@helm/shared";
import { inheritDocs } from "../core/documents.ts";
import { originOf, siteOf, store } from "../core/store.ts";
import { enforce } from "../policy/enforce.ts";
import { requestApproval } from "../services/approvals.ts";
import { disableDeep, enableDeep } from "../services/deep/lifecycle.ts";
import { withMemory } from "../services/memory.ts";
import { getTab, isScriptable, snapshotAfter, snapshotText, viewer, waitForLoad } from "../services/page.ts";
import { addToHelmGroup, injectHooks, pushOverlay, syncOverlays } from "../services/tabs.ts";
import { normalizeUrl, ok } from "./common.ts";
import { say, type ToolSpecs } from "./types.ts";

function tabLine(t: chrome.tabs.Tab): string {
  const id = t.id ?? -1;
  const m = store.peek(id);
  const flags = [
    t.active ? "active" : "",
    m?.owned ? "owned" : "",
    store.isGranted(id, t.url) ? "granted" : "",
    m?.deep ? "deep" : "",
    t.pinned ? "pinned" : "",
    m?.label ? `label="${m.label}"` : "",
  ].filter(Boolean);
  return `[${id}] ${truncate(t.title || "(untitled)", 70)} - ${shortUrl(t.url ?? "", 80)}${flags.length ? `  (${flags.join(", ")})` : ""}`;
}

export const tabTools = {
  browser_tabs: {
    describe: say("Listing tabs", "Listed tabs"),
    scope: "none",
    async run(a) {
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
        for (const t of list) lines.push(`${byWin.size > 1 ? "  " : ""}${tabLine(t)}`);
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
      const tab = await chrome.tabs.create({
        url,
        active: a.active === true || (a.active === undefined && store.settings.mode === "demo"),
        ...(a.windowId ? { windowId: a.windowId } : {}),
      });
      if (tab.id === undefined) throw new HelmError("INTERNAL", "The browser did not return a tab id.");
      const m = store.meta(tab.id);
      m.owned = true;
      m.agent = ctx.agent;
      m.lastUsed = Date.now();
      if (ctx.session) m.lease = { session: ctx.session.id, agent: ctx.agent, at: Date.now() };
      store.changed();
      void addToHelmGroup(tab.id, tab.windowId);
      ctx.summary(`Opening ${shortUrl(url)}`);
      if (url !== "about:blank") await waitForLoad(tab.id, 20_000);
      const t = await getTab(tab.id);
      if (isScriptable(t.url)) {
        await injectHooks(tab.id);
        await pushOverlay(tab.id, true);
      }
      syncOverlays();
      // a new tab on a sensitive site is asked about before its content goes back
      await enforce({ moment: "after", tabId: tab.id, url: t.url, agent: ctx.agent, signal: ctx.signal });
      const head = `Opened tab ${tab.id}${url !== "about:blank" ? ` → ${shortUrl(t.url ?? url, 100)}` : ""}.`;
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
        const m = store.meta(a.tabId);
        m.lastUsed = Date.now();
        return ok(
          `Tab ${a.tabId} is already granted.\n\n${await snapshotText(a.tabId, { seenBy: viewer(ctx) })}`,
          `Tab ${a.tabId} already granted`,
        );
      }
      ctx.summary(`Waiting for you to allow ${shortUrl(tab.url ?? "")}`);
      const decision = await requestApproval("claim", a.tabId, { reason: a.reason, agent: ctx.agent, signal: ctx.signal });
      if (decision === "deny") {
        throw new HelmError(
          "NEED_GRANT",
          `The user declined (or did not answer) access to tab ${a.tabId}.`,
          "Do not ask again right away. Open your own tab with browser_tab_open or ask the user in chat.",
        );
      }
      await confirmSameSite(a.tabId, tab.url);
      const m = store.meta(a.tabId);
      m.grantOnce = true;
      m.agent = ctx.agent;
      m.lastUsed = Date.now();
      const site = siteOf(tab.url);
      if (decision === "always" && site) store.grants.add(site);
      store.changed();
      await injectHooks(a.tabId);
      await pushOverlay(a.tabId, true);
      return ok(
        `Granted (${decision === "always" ? "always for this site" : "this tab"}).\n\n${await snapshotText(a.tabId, { seenBy: viewer(ctx) })}`,
        `Got access to ${shortUrl(tab.url ?? "")}`,
      );
    },
  },

  browser_tab_focus: {
    describe: (a) => say(`Focusing tab ${a.tabId}`, `Focused tab ${a.tabId}`),
    scope: "tab",
    async run(_a, ctx) {
      const t = await getTab(ctx.tabId);
      await chrome.tabs.update(ctx.tabId, { active: true });
      await chrome.windows.update(t.windowId, { focused: true }).catch(() => {});
      return ok(`Focused tab ${ctx.tabId} (${truncate(t.title ?? "", 60)}).`);
    },
  },

  browser_tab_close: {
    describe: (a) => say(`Closing tab ${a.tabId}`, `Closed tab ${a.tabId}`),
    scope: "tab",
    async run(_a, ctx) {
      const t = await getTab(ctx.tabId);
      await chrome.tabs.remove(ctx.tabId);
      return ok(`Closed tab ${ctx.tabId}.`, `Closed ${shortUrl(t.url ?? "")}`);
    },
  },

  browser_tab_update: {
    describe: (a) => say(`Updating tab ${a.tabId ?? ""}`.trim(), `Updated tab ${a.tabId ?? ""}`.trim()),
    scope: "tab",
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
        const d = await chrome.tabs.duplicate(ctx.tabId);
        if (d?.id !== undefined) {
          const m = store.meta(d.id);
          m.owned = true;
          m.agent = ctx.agent;
          // a duplicate restores the page's form values: a secret typed there comes along
          inheritDocs(ctx.tabId, d.id);
          void addToHelmGroup(d.id, d.windowId);
          out.push(`duplicated as tab ${d.id}`);
        }
      }
      return ok(`Tab ${ctx.tabId}: ${out.join(", ") || "no change"}.`);
    },
  },

  browser_tab_move: {
    describe: (a) => say(`Moving tab ${a.tabId}`, `Moved tab ${a.tabId}`),
    scope: "tab",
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
      const r = await chrome.sessions.restore(a.sessionId);
      const note = "It is a user tab: call browser_tab_claim to act on it.";
      return ok(r.tab ? `Restored tab ${r.tab.id} (${shortUrl(r.tab.url ?? "")}). ${note}` : `Restored window ${r.window?.id}. ${note}`);
    },
  },

  browser_window_open: {
    describe: say("Opening a window", "Opened a window"),
    scope: "none",
    async run(a, ctx) {
      const w = await chrome.windows.create({
        url: a.url ? normalizeUrl(a.url) : undefined,
        incognito: a.incognito,
        width: a.width,
        height: a.height,
        state: a.state,
        focused: true,
      });
      const tab = w?.tabs?.[0];
      if (tab?.id !== undefined) {
        const m = store.meta(tab.id);
        m.owned = true;
        m.agent = ctx.agent;
        m.lastUsed = Date.now();
        store.changed();
      }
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
    async run(a, ctx) {
      if (!a.enable) {
        await disableDeep(ctx.tabId);
        return ok(`Deep mode is off for tab ${ctx.tabId}.`, "Turned deep mode off");
      }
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
