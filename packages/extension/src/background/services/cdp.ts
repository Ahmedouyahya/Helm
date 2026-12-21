import { HelmError } from "@helm/shared";
import { deepSupported, NO_DEEP, NO_DEEP_HINT } from "../core/firefox.ts";

/**
 * chrome.debugger, one session per tab.
 *
 * A session owns its event listeners and the CDP domains enabled on it, so whatever ends it
 * (our detach, the user closing the banner, the tab closing, a lost target) drops all of that in
 * one place, and modules holding per-tab deep-mode state learn about it through onDetached().
 */
type Listener = (method: string, params: Record<string, unknown>) => void;
export type DetachReason = "helm" | "lost" | chrome.debugger.DetachReason | string;

class DebuggerSession {
  readonly listeners = new Set<Listener>();
  readonly domains = new Set<string>();
}

const sessions = new Map<number, DebuggerSession>();
const attaching = new Map<number, Promise<void>>();
const detachHooks = new Set<(tabId: number, reason: DetachReason) => void>();

export function isAttached(tabId: number): boolean {
  return sessions.has(tabId);
}

/** Attach to a tab. Concurrent callers share one attempt instead of racing into "already attached". */
export function attach(tabId: number): Promise<void> {
  if (sessions.has(tabId)) return Promise.resolve();
  let p = attaching.get(tabId);
  if (!p) {
    p = doAttach(tabId).finally(() => attaching.delete(tabId));
    attaching.set(tabId, p);
  }
  return p;
}

async function doAttach(tabId: number): Promise<void> {
  if (!deepSupported()) throw new HelmError("UNSUPPORTED", NO_DEEP, NO_DEEP_HINT);
  try {
    await chrome.debugger.attach({ tabId }, "1.3");
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    if (/Another debugger is already attached/i.test(msg)) {
      throw new HelmError(
        "UNSUPPORTED",
        "Another debugger (DevTools or another extension) is attached to this tab.",
        "Close DevTools for this tab and retry.",
      );
    }
    throw new HelmError("UNSUPPORTED", `Could not attach the debugger: ${msg}`);
  }
  sessions.set(tabId, new DebuggerSession());
}

export async function detach(tabId: number): Promise<void> {
  // chrome.debugger.onDetach does not fire for our own detach, so end the session here
  end(tabId, "helm");
  try {
    await chrome.debugger.detach({ tabId });
  } catch {
    /* already gone */
  }
}

/** Run `fn` whenever a tab's debugger session ends, for any reason. */
export function onDetached(fn: (tabId: number, reason: DetachReason) => void): () => void {
  detachHooks.add(fn);
  return () => detachHooks.delete(fn);
}

function end(tabId: number, reason: DetachReason): void {
  if (!sessions.delete(tabId)) return;
  for (const fn of detachHooks) {
    try {
      fn(tabId, reason);
    } catch (e) {
      console.warn("[helm] detach hook failed", e);
    }
  }
}

export async function cdp<T = Record<string, unknown>>(tabId: number, method: string, params?: object): Promise<T> {
  if (!sessions.has(tabId)) throw new HelmError("DEEP_MODE_REQUIRED", `Deep mode is off for tab ${tabId}.`);
  try {
    return (await chrome.debugger.sendCommand({ tabId }, method, params)) as T;
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    if (/not attached|Detached/i.test(msg)) {
      end(tabId, "lost");
      throw new HelmError("DEEP_MODE_REQUIRED", "The debugger was detached from this tab.");
    }
    throw new HelmError("INTERNAL", `${method} failed: ${msg}`);
  }
}

/** Enable a CDP domain once per session. */
export async function enableDomain(tabId: number, domain: string, params?: object): Promise<void> {
  const s = sessions.get(tabId);
  if (s?.domains.has(domain)) return;
  await cdp(tabId, `${domain}.enable`, params);
  sessions.get(tabId)?.domains.add(domain);
}

export async function disableDomain(tabId: number, domain: string): Promise<void> {
  const s = sessions.get(tabId);
  if (!s?.domains.delete(domain)) return;
  await cdp(tabId, `${domain}.disable`).catch(() => {});
}

/** Listen to CDP events of a tab's current session; the listener ends with the session. */
export function onEvent(tabId: number, fn: Listener): () => void {
  const s = sessions.get(tabId);
  if (!s) throw new HelmError("DEEP_MODE_REQUIRED", `Deep mode is off for tab ${tabId}.`);
  s.listeners.add(fn);
  return () => s.listeners.delete(fn);
}

/** Register the chrome.debugger listeners (worker top level). */
export function initCdpEvents(): void {
  if (!chrome.debugger) return;
  chrome.debugger.onEvent.addListener((source, method, params) => {
    if (source.tabId === undefined) return;
    for (const fn of sessions.get(source.tabId)?.listeners ?? []) {
      try {
        fn(method, (params ?? {}) as Record<string, unknown>);
      } catch (e) {
        console.warn("[helm] cdp listener", e);
      }
    }
  });
  chrome.debugger.onDetach.addListener((source, reason) => {
    if (source.tabId !== undefined) end(source.tabId, reason);
  });
}

/**
 * After a worker restart our debugger sessions survive but our bookkeeping does not.
 * Re-adopt each listed tab whose session still answers us; returns the tabs that were re-adopted.
 */
export async function adoptSessions(tabIds: Iterable<number>): Promise<number[]> {
  if (!chrome.debugger) return [];
  const adopted: number[] = [];
  for (const tabId of tabIds) {
    if (sessions.has(tabId)) continue;
    try {
      // only a session we own answers; DevTools on the tab does not count
      await chrome.debugger.sendCommand({ tabId }, "Runtime.evaluate", { expression: "1", returnByValue: true });
      sessions.set(tabId, new DebuggerSession());
      adopted.push(tabId);
    } catch {
      /* not ours any more */
    }
  }
  return adopted;
}
