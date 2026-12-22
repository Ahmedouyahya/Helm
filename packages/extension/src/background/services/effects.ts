import { HelmError, quote, type SessionInfo, shortUrl, truncate } from "@helm/shared";
import { store } from "../core/store.ts";
import { groupTab, own } from "./agent-tabs.ts";
import { writeClipboard } from "./clipboard.ts";
import { downloadLines, expectDownloads } from "./downloads.ts";
import { onTabOpened } from "./flows.ts";
import { returnFrom } from "./front.ts";

/**
 * New tabs, copies and files a page asks for while the agent acts on it.
 *
 * Browsers allow a pop-up or a clipboard write only right after a real click. Helm's clicks are not
 * real ones, so the browser refuses, and a "Copy" button or an "Open in new tab" link does nothing.
 * Helm does what the click would have done: it opens the tab itself (in the background, usable by the
 * agent) or writes the text. The request comes from the page, so it gets no more than a click gives it:
 * only while a call that acts on that very tab runs, one tab per call, web addresses only. Both are
 * named in the call's result, and so in Activity.
 */

/** Calls that stand for something the user would do with the mouse or keyboard, or that run code which can. */
const GESTURES = new Set([
  "browser_click",
  "browser_press",
  "browser_type",
  "browser_select",
  "browser_drag",
  "browser_upload",
  "browser_eval",
  "browser_inject",
  "browser_cdp",
]);

/** Longest text a page may copy. */
const COPY_MAX = 1_000_000;

interface Effects {
  agent: string;
  tabs: { id: number; url: string }[];
  /** new tabs beyond the first, and pop-ups without a web address */
  refused: number;
  copied?: string;
  copyError?: string;
  pending: Set<Promise<unknown>>;
  /** a new tab is on its way */
  opening?: boolean;
}

const acting = new Map<number, Effects>();

/** Run a call on a tab and add what its page opened or copied to the result. */
export async function withEffects<R extends { text: string }>(
  call: { tool: string; tabId: number; agent: string; session?: SessionInfo; url?: string },
  run: () => Promise<R>,
): Promise<R> {
  if (call.tabId < 0 || !GESTURES.has(call.tool)) return run();
  const outer = acting.get(call.tabId);
  const fx: Effects = { agent: call.agent, tabs: [], refused: 0, pending: new Set() };
  acting.set(call.tabId, fx);
  const since = Date.now();
  const over = await expectDownloads(call.tabId, call, call.url);
  try {
    const r = await run();
    while (fx.pending.size) await Promise.allSettled([...fx.pending]);
    const lines = [...report(fx), ...(await downloadLines(call.tabId, since))];
    return lines.length ? { ...r, text: `${r.text}\n\n${lines.join("\n")}` } : r;
  } finally {
    over();
    if (outer) acting.set(call.tabId, outer);
    else acting.delete(call.tabId);
  }
}

function report(fx: Effects): string[] {
  const out = fx.tabs.map(
    (t) => `Opened in a new tab: [${t.id}] ${shortUrl(t.url, 100)} (you can use it: pass tabId:${t.id}; this tab stays the current one).`,
  );
  if (fx.refused)
    out.push(
      fx.tabs.length
        ? `The page asked for ${fx.refused} more new tab(s); only one opens per action, as for a real click.`
        : "The page tried to open a new window without a web address, and the browser blocked it.",
    );
  // page content: quoted like everything else the page says
  if (fx.copied !== undefined)
    out.push(`The page copied ${fx.copied.length} characters to the clipboard: ${quote(truncate(fx.copied, 200))}`);
  if (fx.copyError) out.push(`The page tried to copy text, but the clipboard refused it: ${fx.copyError}`);
  return out;
}

function track<T>(fx: Effects, work: Promise<T>): Promise<T> {
  fx.pending.add(work);
  void work.catch(() => {}).finally(() => fx.pending.delete(work));
  return work;
}

/** A page asks for a new tab the browser would not give it. */
export function onPageOpen(tabId: number, url: unknown): void {
  const fx = acting.get(tabId);
  if (!fx) return;
  if (typeof url !== "string" || !/^https?:\/\//i.test(url) || fx.tabs.length || fx.opening) {
    fx.refused++;
    return;
  }
  fx.opening = true;
  void track(
    fx,
    chrome.tabs.get(tabId).then(async (from) => {
      const tab = await chrome.tabs.create({ url, active: false, windowId: from.windowId, openerTabId: tabId, index: from.index + 1 });
      if (tab.id !== undefined) adopt(fx, tabId, tab.id, tab.windowId, url);
    }),
  );
}

/** The browser itself opened a tab for a page the agent is acting on (a trusted click, a link it let through). */
export function onBrowserOpened(sourceTabId: number, tabId: number, url: string): void {
  const fx = acting.get(sourceTabId);
  if (!fx || fx.tabs.some((t) => t.id === tabId)) return;
  void track(
    fx,
    chrome.tabs.get(tabId).then(async (t) => {
      adopt(fx, sourceTabId, tabId, t.windowId, url);
      await returnFrom(t, sourceTabId);
    }),
  );
}

/** The agent's click made this tab, so it is the agent's, like one it opened by address. */
function adopt(fx: Effects, from: number, tabId: number, windowId: number, url: string): void {
  const lease = store.peek(from)?.lease;
  // the tab acted on stays the one calls without a tabId go to
  own(tabId, { agent: fx.agent, lease }, false);
  onTabOpened(tabId, from);
  fx.tabs.push({ id: tabId, url });
  const by = { agent: fx.agent, session: lease && { id: lease.session, label: lease.agent } };
  void groupTab(tabId, windowId, by);
  // many of these are there only to start a file
  void expectDownloads(tabId, by, url).then((over) => over());
}

/** A page asks to copy text the browser would not let it copy. Resolves whether it was written. */
export async function onPageCopy(tabId: number, text: unknown): Promise<boolean> {
  const fx = acting.get(tabId);
  if (!fx || typeof text !== "string" || !text || text.length > COPY_MAX) return false;
  try {
    await track(fx, writeClipboard(text));
    fx.copied = text;
    return true;
  } catch (e) {
    fx.copyError = e instanceof HelmError ? e.message : String((e as Error)?.message ?? e);
    return false;
  }
}
