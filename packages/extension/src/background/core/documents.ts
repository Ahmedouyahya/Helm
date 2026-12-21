/**
 * State that belongs to a page, not to the tab showing it.
 *
 * Chrome names every loaded document (webNavigation `documentId`). A page that back/forward brings
 * back from the browser's cache keeps its id, so its state comes back with it; a new page in the same
 * tab gets a new id and starts clean. Nothing here is guessed from URLs, with one exception made on
 * purpose: a new document reached by back/forward at the address of a page that held a secret is
 * treated as holding it too, because the browser may restore that page's form values into it.
 *
 * This module owns its state and its storage (session storage, so it survives a worker restart).
 */

import { sessionReady } from "./carry.ts";

interface Doc {
  id: string;
  /** address without its #fragment */
  url: string;
  /** a saved secret was typed into this document */
  secret: boolean;
}

interface TabDocs {
  /** recent documents of the tab, oldest first; the last one is showing */
  docs: Doc[];
  /**
   * Agent code ran in this tab. Kept for the tab's life, not the page's: init scripts, CDP hooks
   * and request mocks outlive a navigation, so a later page in the tab is not known to be clean.
   */
  scripted?: boolean;
}

/** How many past documents a tab remembers, for back/forward. */
const HISTORY = 20;
const KEY = "documents";

const tabs = new Map<number, TabDocs>();
/** duplicates waiting for their first page: the secret pages of the tab they were copied from */
const inherit = new Map<number, string[]>();
let seq = 0;

export const documentsReady: Promise<void> = sessionReady
  .then(() => chrome.storage.session.get(KEY))
  .then((r) => {
    const saved = (r as Record<string, [number, TabDocs][] | undefined>)[KEY] ?? [];
    for (const [id, t] of saved) tabs.set(id, t);
  })
  .catch(() => {});

const bare = (url: string | undefined) => (url ?? "").split("#")[0] ?? "";

function save(): void {
  void chrome.storage.session.set({ [KEY]: [...tabs.entries()] }).catch(() => {});
}

function current(tabId: number): Doc | undefined {
  const d = tabs.get(tabId)?.docs;
  return d?.[d.length - 1];
}

/** The top frame of a tab committed a document (a load, a reload, back/forward, a bfcache restore). */
export function onTopCommit(tabId: number, nav: { documentId?: string; url?: string; backForward?: boolean }): void {
  const t = tabs.get(tabId) ?? { docs: [] };
  tabs.set(tabId, t);
  const id = nav.documentId ?? `${tabId}:${++seq}`;
  const url = bare(nav.url);
  const known = t.docs.findIndex((d) => d.id === id);
  if (known >= 0) {
    // the same document again (restored from the back/forward cache): its state is still true
    const [doc] = t.docs.splice(known, 1);
    if (doc) t.docs.push(doc);
  } else {
    const restored = nav.backForward === true && t.docs.some((d) => d.secret && d.url === url);
    const copied = inherit.get(tabId)?.includes(url) === true;
    t.docs.push({ id, url, secret: restored || copied });
    if (t.docs.length > HISTORY) t.docs.splice(0, t.docs.length - HISTORY);
  }
  inherit.delete(tabId);
  save();
}

/** A saved secret was just typed into the page this tab is showing. */
export function markSecret(tabId: number, url: string | undefined): void {
  const doc = current(tabId);
  if (doc) doc.secret = true;
  else tabs.set(tabId, { docs: [{ id: `${tabId}:${++seq}`, url: bare(url), secret: true }] });
  save();
}

/** A call that can run agent code in the page is about to run in this tab. */
export function markScripted(tabId: number): void {
  const t = tabs.get(tabId) ?? { docs: [] };
  tabs.set(tabId, t);
  if (t.scripted) return;
  t.scripted = true;
  save();
}

export function tabScripted(tabId: number): boolean {
  return tabs.get(tabId)?.scripted === true;
}

/** True while the page showing in the tab holds a typed secret. */
export function holdsSecret(tabId: number): boolean {
  return current(tabId)?.secret === true;
}

/** A tab was duplicated: a duplicate restores form values, so a secret page comes along. */
export function inheritDocs(from: number, to: number): void {
  const doc = current(from);
  if (!doc?.secret) return;
  const now = current(to);
  if (now && now.url === doc.url) {
    // the copy already committed its page
    now.secret = true;
    save();
  } else inherit.set(to, [doc.url]);
}

export function forgetTabDocs(tabId: number): void {
  inherit.delete(tabId);
  if (tabs.delete(tabId)) save();
}
