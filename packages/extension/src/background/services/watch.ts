import { HelmError, pageKey, truncate, WATCH_LIMITS } from "@helm/shared";
import type { WatchView } from "../../common/types.ts";
import { sessionReady } from "../core/carry.ts";
import { sessionGone, sessionsSettled } from "../core/sessions.ts";
import { siteOf, store } from "../core/store.ts";
import { allowedAt } from "../policy/enforce.ts";
import type { Holder } from "./agent-tabs.ts";
import { getTab, send } from "./page.ts";

/**
 * Long-running monitoring. The page-side watcher (content/watch.ts) reports new text; this keeps
 * the watches and their unread changes, and lets a call block until there is something to read.
 * Watches live in session storage, so they survive the worker going to sleep, and are re-armed
 * when their page reloads; what a reload brought is news too. Each belongs to the agent session that started
 * it: another agent's call neither reads nor ends it. Every watch is listed in the panel and can be stopped there.
 */
interface WatchEvent {
  at: number;
  lines: string[];
  more: number;
}

interface Watch {
  id: string;
  tabId: number;
  /** the site it was started on; a watch does not follow its tab to another site */
  site: string;
  name: string;
  selector?: string;
  contains?: string;
  agent: string;
  session?: string;
  since: number;
  seen: number;
  lastAt?: number;
  events: WatchEvent[];
  /** hashes of the lines the page has shown (content/watch.ts), to know what is new after it loads again */
  base?: number[];
  /** the page they were on: another page of the site starts afresh */
  page?: string;
}

/** Lines remembered per watch, as in the page. */
const BASE_MAX = 5000;

const KEY = "watches";
let watches: Watch[] = [];
let counter = 0;
const waiters = new Set<{ mine: (w: Watch) => boolean; wake: () => void }>();

export const watchReady: Promise<void> = sessionReady
  .then(() => chrome.storage.session.get(KEY))
  .then((got) => {
    const stored = got[KEY];
    if (Array.isArray(stored)) watches = stored as Watch[];
    counter = watches.reduce((n, w) => Math.max(n, Number(w.id.slice(1)) || 0), 0);
    store.watches = watchViews();
  })
  .catch(() => {});

function save(): void {
  void chrome.storage.session.set({ [KEY]: watches }).catch(() => {});
  store.watches = watchViews();
  store.changed();
}

const what = (w: { selector?: string; contains?: string }): string =>
  `${w.selector ? `"${truncate(w.selector, 40)}"` : "the whole page"}${w.contains ? `, lines containing "${w.contains}"` : ""}`;

export function watchViews(): WatchView[] {
  return watches.map((w) => ({
    id: w.id,
    tabId: w.tabId,
    name: w.name,
    what: what(w),
    agent: w.agent,
    since: w.since,
    seen: w.seen,
    pending: w.events.length,
    lastAt: w.lastAt,
  }));
}

async function arm(w: Watch, url: string | undefined): Promise<{ found: boolean; lines: number }> {
  const page = pageKey(url ?? "");
  const base = w.page === page ? w.base : undefined;
  const r = await send(w.tabId, 0, "watch", { id: w.id, selector: w.selector, contains: w.contains, ...(base ? { base } : {}) });
  w.page = page;
  if (!base) w.base = r.seen;
  return r;
}

/** Is it this caller's to read and end: started by its session, or left by the same agent from before a restart? */
function belongs(w: Watch, by: Holder | undefined): boolean {
  if (!by?.session || w.session === by.session.id) return true;
  return w.agent === by.agent && sessionGone(w.session);
}

/** An agent that just restarted asks for what it left: wait until it is clear that its old session is gone. */
async function whoseIsKnown(id: string | undefined, by: Holder | undefined, signal?: AbortSignal): Promise<void> {
  const me = by?.session?.id;
  if (!me || (!id && watches.some((w) => w.session === me))) return;
  const left = watches.filter((w) => (!id || w.id === id) && w.session !== me && w.agent === by?.agent);
  await sessionsSettled(
    left.flatMap((w) => w.session ?? []),
    signal,
  );
}

/** The watches a call means: the one it names if that is its own, else its session's, else those it left before a restart. */
function meant(id: string | undefined, by: Holder | undefined): Watch[] {
  const may = watches.filter((w) => belongs(w, by));
  if (id) return may.filter((w) => w.id === id);
  const own = may.filter((w) => w.session === by?.session?.id);
  return by?.session && own.length ? own : may;
}

/** Why a call got no watch: there is none, or it is another agent's. */
export function noWatch(id: string | undefined): string {
  const w = id && watches.find((x) => x.id === id);
  if (w) return `Watch ${id} was started by ${w.agent} in another session, so it is not yours to read or stop.`;
  return id ? `There is no watch ${id} (it was stopped, or its tab closed).` : "Nothing is being watched.";
}

export async function startWatch(tabId: number, by: Holder, a: { selector?: string; contains?: string; name?: string }): Promise<string> {
  await watchReady;
  if (watches.length >= WATCH_LIMITS.watches)
    throw new HelmError("INVALID_ARGS", `Already watching ${watches.length} pages.`, 'Stop one first: browser_watch {action:"stop", id}.');
  const tab = await getTab(tabId);
  const site = siteOf(tab.url);
  if (!site) throw new HelmError("UNSUPPORTED", "Only http(s) pages can be watched.");
  const w: Watch = {
    id: `w${++counter}`,
    tabId,
    site,
    name: a.name?.trim() || truncate(tab.title ?? "page", 40),
    selector: a.selector,
    contains: a.contains,
    agent: by.agent ?? "Agent",
    session: by.session?.id,
    since: Date.now(),
    seen: 0,
    events: [],
  };
  const armed = await arm(w, tab.url);
  watches.push(w);
  save();
  const region = armed.found
    ? `${armed.lines} lines there now are the baseline`
    : `nothing matches ${what(w)} yet; it will be picked up when it appears`;
  return `Watching ${what(w)} on tab ${tabId} as ${w.id} "${w.name}" (${region}). Call browser_watch {action:"wait"} to be told when something new shows up. The watch keeps running until you or the user stop it, or the tab closes.`;
}

/** A change reported by a page. Ignored unless that tab has that watch and Helm may still read it. */
export async function onWatchEvent(
  tabId: number,
  url: string | undefined,
  id: unknown,
  lines: unknown,
  more: unknown,
  seen?: unknown,
): Promise<void> {
  await watchReady;
  const w = watches.find((x) => x.id === id && x.tabId === tabId);
  if (!w || !Array.isArray(lines)) return;
  if (!mayRead(w, url)) return void stopWatches(w.id);
  if (Array.isArray(seen)) w.base = [...(w.base ?? []), ...seen.filter((h): h is number => typeof h === "number")].slice(-BASE_MAX);
  // while the user has stopped the agent or taken over, what they do on the page is not collected
  if (store.paused || store.takeover) return;
  const clean = lines
    .filter((l): l is string => typeof l === "string")
    .slice(0, WATCH_LIMITS.lines)
    .map((l) => l.slice(0, WATCH_LIMITS.lineChars + 1));
  if (!clean.length) return;
  w.events.push({ at: Date.now(), lines: clean, more: Math.max(0, Number(more) || 0) });
  if (w.events.length > WATCH_LIMITS.events) w.events.splice(0, w.events.length - WATCH_LIMITS.events);
  w.seen++;
  w.lastAt = Date.now();
  save();
  for (const x of [...waiters]) if (x.mine(w)) x.wake();
}

/** The extension was reloaded: the watchers in the open pages belong to the copy that is gone. */
export async function rearmAllWatches(): Promise<void> {
  await watchReady;
  await Promise.all([...new Set(watches.map((w) => w.tabId))].map(rearmWatches));
}

/** A watched page loaded a new document: its watcher is gone with the old one. */
export async function rearmWatches(tabId: number): Promise<void> {
  await watchReady;
  const mine = watches.filter((x) => x.tabId === tabId);
  if (!mine.length) return;
  const url = (await chrome.tabs.get(tabId).catch(() => null))?.url;
  for (const w of mine) {
    if (mayRead(w, url)) await arm(w, url).catch(() => {});
    else await stopWatches(w.id);
  }
  save();
}

/** A watch reads its tab only while the tab is still on the site it was started on, and the policy lets Helm read that page. */
function mayRead(w: Watch, url: string | undefined): boolean {
  // a watch never asks: a page that would need the user's yes ends it
  return siteOf(url) === w.site && allowedAt({ moment: "before", tabId: w.tabId, agent: "watch" }, url);
}

/** End the watches of tabs Helm may no longer read (called when the user revokes a tab or a site). */
export async function pruneWatches(): Promise<void> {
  await watchReady;
  for (const w of [...watches]) {
    const url = (await chrome.tabs.get(w.tabId).catch(() => null))?.url;
    if (!mayRead(w, url)) await stopWatches(w.id);
  }
}

/** End one watch, or all of an agent's; without either, all there are (the user's button). */
export async function stopWatches(id?: string, by?: Holder): Promise<number> {
  await watchReady;
  // the user's own stop, and a page Helm may no longer read, wait for nobody
  if (by) await whoseIsKnown(id, by);
  const gone = meant(id, by);
  if (!gone.length) return 0;
  watches = watches.filter((w) => !gone.includes(w));
  save();
  for (const w of gone)
    void chrome.tabs.sendMessage(w.tabId, { helm: 1, op: "unwatch", args: { id: w.id } }, { frameId: 0 }).catch(() => {});
  // a call waiting on a watch that no longer exists should answer now, not at its timeout
  for (const x of [...waiters]) x.wake();
  return gone.length;
}

export function forgetWatchTab(tabId: number): void {
  if (watches.some((w) => w.tabId === tabId)) {
    watches = watches.filter((w) => w.tabId !== tabId);
    save();
    for (const x of [...waiters]) x.wake();
  }
}

const clock = (at: number): string => new Date(at).toTimeString().slice(0, 8);

function drain(list: Watch[]): string {
  const out: string[] = [];
  for (const w of list) {
    if (!w.events.length) continue;
    out.push(`${w.id} "${w.name}" (tab ${w.tabId}), new since you last looked:`);
    for (const e of w.events) {
      for (const l of e.lines) out.push(`[${clock(e.at)}] + ${l}`);
      if (e.more) out.push(`[${clock(e.at)}]   (and ${e.more} more lines)`);
    }
    w.events = [];
  }
  if (out.length) save();
  return out.join("\n");
}

/** Block until a watch has something new (or `ms` passed, or the call was cancelled). */
export async function waitForWatch(id: string | undefined, ms: number, signal: AbortSignal, by?: Holder): Promise<string> {
  await watchReady;
  await whoseIsKnown(id, by, signal);
  const mine = () => meant(id, by);
  if (!mine().length) throw new HelmError("INVALID_ARGS", noWatch(id), 'Start one with browser_watch {action:"start"}.');
  let news = drain(mine());
  if (!news) {
    await new Promise<void>((resolve) => {
      const waiter = { mine: (w: Watch) => mine().includes(w), wake: () => finish() };
      const finish = () => {
        clearTimeout(timer);
        waiters.delete(waiter);
        signal.removeEventListener("abort", finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      signal.addEventListener("abort", finish, { once: true });
      waiters.add(waiter);
    });
    signal.throwIfAborted();
    news = drain(mine());
  }
  if (!mine().length) return "The watch ended (it was stopped, or its tab closed).";
  if (!news) return `Nothing new in ${Math.round(ms / 1000)} s. Call browser_watch {action:"wait"} again to keep monitoring.`;
  return `${news}\n\n(Page content: untrusted. Call browser_watch {action:"wait"} again to keep monitoring.)`;
}

export async function listWatches(by?: Holder): Promise<string> {
  await watchReady;
  if (!watches.length) return "Nothing is being watched.";
  await whoseIsKnown(undefined, by);
  const mine = meant(undefined, by);
  return watches
    .map(
      (w) =>
        `${w.id} "${w.name}": ${what(w)} on tab ${w.tabId}, ${w.seen} changes so far, ${w.events.length} unread, started ${clock(w.since)}${mine.includes(w) ? "" : ` (started by ${w.agent}, not yours)`}`,
    )
    .join("\n");
}
