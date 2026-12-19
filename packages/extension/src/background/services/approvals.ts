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
};

/**
 * Ask the user (panel card + on-page card + optional notification).
 * Resolves with the decision; "deny" on timeout or tab close.
 */
export async function requestApproval(
  kind: ApprovalKind,
  tabId: number,
  opts: { reason?: string; agent?: string; signal?: AbortSignal; timeoutMs?: number; url?: string } = {},
): Promise<ApprovalDecision> {
  // a guard question can be about a call with no tab yet (opening one): it is asked in the panel only
  const tab =
    tabId < 0 && kind === "guard"
      ? { title: opts.url ?? "New tab", url: opts.url ?? "", favIconUrl: undefined }
      : await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) throw new HelmError("NO_TAB", `Tab ${tabId} does not exist.`);
  // one pending card per tab+kind: reuse it. Never for guard questions: each one is about a different action
  for (const a of store.approvals.values()) {
    if (kind !== "guard" && a.tabId === tabId && a.kind === kind) return wait(a, opts.signal);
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
  store.approvals.delete(id);
  const set = waiters.get(id);
  waiters.delete(id);
  store.changed();
  void chrome.notifications?.clear(`helm-approval-${id}`).catch(() => {});
  for (const w of set ?? []) w.resolve(decision);
  return true;
}

export function dropApprovalsForTab(tabId: number): void {
  for (const a of store.approvals.values()) if (a.tabId === tabId) decide(a.id, "deny");
}

async function notify(a: Approval): Promise<void> {
  if (!store.settings.notifications || !chrome.notifications) return;
  // the panel already shows the card when it is open
  if (store.panels.size > 0) return;
  try {
    await chrome.notifications.create(`helm-approval-${a.id}`, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icons/icon-128.png"),
      title: `Helm · ${TITLES[a.kind]}`,
      message: `${a.agent ?? "The agent"} wants ${a.kind === "claim" ? "to drive" : a.kind === "deep" ? "deep mode on" : "to act on"} ${a.origin || a.title}${a.reason ? ` - ${a.reason}` : ""}`,
      buttons: [{ title: "Allow once" }, { title: "Deny" }],
      requireInteraction: true,
      priority: 2,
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
