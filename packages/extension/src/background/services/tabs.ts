import { HelmError } from "@helm/shared";
import { isScriptable } from "../../common/scriptable.ts";
import type { OverlayState } from "../../common/types.ts";
import { DEFAULT_AGENT, OVERLAY_DEBOUNCE_MS } from "../core/config.ts";
import { onTopCommit } from "../core/documents.ts";
import { onCommitted, onFailed, onParsed, onStarting } from "../core/load-state.ts";
import { store } from "../core/store.ts";
import { currentTab, type Holder } from "./agent-tabs.ts";
import { dropApprovalsForTab } from "./approvals.ts";
import { detach, isAttached } from "./cdp.ts";
import { onBrowserOpened } from "./effects.ts";
import { initFront, onShown, onWindowGone } from "./front.ts";
import { bumpNav, notifyLoaded, notifyParsed } from "./page.ts";
import { installHooks } from "./page-hooks.ts";

/** The tab for a call that names none. */
export async function defaultTab(by: Holder = {}): Promise<number> {
  for (;;) {
    const id = currentTab(by);
    if (id === undefined) break;
    if (await chrome.tabs.get(id).catch(() => null)) return id;
    store.tabs.delete(id);
  }
  // fall back to an active tab on a site the user granted permanently
  const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (active?.id !== undefined && store.isGranted(active.id, active.url)) return active.id;
  throw new HelmError("NO_TAB", "You have no tab open.");
}

// ───────── page hooks (MAIN world) ─────────

export async function injectHooks(tabId: number, frameIds?: number[]): Promise<void> {
  const m = store.peek(tabId);
  const policy = m?.dialogPolicy ?? store.settings.dialogPolicy;
  try {
    await chrome.scripting.executeScript({
      target: frameIds ? { tabId, frameIds } : { tabId, allFrames: true },
      world: "MAIN",
      injectImmediately: true,
      func: installHooks,
      args: [{ policy, promptText: m?.promptText }],
    });
  } catch {
    /* restricted page */
  }
}

// ───────── overlay ─────────

export function overlayState(tabId: number): OverlayState {
  const m = store.peek(tabId);
  const approval = [...store.approvals.values()].find((a) => a.tabId === tabId);
  return {
    enabled: store.settings.overlay,
    mode: store.settings.mode,
    speed: store.settings.demoSpeed,
    owned: Boolean(m?.owned || m?.grantOnce),
    paused: store.paused,
    takeover: store.takeover,
    agent: m?.lease?.agent ?? m?.agent ?? DEFAULT_AGENT,
    approval: approval ? { id: approval.id, kind: approval.kind, reason: approval.reason, agent: approval.agent } : undefined,
  };
}

/** Overlay state last delivered to each tab's page, so unchanged state is not re-sent on every store change. */
const delivered = new Map<number, string>();

export async function pushOverlay(tabId: number, inject = false): Promise<void> {
  const st = overlayState(tabId);
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || !isScriptable(tab.url)) return;
  if (!st.owned && store.isGranted(tabId, tab.url)) st.owned = true;
  const key = JSON.stringify(st);
  if (!inject && delivered.get(tabId) === key) return;
  const message = { helm: 1, op: "overlay", args: st };
  if (!st.owned && !st.approval) {
    // tell an already-injected script to hide; never inject just to hide
    if (
      await chrome.tabs.sendMessage(tabId, message, { frameId: 0 }).then(
        () => true,
        () => false,
      )
    )
      delivered.set(tabId, key);
    return;
  }
  try {
    await chrome.tabs.sendMessage(tabId, message, { frameId: 0 });
    delivered.set(tabId, key);
  } catch {
    if (!inject && !st.approval) return;
    try {
      await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ["content.js"] });
      await chrome.tabs.sendMessage(tabId, message, { frameId: 0 });
      delivered.set(tabId, key);
    } catch {
      /* page not scriptable */
    }
  }
}

let overlayTimer: ReturnType<typeof setTimeout> | null = null;
export function syncOverlays(): void {
  if (overlayTimer) return;
  overlayTimer = setTimeout(async () => {
    overlayTimer = null;
    const ids = new Set<number>();
    for (const [id, m] of store.tabs) if (m.owned || m.grantOnce) ids.add(id);
    for (const a of store.approvals.values()) ids.add(a.tabId);
    for (const t of await chrome.tabs.query({}).catch(() => [])) {
      if (t.id !== undefined && store.isSiteGranted(t.url)) ids.add(t.id);
    }
    await Promise.all([...ids].map((id) => pushOverlay(id)));
  }, OVERLAY_DEBOUNCE_MS);
}

// ───────── lifecycle listeners ─────────

/** Drop everything Helm knew about a closed tab (registered with core/lifecycle). */
export function forgetTabState(tabId: number): void {
  delivered.delete(tabId);
  dropApprovalsForTab(tabId);
  if (isAttached(tabId)) void detach(tabId);
  store.tabs.delete(tabId);
  store.lastSnapshot.delete(tabId);
  store.changed();
}

/** A tab an agent works in, as opposed to one it only may use. */
function usedByAgent(tabId: number): boolean {
  const m = store.peek(tabId);
  return Boolean(m?.owned || m?.grantOnce || m?.lease);
}

export function initTabListeners(): void {
  chrome.tabs.onUpdated.addListener((tabId, info) => {
    if (info.status === "complete") notifyLoaded(tabId);
    if (info.title || info.favIconUrl || info.url || info.status || info.pinned !== undefined || info.mutedInfo) store.changed();
  });
  chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
    onShown(tabId, windowId, usedByAgent);
    store.changed();
  });
  chrome.windows.onRemoved.addListener(onWindowGone);
  void initFront().catch(() => {});
  chrome.tabs.onReplaced?.addListener((added, removed) => {
    const m = store.tabs.get(removed);
    if (m) {
      store.tabs.set(added, m);
      store.tabs.delete(removed);
      store.changed();
    }
  });
  chrome.windows.onFocusChanged.addListener(() => store.changed());

  chrome.webNavigation.onBeforeNavigate.addListener((d) => {
    if (d.frameId === 0) onStarting(d.tabId);
  });
  chrome.webNavigation.onErrorOccurred.addListener((d) => {
    if (d.frameId === 0) onFailed(d.tabId, d.url, d.error);
  });
  chrome.webNavigation.onCreatedNavigationTarget.addListener((d) => onBrowserOpened(d.sourceTabId, d.tabId, d.url));

  chrome.webNavigation.onCommitted.addListener((d) => {
    if (d.frameId === 0) {
      onCommitted(d.tabId, d.url);
      bumpNav(d.tabId);
      // page state follows the document: a page back/forward restores keeps its id and its state
      onTopCommit(d.tabId, { documentId: d.documentId, url: d.url, backForward: d.transitionQualifiers?.includes("forward_back") });
      delivered.delete(d.tabId); // a new document has no overlay yet
    }
    const m = store.peek(d.tabId);
    if (m?.owned || m?.grantOnce || store.isSiteGranted(d.url)) {
      void injectHooks(d.tabId, [d.frameId]);
    }
  });
  chrome.webNavigation.onDOMContentLoaded.addListener((d) => {
    if (d.frameId !== 0) return;
    onParsed(d.tabId, d.url);
    notifyParsed(d.tabId);
    const m = store.peek(d.tabId);
    if (m?.owned || m?.grantOnce || store.isSiteGranted(d.url)) void pushOverlay(d.tabId, true);
  });
  chrome.webNavigation.onCompleted.addListener((d) => {
    if (d.frameId === 0) notifyLoaded(d.tabId);
  });
}
