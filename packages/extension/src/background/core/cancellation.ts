import { HelmError } from "@helm/shared";

/**
 * The cancellation signal of the call that currently holds each tab's queue lane.
 *
 * Calls on one tab run one at a time, so "the call working on tab N" is well defined. Services that
 * wait on a tab (page messages, load waits, trusted input) consult this to stop as soon as the user
 * presses Stop, without every helper having to take a signal parameter. Work outside a call (panel
 * requests, CDP event handlers) has no lane and is never cancelled by it.
 */
const lanes = new Map<number, AbortSignal>();

export function enterLane(tabId: number, signal: AbortSignal): void {
  lanes.set(tabId, signal);
}

export function leaveLane(tabId: number, signal: AbortSignal): void {
  if (lanes.get(tabId) === signal) lanes.delete(tabId);
}

export function laneSignal(tabId: number): AbortSignal | undefined {
  return lanes.get(tabId);
}

/** Throw the abort reason if the call holding this tab's lane was cancelled. */
export function throwIfCancelled(tabId: number): void {
  const s = lanes.get(tabId);
  if (s?.aborted) throw asHelmError(s.reason);
}

export function asHelmError(reason: unknown): HelmError {
  return reason instanceof HelmError ? reason : new HelmError("PAUSED", "The call was cancelled.");
}

/** Reject as soon as `signal` aborts; otherwise settle like `p`. Listeners are removed either way. */
export function raceSignal<T>(p: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) {
    p.catch(() => {}); // its outcome no longer matters, but it must not surface as unhandled
    return Promise.reject(asHelmError(signal.reason));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(asHelmError(signal.reason));
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

/** Wait `ms`, or reject early when `signal` aborts. The timer and listener never outlive the wait. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(asHelmError(signal.reason));
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(asHelmError(signal?.reason));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
