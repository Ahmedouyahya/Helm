import { type SessionInfo, shortUrl } from "@helm/shared";
import type { ClosedTab } from "../../common/types.ts";
import { CLOSED_TABS_KEPT, LEASE_MS } from "../core/config.ts";
import { sessionGone } from "../core/sessions.ts";
import { store, type TabMeta } from "../core/store.ts";
import { disableDeep } from "./deep/lifecycle.ts";
import { asHelm } from "./front.ts";

/**
 * The agent's tabs from open to close: where a new one goes, which one a call means when it names
 * none, and how they end. Two kinds are never mixed up: tabs an agent opened, which may be closed, and
 * tabs the user opened and let the agent use, which are given back and closed only with the user's yes.
 */

/** Who a tab belongs to or a call comes from. */
export interface Holder {
  agent?: string;
  session?: SessionInfo;
}

/** One at a time: two tabs opened together must not make two windows or two groups. */
function serial(): <T>(work: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return (work) => {
    const next = last.then(work, work);
    last = next.catch(() => {});
    return next;
  };
}
/** For anything that opens a tab: the limit is counted and the tab made in one turn. */
export const placing = serial();
const grouping = serial();

// ───────── whose tab ─────────

/** Make a tab the agent's own. `current`: calls that name no tab go to it from now on. */
export function own(tabId: number, by: Holder & { lease?: TabMeta["lease"] }, current = true): TabMeta {
  const now = Date.now();
  const m = store.meta(tabId);
  m.owned = true;
  m.since = now;
  m.lastUsed = current ? now : 0;
  if (by.agent) m.agent = by.agent;
  if (by.session) m.lease = { session: by.session.id, agent: by.agent ?? by.session.label, at: now };
  else if (by.lease) m.lease = { ...by.lease, at: now };
  store.changed();
  return m;
}

const usable = (m: TabMeta): boolean => m.owned || m.grantOnce;

/** The tabs this session opened, was given or used last, most recently used first. */
export function tabsOf(session: string | undefined): number[] {
  if (!session) return [];
  return [...store.tabs]
    .filter(([, m]) => usable(m) && m.lease?.session === session)
    .sort(([, a], [, b]) => b.lastUsed - a.lastUsed)
    .map(([id]) => id);
}

/**
 * The tab a call means when it names none: the session's own latest; else one nobody else is using that
 * belongs to the same agent (it was restarted) or to no agent yet (the user allowed it in the panel).
 */
export function currentTab(by: Holder = {}): number | undefined {
  const [mine] = tabsOf(by.session?.id);
  if (mine !== undefined) return mine;
  const now = Date.now();
  let best: number | undefined;
  let at = -1;
  for (const [id, m] of store.tabs) {
    if (!usable(m) || m.lastUsed <= at) continue;
    const held = by.session && m.lease && m.lease.session !== by.session.id;
    if (held && now - (m.lease?.at ?? 0) < LEASE_MS) continue;
    if (by.session && m.agent && by.agent && m.agent !== by.agent) continue;
    best = id;
    at = m.lastUsed;
  }
  return best;
}

const QUIET_MS = 5 * 60_000;
/** Minutes until the unused tabs of an agent that ended are closed or given back. */
const GONE_IDLE_MIN = 5;
/** The other agent a tab belongs to, or undefined when `by` may hand it on or close it. */
export function heldByOther(tabId: number, by: Holder): string | undefined {
  const m = store.peek(tabId);
  if (!m?.lease || !by.session || m.lease.session === by.session.id) return undefined;
  // the same agent after a restart may; until its old session is long quiet it could be a second one at work
  if (m.agent === by.agent && (sessionGone(m.lease.session) || Date.now() - m.lease.at >= QUIET_MS)) return undefined;
  return m.lease.agent;
}

// ───────── opening ─────────

const ownedOnly = (tabs: readonly chrome.tabs.Tab[]): boolean =>
  tabs.length > 0 && tabs.every((t) => t.id !== undefined && store.peek(t.id)?.owned);

/** The window the session's tabs are in, so they stay together when the user moves to another one. */
async function homeWindow(by: Holder): Promise<number | undefined> {
  for (const id of tabsOf(by.session?.id)) {
    if (!store.peek(id)?.owned) continue;
    const t = await chrome.tabs.get(id).catch(() => null);
    // a private window is where the agent was told to go, never where it ends up
    if (!t || t.incognito) continue;
    // a pop-up window has no room for a second tab
    if ((await chrome.windows.get(t.windowId).catch(() => null))?.type === "normal") return t.windowId;
  }
  if (store.settings.agentWindow !== "own") return undefined;
  const windows = await chrome.windows.getAll({ populate: true }).catch(() => []);
  return windows.find((w) => w.type === "normal" && !w.incognito && ownedOnly(w.tabs ?? []))?.id;
}

/** Open the agents' window behind the user's. Firefox brings it to the front whatever it is told, so the user's goes back there. */
async function openWindow(url: string, active: boolean): Promise<chrome.tabs.Tab | undefined> {
  const front = active ? null : await chrome.windows.getLastFocused().catch(() => null);
  const w = await chrome.windows.create({ url, focused: active });
  if (front?.focused && front.id !== undefined && w?.id !== undefined && (await chrome.windows.get(w.id).catch(() => null))?.focused)
    await chrome.windows.update(front.id, { focused: true }).catch(() => {});
  return w?.tabs?.[0];
}

/** Open a tab for the agent, in the place the user chose for them. `may` throws when it is one too many. */
export function openTab(
  p: Holder & { url: string; active: boolean; windowId?: number; may?: () => Promise<void> },
): Promise<chrome.tabs.Tab | undefined> {
  return placing(async () => {
    await p.may?.();
    const windowId = p.windowId ?? (await homeWindow(p));
    let tab: chrome.tabs.Tab | undefined;
    if (windowId === undefined && store.settings.agentWindow === "own") tab = await asHelm(() => openWindow(p.url, p.active));
    else tab = await asHelm(() => chrome.tabs.create({ url: p.url, active: p.active, ...(windowId !== undefined ? { windowId } : {}) }));
    if (tab?.id !== undefined) {
      own(tab.id, p);
      void groupTab(tab.id, tab.windowId, p);
    }
    return tab;
  });
}

// ───────── groups ─────────

const COLORS = ["cyan", "blue", "green", "purple", "orange", "pink", "yellow"] as const;
/** The same agent always gets the same colour. */
export function colorOf(agent: string): (typeof COLORS)[number] {
  let h = 0;
  for (const c of agent) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length] as (typeof COLORS)[number];
}

/**
 * Put a new agent tab in its group. A group counts as the agent's only while every tab in it was opened by
 * an agent, so one the user made or put a tab into is left alone. A session follows its own group whatever
 * it is called: rename it once ("Flights") and later tabs still land there.
 */
export function groupTab(tabId: number, windowId: number, by: Holder): Promise<void> {
  const mode = store.settings.tabGroups;
  if (mode === "off" || !chrome.tabGroups || !chrome.tabs.group) return Promise.resolve();
  return grouping(async () => {
    try {
      const title = mode === "one" ? "Helm" : (by.agent ?? "Helm");
      const groups = new Map<number, chrome.tabs.Tab[]>();
      for (const t of await chrome.tabs.query({ windowId }))
        if (t.groupId !== undefined && t.groupId >= 0) groups.set(t.groupId, [...(groups.get(t.groupId) ?? []), t]);
      const agents = [...groups].filter(([, tabs]) => ownedOnly(tabs));
      const session = by.session?.id;
      const mine =
        mode === "agent" && session
          ? agents.find(([, tabs]) => tabs.some((t) => store.peek(t.id as number)?.lease?.session === session))?.[0]
          : undefined;
      const named = mine ?? (await chrome.tabGroups.query({ windowId, title })).find((g) => agents.some(([id]) => id === g.id))?.id;
      if (named !== undefined) {
        await chrome.tabs.group({ tabIds: [tabId], groupId: named });
        return;
      }
      const groupId = await chrome.tabs.group({ tabIds: [tabId], createProperties: { windowId } });
      await chrome.tabGroups.update(groupId, { title, color: mode === "one" ? "cyan" : colorOf(title), collapsed: false });
    } catch {
      /* no groups here (a pop-up window, an older Firefox), or the tab closed meanwhile */
    }
  });
}

// ───────── ending ─────────

/**
 * Stop using a tab and leave it open. It becomes an ordinary tab of the user's: out of the agent's group,
 * no overlay, and the agent has to ask to come back.
 */
export async function giveBack(tabId: number): Promise<void> {
  const m = store.peek(tabId);
  if (!m) return;
  if (m.owned && chrome.tabs.ungroup) {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (t?.groupId !== undefined && t.groupId >= 0) {
      const group = (await chrome.tabs.query({ windowId: t.windowId })).filter((x) => x.groupId === t.groupId);
      if (ownedOnly(group)) await chrome.tabs.ungroup([tabId]).catch(() => {});
    }
  }
  if (m.deep) await disableDeep(tabId).catch(() => {});
  m.owned = false;
  m.grantOnce = false;
  m.lease = undefined;
  m.keep = undefined;
  store.changed();
}

/** Close tabs, remembering them so that the user can have them back. Returns the ones that were there. */
export async function closeTabs(ids: readonly number[], why: ClosedTab["why"]): Promise<ClosedTab[]> {
  const all = await chrome.tabs.query({});
  const going = all.filter((t) => t.id !== undefined && ids.includes(t.id));
  if (!going.length) return [];
  // the browser quits with its last tab: leave it one
  if (going.length === all.length) await chrome.tabs.create({ active: true });
  const closed = going.map((t) => ({
    id: crypto.randomUUID(),
    tabId: t.id as number,
    title: t.title || t.url || "Untitled",
    url: t.url ?? "",
    favIconUrl: t.favIconUrl,
    agent: store.peek(t.id as number)?.agent,
    at: Date.now(),
    why,
  }));
  const kept = closed.filter((_, i) => /^https?:/i.test(going[i]?.url ?? "") && !going[i]?.incognito);
  store.closedTabs = [...kept, ...store.closedTabs].slice(0, CLOSED_TABS_KEPT);
  await asHelm(() => chrome.tabs.remove(closed.map((t) => t.tabId)));
  store.changed();
  return closed;
}

/** The user wants a closed tab back: with its history when the browser still has it, else at its address. */
export async function reopen(id: string): Promise<void> {
  const c = store.closedTabs.find((t) => t.id === id);
  if (!c) return;
  store.closedTabs = store.closedTabs.filter((t) => t !== c);
  store.changed();
  const recent = await chrome.sessions.getRecentlyClosed({ maxResults: 25 }).catch(() => []);
  const session = recent.find((s) => s.tab?.url === c.url)?.tab?.sessionId;
  if (session && (await chrome.sessions.restore(session).catch(() => null))) return;
  await chrome.tabs.create({ url: c.url, active: true });
}

/** What became of a tab that is gone, for a call that still names it. */
export function whereItWent(tabId: number): string {
  const c = store.closedTabs.find((t) => t.tabId === tabId);
  if (!c) return `Tab ${tabId} does not exist (it may have been closed).`;
  const how = {
    idle: "Helm closed it because it had not been used for a while",
    user: "the user closed it",
    agent: "it was closed by an agent",
  }[c.why];
  return `Tab ${tabId} is gone: ${how}. It showed ${shortUrl(c.url, 100)}; open that address again if you need it.`;
}

// ───────── tidying up ─────────

/** Is something still going on in this tab, or did the user or the page ask for it to stay? */
function inUse(t: chrome.tabs.Tab, m: TabMeta): boolean {
  const id = t.id as number;
  return Boolean(
    m.keep ||
      t.pinned ||
      t.audible ||
      [...store.running.values()].some((r) => r.tabId === id) ||
      [...store.approvals.values()].some((a) => a.tabId === id) ||
      store.watches.some((w) => w.tabId === id) ||
      store.flowTabs.has(id) ||
      store.downloads.some((d) => d.tabId === id && (d.state === "running" || d.state === "asking")),
  );
}

/**
 * Close the tabs agents left behind and give back the ones they no longer use. Runs every half minute.
 * A tab in front of the user is being used, whoever opened it. Nothing happens while the user has stopped
 * Helm or taken over: then the browser is theirs.
 */
export async function tidyTabs(now = Date.now()): Promise<{ closed: ClosedTab[]; returned: number[] }> {
  const none = { closed: [], returned: [] };
  const minutes = store.settings.tabIdleMin;
  if (!store.tabs.size) return none;
  const close: number[] = [];
  const returned: number[] = [];
  for (const w of await chrome.windows.getAll({ populate: true })) {
    const agentsOnly = ownedOnly(w.tabs ?? []);
    for (const t of w.tabs ?? []) {
      const m = t.id === undefined ? undefined : store.peek(t.id);
      if (!m || !usable(m)) continue;
      // in a window of the agent's own some tab is always the active one; there only a look at the window counts
      if (t.active && (w.focused || !agentsOnly)) {
        m.seen = now;
        continue;
      }
      if (!minutes || store.paused || store.takeover || inUse(t, m)) continue;
      const last = Math.max(m.lastUsed, m.seen ?? 0, m.since ?? 0);
      if (!last) m.since = now;
      // nobody comes back for the tabs of a session that ended, except its agent, soon
      const idle = sessionGone(m.lease?.session) ? Math.min(minutes, GONE_IDLE_MIN) : minutes;
      if (now - (last || now) < idle * 60_000) continue;
      if (m.owned) close.push(t.id as number);
      else returned.push(t.id as number);
    }
  }
  for (const id of returned) await giveBack(id);
  const closed = close.length ? await closeTabs(close, "idle") : [];
  if (closed.length || returned.length) {
    const said = [
      closed.length ? `Closed ${count(closed.length)} the agent no longer used` : "",
      returned.length ? `${closed.length ? "gave" : "Gave"} ${count(returned.length)} back to you` : "",
    ].filter(Boolean);
    store.addActivity(
      {
        id: crypto.randomUUID(),
        tool: "browser_tab_close",
        summary: said.join(", "),
        status: "ok",
        started: now,
        duration: 0,
        agent: "Helm",
        result: closed.map((c) => `${c.title} (${c.url})`).join("\n"),
      },
      false,
    );
  }
  return { closed, returned };
}

export const count = (n: number): string => `${n} tab${n === 1 ? "" : "s"}`;
