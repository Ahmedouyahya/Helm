import { WATCH_LIMITS } from "@helm/shared/constants";

/**
 * Page-side half of browser_watch: notice new text in the page (or one region of it) and tell the
 * worker. One MutationObserver per watch; the work happens after the page has gone quiet, so a
 * busy page costs one pass per burst of changes.
 */
interface Active {
  observer: MutationObserver;
  timer: ReturnType<typeof setTimeout> | null;
  /** when the pending check was first asked for, so a page that never goes quiet is still read */
  dueSince: number;
  /** how many times each line has been on the page at once: a line is news when it shows up more often than ever before */
  seen: Map<string, number>;
  selector?: string;
  contains?: string;
}

const SETTLE_MS = 400;
/** A page that keeps changing (a ticker, a typing indicator) is read at least this often. */
const MAX_WAIT_MS = 2000;
/** Lines remembered per watch; the oldest go first on a page that never stops producing text. */
const SEEN_MAX = 5000;
const active = new Map<string, Active>();

function linesOf(selector: string | undefined): { lines: string[]; found: boolean } {
  let root: Element | null = document.body;
  if (selector) {
    try {
      root = document.querySelector(selector);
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

function countLines(lines: string[]): Map<string, number> {
  const n = new Map<string, number>();
  for (const l of lines) n.set(l, (n.get(l) ?? 0) + 1);
  return n;
}

/** The lines that are on the page more often than they have ever been: a second "ok" is news, a re-render is not. */
function remember(w: Active, lines: string[]): string[] {
  const now = countLines(lines);
  const added: string[] = [];
  for (const [l, n] of now) {
    const before = w.seen.get(l) ?? 0;
    if (n <= before) continue;
    w.seen.set(l, n);
    for (let i = before; i < n; i++) added.push(l);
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
  w.timer = null;
  w.dueSince = 0;
  let added = remember(w, linesOf(w.selector).lines);
  const needle = w.contains?.toLowerCase();
  if (needle) added = added.filter((l) => l.toLowerCase().includes(needle));
  if (!added.length) return;
  const lines = added
    .slice(0, WATCH_LIMITS.lines)
    .map((l) => (l.length > WATCH_LIMITS.lineChars ? `${l.slice(0, WATCH_LIMITS.lineChars)}…` : l));
  try {
    void chrome.runtime.sendMessage({ helmWatch: 1, id, lines, more: added.length - lines.length }).catch(() => {});
  } catch {
    // the extension was reloaded: this script is orphaned, stop observing
    watchStop({ id });
  }
}

/** Start (or restart) a watch in this document. What is on the page now is the baseline, not news. */
export function watchStart(a: { id: string; selector?: string; contains?: string }): { found: boolean; lines: number } {
  watchStop({ id: a.id });
  const now = linesOf(a.selector);
  const w: Active = {
    observer: new MutationObserver(() => {
      const t = Date.now();
      if (!w.dueSince) w.dueSince = t;
      if (w.timer) clearTimeout(w.timer);
      w.timer = setTimeout(() => check(a.id), Math.max(0, Math.min(SETTLE_MS, w.dueSince + MAX_WAIT_MS - t)));
    }),
    timer: null,
    dueSince: 0,
    seen: countLines(now.lines),
    selector: a.selector,
    contains: a.contains,
  };
  // the document, not the region: the region may not exist yet, or may be replaced wholesale
  w.observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true });
  active.set(a.id, w);
  return { found: now.found, lines: now.lines.length };
}

export function watchStop(a: { id?: string }): number {
  let n = 0;
  for (const [id, w] of active) {
    if (a.id && a.id !== id) continue;
    w.observer.disconnect();
    if (w.timer) clearTimeout(w.timer);
    active.delete(id);
    n++;
  }
  return n;
}
