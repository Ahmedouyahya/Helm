import { HelmError, toErrorShape } from "@helm/shared";
import { type ApprovalDecision, DEMO_SPEEDS, type PanelMessage, TICK_MAX_MS, type UiMessage } from "../common/types.ts";
import { handBack, setPaused, setTakeover, updateBadge } from "./control.ts";
import { connect, reconnect, setHandlers } from "./core/bridge-link.ts";
import { forgetTabDocs } from "./core/documents.ts";
import { initTabLifecycle, onTabClosed } from "./core/lifecycle.ts";
import { store } from "./core/store.ts";
import { abortAll, cancelCall, handleCall } from "./executor/index.ts";
import { panelRequest } from "./panel-rpc.ts";
import { decide, onNotificationButton } from "./services/approvals.ts";
import { initCdpEvents } from "./services/cdp.ts";
import { initDeep, resyncDeep } from "./services/deep/lifecycle.ts";
import { forgetFlowTab, isRecording, onUserNavigate, onUserStep } from "./services/flows.ts";
import { noteAnnounced } from "./services/memory.ts";
import { forgetTab, initWebRequest, updateHeaderListeners } from "./services/network.ts";
import { forgetTabPages, send } from "./services/page.ts";
import { forgetTabState, initTabListeners, syncOverlays } from "./services/tabs.ts";
import { forgetWatchTab, onWatchEvent, rearmWatches } from "./services/watch.ts";

/**
 * Composition root of the service worker: registers every listener (synchronously, as MV3
 * requires), wires modules together, and boots. Logic lives in the modules it imports.
 */

// ───────── listeners must be registered synchronously at top level (MV3) ─────────

initTabLifecycle();
initTabListeners();
initWebRequest();
initCdpEvents();
initDeep();
setHandlers({
  call: handleCall,
  cancel: cancelCall,
  lost: () => abortAll(new HelmError("NOT_CONNECTED", "The connection to the bridge closed, so this call could not report back.")),
});
// everything keyed by tab id is dropped when the tab closes
onTabClosed(forgetTabState);
onTabClosed(forgetTabPages);
onTabClosed(forgetTabDocs);
onTabClosed(forgetWatchTab);
onTabClosed(forgetFlowTab);
onTabClosed(forgetTab);
store.onChange(() => syncOverlays());

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});
chrome.runtime.onStartup.addListener(() => void connect());
void chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

void chrome.alarms.create("helm-keepalive", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "helm-keepalive") void connect();
});

chrome.commands?.onCommand.addListener((cmd) => {
  if (cmd === "toggle-pause") setPaused(!store.paused);
});

chrome.notifications?.onButtonClicked.addListener(onNotificationButton);
chrome.notifications?.onClicked.addListener((id) => {
  if (id.startsWith("helm-approval-")) {
    const a = store.approvals.get(id.replace(/^helm-approval-/, ""));
    if (a) void chrome.tabs.update(a.tabId, { active: true }).catch(() => {});
  }
});

store.onChange(updateBadge);

// ───────── content-script UI (overlay pill & claim card) ─────────

const DECISIONS: readonly ApprovalDecision[] = ["once", "always", "deny"];

chrome.runtime.onMessage.addListener((msg: UiMessage, sender, reply) => {
  if (!msg || (msg as { helmUi?: number }).helmUi !== 1) return;
  if (sender.id !== chrome.runtime.id || !sender.tab?.id) return;
  const tabId = sender.tab.id;
  if (msg.action === "stop") setPaused(true);
  else if (msg.action === "resume") handBack();
  else if (msg.action === "speed") {
    // the demo caption's pace button; only a known pace is accepted from a page
    if (DEMO_SPEEDS.includes(msg.speed) && store.settings.demoSpeed !== msg.speed) {
      store.settings.demoSpeed = msg.speed;
      store.changed();
      void store.persist();
      syncOverlays();
    }
  } else if (msg.action === "decide") {
    const a = store.approvals.get(msg.id);
    // the page overlay may only answer for its own tab, and only with a known decision
    if (a && a.tabId === tabId && DECISIONS.includes(msg.decision)) decide(msg.id, msg.decision);
  }
  reply({ ok: true });
});

// ───────── timers for hidden pages ─────────
// Browsers clamp timers in hidden tabs to about one per second; the worker's are not, so a content
// script in a background tab asks the worker to time its short waits (content/wait.ts sleep).

chrome.runtime.onMessage.addListener((msg: { helmTick?: number; ms?: number }, sender, reply) => {
  if (msg?.helmTick !== 1 || sender.id !== chrome.runtime.id) return;
  setTimeout(() => reply(true), Math.min(Math.max(0, Number(msg.ms) || 0), TICK_MAX_MS));
  return true;
});

// ───────── what a page is about to act on (kept for site memory when the action navigates away) ─────────

chrome.runtime.onMessage.addListener((msg: { helmTarget?: number; target?: unknown }, sender) => {
  if (msg?.helmTarget !== 1 || sender.id !== chrome.runtime.id || sender.tab?.id === undefined || sender.frameId !== 0) return;
  noteAnnounced(sender.tab.id, msg.target);
});

// ───────── watched pages (browser_watch) ─────────

chrome.runtime.onMessage.addListener((msg: { helmWatch?: number; id?: unknown; lines?: unknown; more?: unknown }, sender) => {
  if (msg?.helmWatch !== 1 || sender.id !== chrome.runtime.id || sender.tab?.id === undefined || sender.frameId !== 0) return;
  void onWatchEvent(sender.tab.id, sender.tab.url, msg.id, msg.lines, msg.more);
});
// a reload or navigation takes the page's watcher (and a flow recorder) with it
chrome.webNavigation.onCompleted.addListener((d) => {
  if (d.frameId !== 0) return;
  void rearmWatches(d.tabId);
  if (isRecording(d.tabId)) void send(d.tabId, 0, "record", { on: true }).catch(() => {});
});

// ───────── flows recorded by the user (panel → Flows → Record) ─────────

chrome.runtime.onMessage.addListener((msg: { helmRecord?: number; step?: unknown }, sender) => {
  if (msg?.helmRecord !== 1 || sender.id !== chrome.runtime.id || sender.tab?.id === undefined) return;
  const s = msg.step as Parameters<typeof onUserStep>[1] | undefined;
  if (s && typeof s.kind === "string") onUserStep(sender.tab.id, s);
});
// an address the user typed (or a bookmark) while recording is a navigation step; link clicks are already clicks
chrome.webNavigation.onCommitted.addListener((d) => {
  if (d.frameId === 0 && ["typed", "auto_bookmark", "generated"].includes(d.transitionType) && isRecording(d.tabId))
    onUserNavigate(d.tabId, d.url);
});

// ───────── side panel ─────────

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "panel" || port.sender?.id !== chrome.runtime.id) return;
  store.panels.add(port);
  void (async () => {
    await store.ready;
    port.postMessage({ type: "init", state: await store.buildState(), activity: store.activity });
  })();
  port.onMessage.addListener((m: PanelMessage) => {
    if (m?.type !== "req") return;
    void (async () => {
      try {
        const data = await panelRequest(m.req);
        port.postMessage({ type: "res", id: m.id, ok: true, data });
      } catch (e) {
        port.postMessage({ type: "res", id: m.id, ok: false, error: toErrorShape(e).message });
      }
    })();
  });
  port.onDisconnect.addListener(() => store.panels.delete(port));
});

// ───────── test hook ─────────
// Only E2E builds (HELM_E2E=1, dist-e2e) expose internals to the harness; production builds drop this block.
if (__HELM_E2E__)
  (globalThis as unknown as { __helm: unknown }).__helm = { store, setPaused, setTakeover, decide, reconnect, panelRequest };

// ───────── boot ─────────

void (async () => {
  await store.ready;
  await resyncDeep();
  updateHeaderListeners();
  updateBadge();
  store.changed();
  void connect();
  syncOverlays();
})();
