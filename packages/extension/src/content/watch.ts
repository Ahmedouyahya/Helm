import { WATCH_LIMITS } from "@helm/shared/constants";
import { deepQueryAll } from "./dom.ts";
import { keepPageLive, sleep } from "./wait.ts";

/**
 * Page-side half of browser_watch: notice new text in the page (or one region of it) and tell the
 * worker. One MutationObserver per watch; the work happens after the page has gone quiet, so a
 * busy page costs one pass per burst of changes. The waits run on the worker's clock (wait.ts sleep):
 * browsers slow a background tab's own timers down to one a minute, and watched tabs are background tabs.
 */
interface Active {
  observer: MutationObserver;
  /** a check is on its way */
  pending: boolean;
  changedAt: number;
  /** when the pending check was first asked for, so a page that never goes quiet is still read */
  dueSince: number;
  /**
   * How many times each line has been on the page at once: a line is news when it shows up more often than
   * ever before. Lines are kept as short hashes, which the worker keeps too, so that a page which reloads
   * itself is compared with what it was and not with nothing.
   */
  seen: Map<number, number>;
  selector?: string;
  contains?: string;
}

const SETTLE_MS = 250;
/** A page that keeps changing (a ticker, a typing indicator) is read at least this often. */
const MAX_WAIT_MS = 1500;
/** How often a page in the background is told that somebody still waits for it. */
const LIVE_EVERY_MS = 20_000;
/** Lines remembered per watch; the oldest go first on a page that never stops producing text. */
const SEEN_MAX = 5000;
const active = new Map<string, Active>();

function linesOf(selector: string | undefined): { lines: string[]; found: boolean } {
  let root: Element | null = document.body;
  if (selector) {
    try {
      root = deepQueryAll(selector)[0] ?? null;
    } catch {
      root = null;
    }
  }
  if (!root) return { lines: [], found: false };
  // innerText follows what is visible, one line per block
  const visible = (root as HTMLElement).innerText;
  const lines = (typeof visible === "string" ? visible.split("\n") : textNodes(root))
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l.length > 1);
  return { lines, found: true };
}

/** Where there is no layout to ask (no innerText): each run of text is a line. */
function textNodes(root: Element): string[] {
  const out: string[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) out.push(n.nodeValue ?? "");
  return out;
}

/** FNV-1a, 32 bits. */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

function count(hashes: number[]): Map<number, number> {
  const n = new Map<number, number>();
  for (const h of hashes) n.set(h, (n.get(h) ?? 0) + 1);
  return n;
}

/** The lines that are on the page more often than they have ever been: a second "ok" is news, a re-render is not. */
function remember(w: Active, lines: string[]): string[] {
  const now = new Map<number, { line: string; n: number }>();
  for (const line of lines) {
    const h = hash(line);
    now.set(h, { line, n: (now.get(h)?.n ?? 0) + 1 });
  }
  const added: string[] = [];
  for (const [h, { line, n }] of now) {
    const before = w.seen.get(h) ?? 0;
    if (n <= before) continue;
    w.seen.set(h, n);
    for (let i = before; i < n; i++) added.push(line);
  }
  if (w.seen.size > SEEN_MAX) {
    // forget the oldest lines that are no longer on the page; those still there would only be reported again
    for (const l of w.seen.keys()) {
      if (w.seen.size <= SEEN_MAX) break;
      if (!now.has(l)) w.seen.delete(l);
    }
  }
  return added;
}

function check(id: string): void {
  const w = active.get(id);
  if (!w) return;
  let added = remember(w, linesOf(w.selector).lines);
  const seen = added.map(hash);
  const needle = w.contains?.toLowerCase();
  if (needle) added = added.filter((l) => l.toLowerCase().includes(needle));
  if (!added.length) return;
  const lines = added
    .slice(0, WATCH_LIMITS.lines)
    .map((l) => (l.length > WATCH_LIMITS.lineChars ? `${l.slice(0, WATCH_LIMITS.lineChars)}…` : l));
  try {
    void chrome.runtime.sendMessage({ helmWatch: 1, id, lines, more: added.length - lines.length, seen }).catch(() => {});
  } catch {
    // the extension was reloaded: this script is orphaned, stop observing
    watchStop({ id });
  }
}

/** Read the page once it has been quiet for a moment, or has not been read for long enough. */
async function settle(id: string, w: Active): Promise<void> {
  if (w.pending) return;
  w.pending = true;
  for (;;) {
    const t = Date.now();
    const wait = Math.min(w.changedAt + SETTLE_MS, w.dueSince + MAX_WAIT_MS) - t;
    if (wait <= 0) break;
    await sleep(wait);
    if (active.get(id) !== w) return;
  }
  w.pending = false;
  w.dueSince = 0;
  check(id);
}

let keeping = false;
/** A page nobody looks at gets its own timers on time while it is watched: many poll their server with them. */
async function keepLive(): Promise<void> {
  if (keeping) return;
  keeping = true;
  while (active.size) {
    keepPageLive("watch");
    await sleep(LIVE_EVERY_MS);
  }
  keeping = false;
}

/**
 * Start (or restart) a watch in this document. What is on the page now is the baseline, not news; unless
 * `base` says what was there before the page was loaded again: then what it did not have is news.
 */
export function watchStart(a: { id: string; selector?: string; contains?: string; base?: number[] }): {
  found: boolean;
  lines: number;
  seen: number[];
} {
  watchStop({ id: a.id });
  const now = linesOf(a.selector);
  const w: Active = {
    observer: new MutationObserver(() => {
      const t = Date.now();
      if (!w.dueSince) w.dueSince = t;
      w.changedAt = t;
      void settle(a.id, w);
    }),
    pending: false,
    changedAt: 0,
    dueSince: 0,
    seen: count(a.base ?? now.lines.map(hash)),
    selector: a.selector,
    contains: a.contains,
  };
  // the document, not the region: the region may not exist yet, or may be replaced wholesale
  w.observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true });
  active.set(a.id, w);
  void keepLive();
  if (a.base) {
    w.changedAt = w.dueSince = Date.now();
    void settle(a.id, w);
  }
  return { found: now.found, lines: now.lines.length, seen: now.lines.slice(0, SEEN_MAX).map(hash) };
}

export function watchStop(a: { id?: string }): number {
  let n = 0;
  for (const [id, w] of active) {
    if (a.id && a.id !== id) continue;
    w.observer.disconnect();
    active.delete(id);
    n++;
  }
  return n;
}
