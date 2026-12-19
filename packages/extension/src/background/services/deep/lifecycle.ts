import { HelmError } from "@helm/shared";
import { laneSignal } from "../../core/cancellation.ts";
import { store } from "../../core/store.ts";
import { adoptSessions, attach, cdp, detach, enableDomain, isAttached, onDetached, onEvent } from "../cdp.ts";
import { attachCdpNetwork, isCapturing } from "../network.ts";
import { interceptRules } from "./intercept.ts";

/**
 * Deep mode = Helm's debugger session on a tab. This module owns turning it on and off and what
 * every session needs: dialog handling, interception and (when capturing) the network listener.
 * TabMeta.deep mirrors whether a session exists; the detach hook keeps it honest.
 */

export async function enableDeep(tabId: number): Promise<void> {
  if (isAttached(tabId)) {
    markDeep(tabId, true);
    return;
  }
  await attach(tabId);
  try {
    await setupSession(tabId);
  } catch (e) {
    await detach(tabId);
    throw new HelmError("UNSUPPORTED", `Deep mode could not start on tab ${tabId}: ${(e as Error).message}`);
  }
  markDeep(tabId, true);
}

export async function disableDeep(tabId: number): Promise<void> {
  // the detach hook resets the tab's deep-mode state
  await detach(tabId);
  markDeep(tabId, false);
}

/** Keep TabMeta.deep and interception state in step with the debugger, whatever ended the session. */
export function initDeep(): void {
  onDetached((tabId, reason) => {
    interceptRules.forget(tabId);
    markDeep(tabId, false);
    if (reason === "canceled_by_user") console.info(`[helm] deep mode ended by the user on tab ${tabId}`);
  });
}

/**
 * After a worker restart: re-adopt sessions that survived and set them up again. Interception rules
 * lived in memory, so Fetch is switched off first; otherwise every request on the tab would stay paused.
 * Tabs whose session did not survive are re-attached, or marked as no longer in deep mode.
 */
export async function resyncDeep(): Promise<void> {
  const deepTabs = [...store.tabs].filter(([, m]) => m.deep).map(([id]) => id);
  const adopted = new Set(await adoptSessions(deepTabs));
  for (const tabId of deepTabs) {
    try {
      if (adopted.has(tabId)) {
        await cdp(tabId, "Fetch.disable").catch(() => {});
        await setupSession(tabId);
      } else await enableDeep(tabId);
    } catch {
      await detach(tabId);
      markDeep(tabId, false);
    }
  }
}

async function setupSession(tabId: number): Promise<void> {
  await enableDomain(tabId, "Page");
  onEvent(tabId, (method, p) => {
    if (method === "Page.javascriptDialogOpening") handleDialog(tabId, p);
    else if (method === "Fetch.requestPaused") void interceptRules.onPaused(tabId, p);
  });
  if (isCapturing(tabId)) await attachCdpNetwork(tabId);
}

/**
 * Answer a JavaScript dialog per the tab's policy, but only while an agent call is working on the
 * tab. A dialog the user triggers while browsing a granted site is theirs to answer.
 */
function handleDialog(tabId: number, p: Record<string, unknown>): void {
  const lane = laneSignal(tabId);
  if (!lane || lane.aborted) return;
  const policy = store.peek(tabId)?.dialogPolicy ?? store.settings.dialogPolicy;
  if (policy === "ask") return;
  void cdp(tabId, "Page.handleJavaScriptDialog", {
    accept: policy === "accept",
    promptText: p.type === "prompt" ? (store.peek(tabId)?.promptText ?? String(p.defaultPrompt ?? "")) : undefined,
  }).catch(() => {});
}

function markDeep(tabId: number, on: boolean): void {
  const m = on ? store.meta(tabId) : store.peek(tabId);
  if (m && m.deep !== on) {
    m.deep = on;
    store.changed();
  }
}
