import { APPROVAL_TIMEOUT_MS, HelmError } from "@helm/shared";
import type { Approval, ApprovalDecision, ApprovalKind } from "../../common/types.ts";
import { originOf, store } from "../core/store.ts";

interface Waiter {
  resolve: (d: ApprovalDecision) => void;
}
const waiters = new Map<string, Set<Waiter>>();

const TITLES: Record<ApprovalKind, string> = {
  claim: "Let the agent drive this tab?",
  deep: "Turn on deep mode?",
  risky: "Allow this action?",
  sensitive: "Sensitive site - continue?",
  guard: "Helm guard is holding a call",
  close: "Close your tab?",
  download: "Save this file?",
  upload: "Send files to this page?",
};

/** Cards about a tab as a whole: calls that ask the same thing share one. Every other card is about one action. */
const SHARED = new Set<ApprovalKind>(["claim", "deep", "sensitive"]);
/** Cards that may come up with no tab to show them on: they are asked in the panel only. */
const TABLESS = new Set<ApprovalKind>(["guard", "download"]);

/**
 * Ask the user (panel card + on-page card + optional notification).
 * Resolves with the decision; "deny" on timeout or tab close.
 */
export async function requestApproval(
  kind: ApprovalKind,
  tabId: number,
  opts: { reason?: string; agent?: string; signal?: AbortSignal; timeoutMs?: number; url?: string } = {},
): Promise<ApprovalDecision> {
  const tab =
    tabId < 0 && TABLESS.has(kind)
      ? { title: opts.url ?? "New tab", url: opts.url ?? "", favIconUrl: undefined }
      : await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) throw new HelmError("NO_TAB", `Tab ${tabId} does not exist.`);
  for (const a of store.approvals.values()) {
    // a sensitive card names what is asked for (the page, or the cookies of a host): a yes counts for that alone
    if (kind === "sensitive" && a.reason !== opts.reason) continue;
    if (SHARED.has(kind) && a.tabId === tabId && a.kind === kind) return wait(a, opts.signal);
  }
  const now = Date.now();
  const a: Approval = {
    id: crypto.randomUUID(),
    kind,
    tabId,
    title: tab.title || tab.url || "Untitled tab",
    url: tab.url ?? "",
    origin: originOf(tab.url) ?? tab.url ?? "",
    favIconUrl: tab.favIconUrl,
    reason: opts.reason,
    agent: opts.agent,
    created: now,
    expires: now + (opts.timeoutMs ?? APPROVAL_TIMEOUT_MS),
  };
  store.approvals.set(a.id, a);
  store.changed();
  void notify(a);
  return wait(a, opts.signal, opts.timeoutMs ?? APPROVAL_TIMEOUT_MS);
}

/**
 * Wait for the user's decision on `a`. Several calls may wait on one card (same tab and kind);
 * each gets the decision. A waiter whose call is cancelled stops waiting, and when no waiter is
 * left the card is withdrawn, so a card never outlives the calls that asked for it.
 */
function wait(a: Approval, signal?: AbortSignal, timeoutMs = Math.max(1000, a.expires - Date.now())): Promise<ApprovalDecision> {
  return new Promise((resolve) => {
    const set = waiters.get(a.id) ?? new Set<Waiter>();
    waiters.set(a.id, set);
    const timer = setTimeout(() => decide(a.id, "deny"), timeoutMs);
    const waiter: Waiter = {
      resolve: (d) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        resolve(d);
      },
    };
    const onAbort = () => {
      set.delete(waiter);
      waiter.resolve("deny");
      if (!set.size) withdraw(a.id);
    };
    set.add(waiter);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Remove a card nobody waits for any more, without counting it as the user's answer. */
function withdraw(id: string): void {
  if (!store.approvals.delete(id)) return;
  waiters.delete(id);
  store.changed();
  void chrome.notifications?.clear(`helm-approval-${id}`).catch(() => {});
}

export function decide(id: string, decision: ApprovalDecision): boolean {
  const a = store.approvals.get(id);
  if (!a) return false;
  // an hour is for a site's tabs; a yes to one action stays a yes to that action
  const said = decision === "hour" && a.kind !== "claim" ? "once" : decision;
  store.approvals.delete(id);
  const set = waiters.get(id);
  waiters.delete(id);
  store.changed();
  void chrome.notifications?.clear(`helm-approval-${id}`).catch(() => {});
  for (const w of set ?? []) w.resolve(said);
  return true;
}

export function dropApprovalsForTab(tabId: number): void {
  for (const a of store.approvals.values()) if (a.tabId === tabId) decide(a.id, "deny");
}

const WANTS: Partial<Record<ApprovalKind, string>> = {
  claim: "wants to drive",
  deep: "wants deep mode on",
  close: "wants to close",
  download: "wants to save a file from",
  upload: "wants to send files to",
};

async function notify(a: Approval): Promise<void> {
  if (!store.settings.notifications || !chrome.notifications) return;
  try {
    // someone looking at the asking tab sees the card on the page; anyone else is told, panel open somewhere or not
    if (a.tabId >= 0) {
      const tab = await chrome.tabs.get(a.tabId);
      if (tab.active && (await chrome.windows.get(tab.windowId)).focused) return;
    }
    // answered or withdrawn while we looked: a notification made now would never be cleared
    if (!store.approvals.has(a.id)) return;
    await chrome.notifications.create(`helm-approval-${a.id}`, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icons/icon-128.png"),
      title: `Helm · ${TITLES[a.kind]}`,
      message: `${a.agent ?? "The agent"} ${a.kind in WANTS ? WANTS[a.kind] : "wants to act on"} ${a.origin || a.title}${a.reason ? ` - ${a.reason}` : ""}`,
      priority: 2,
      // Firefox refuses these two; there a click brings the tab forward, where the card is
      ...(chrome.notifications.onButtonClicked ? { buttons: [{ title: "Allow once" }, { title: "Deny" }], requireInteraction: true } : {}),
    });
  } catch {
    /* notifications may be unavailable */
  }
}

export function onNotificationButton(notificationId: string, buttonIndex: number): void {
  const id = notificationId.replace(/^helm-approval-/, "");
  if (id === notificationId) return;
  decide(id, buttonIndex === 0 ? "once" : "deny");
}
