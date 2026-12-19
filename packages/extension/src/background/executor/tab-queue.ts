import { asHelmError, enterLane, leaveLane } from "../core/cancellation.ts";
import { ABORT_RELEASE_GRACE_MS } from "../core/config.ts";

/**
 * Serializes calls per tab (browser state is not safe to drive from two calls at once) while
 * different tabs run in parallel.
 *
 * - A call that was cancelled while waiting never runs.
 * - The running call holds the tab's cancellation lane (see core/cancellation.ts).
 * - The lane is released when the call settles, or ABORT_RELEASE_GRACE_MS after it was cancelled
 *   if its handler ignores the signal, so one stuck handler cannot block the tab forever.
 */
export class TabQueue {
  private readonly tails = new Map<number, Promise<void>>();

  constructor(private readonly graceMs = ABORT_RELEASE_GRACE_MS) {}

  /** Number of tabs with queued or running work (tests and diagnostics). */
  get busyTabs(): number {
    return this.tails.size;
  }

  run<T>(tabId: number, signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(tabId) ?? Promise.resolve();
    let release!: () => void;
    const turnOver = new Promise<void>((r) => {
      release = r;
    });
    const tail = prev.then(() => turnOver);
    this.tails.set(tabId, tail);
    void tail.then(() => {
      if (this.tails.get(tabId) === tail) this.tails.delete(tabId);
    });

    return prev.then(async () => {
      if (signal.aborted) {
        release();
        throw asHelmError(signal.reason);
      }
      enterLane(tabId, signal);
      const done = () => {
        leaveLane(tabId, signal);
        release();
      };
      let work: Promise<T>;
      try {
        work = fn();
      } catch (e) {
        done();
        throw e;
      }
      this.releaseWhenFinished(work, signal, done);
      return work;
    });
  }

  private releaseWhenFinished(work: Promise<unknown>, signal: AbortSignal, done: () => void): void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => {
      timer = setTimeout(finish, this.graceMs);
    };
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      done();
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    work.then(finish, finish);
  }
}
