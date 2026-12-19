/**
 * One place that learns when a tab goes away. Every module that keeps per-tab state registers a
 * cleanup here (from the composition root, background/index.ts) instead of adding its own
 * chrome.tabs.onRemoved listener, so nothing keyed by tab id outlives its tab.
 */
type TabHook = (tabId: number) => void;

const closedHooks = new Set<TabHook>();

/** Run `fn` whenever a tab closes. Returns an unsubscribe function. */
export function onTabClosed(fn: TabHook): () => void {
  closedHooks.add(fn);
  return () => closedHooks.delete(fn);
}

/** Dispatch a tab close to every hook; one failing hook does not stop the others. */
export function tabClosed(tabId: number): void {
  for (const fn of closedHooks) {
    try {
      fn(tabId);
    } catch (e) {
      console.warn("[helm] tab cleanup failed", e);
    }
  }
}

/** Register the single chrome.tabs.onRemoved listener (must run at worker top level). */
export function initTabLifecycle(): void {
  chrome.tabs.onRemoved.addListener((tabId) => tabClosed(tabId));
}
