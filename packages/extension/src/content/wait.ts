import { TICK_MAX_MS } from "../common/types.ts";
import { shadowOf, walk } from "./dom.ts";

/**
 * Wait `ms`. Browsers clamp timers in hidden tabs to about one per second, and agent tabs are
 * hidden by default, so there the service worker (whose timers are not throttled) keeps the time.
 */
export function sleep(ms: number): Promise<void> {
  if (ms > 0 && document.hidden) return workerSleep(ms);
  return new Promise((r) => setTimeout(r, ms));
}

function workerSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(backstop);
      resolve();
    };
    // the worker may be gone (extension reloaded): the page's own timer still ends the wait
    const backstop = setTimeout(finish, ms + 1500);
    const local = () => setTimeout(finish, ms);
    try {
      chrome.runtime.sendMessage({ helmTick: 1, ms: Math.min(ms, TICK_MAX_MS) }).then(finish, local);
    } catch {
      local();
    }
  });
}

/**
 * Work the page still has pending: short timers and requests in flight, as counted by the page
 * hook (background/services/tabs.ts installHooks). 0 when the hook is not installed. The answer
 * comes from the page's world, so it only ever decides how long to wait, within the caller's cap.
 */
export function pageBusy(): { timers: number; requests: number } {
  const n = { timers: 0, requests: 0 };
  const on = (e: Event) => {
    const [t, r] = String((e as CustomEvent).detail).split(" ");
    n.timers = Number(t) || 0;
    n.requests = Number(r) || 0;
  };
  document.addEventListener("__helm_busy", on);
  document.dispatchEvent(new CustomEvent("__helm_busy?"));
  document.removeEventListener("__helm_busy", on);
  return n;
}

/** DOM silence that counts as settled, once the page has no pending timers or requests. */
export const QUIET_MS = 200;

/**
 * How long pending short timers may hold a call after the DOM went quiet. A timer that matters
 * (a deferred render) fires within a throttled tick and changes the DOM; a page that always has
 * one pending (an async polling loop) must not cost every action the whole cap.
 */
const TIMER_HOLD_MS = 1000;

/**
 * Resolve once the document is loaded, the page has no pending short timers or requests, and the
 * DOM has been quiet for `quietMs`; or after `capMs` regardless. This is how actions know the
 * page "settled".
 */
export async function waitIdle(quietMs = QUIET_MS, capMs = 3000): Promise<{ quiet: boolean; ms: number }> {
  const t0 = performance.now();
  let last = t0;
  const obs = new MutationObserver(() => {
    last = performance.now();
  });
  const opts = { subtree: true, childList: true, attributes: true, characterData: true };
  obs.observe(document, opts);
  // mutations inside shadow trees do not reach the document observer
  for (const root of shadowRoots()) obs.observe(root, opts);
  try {
    for (;;) {
      const now = performance.now();
      const left = capMs - (now - t0);
      if (left <= 0) return { quiet: false, ms: Math.round(now - t0) };
      const since = now - last;
      if (since >= quietMs) {
        if (document.readyState === "complete") {
          const busy = pageBusy();
          const timers = since < quietMs + TIMER_HOLD_MS ? busy.timers : 0;
          if (timers + busy.requests === 0) return { quiet: true, ms: Math.round(now - t0) };
        }
        await sleep(Math.min(50, left));
      } else await sleep(Math.min(quietMs - since, left));
    }
  } finally {
    obs.disconnect();
  }
}

/**
 * After a load in a hidden tab, wait until the short timers the page set while loading have run.
 * Browsers run a hidden page's timers in batches about once a second, and the page hook may have
 * been installed after the page's first scripts, so those timers are not counted by pageBusy().
 * A timer of the page's own kind, due once every such early timer is due, fires in the same batch
 * as the last of them. Returns at once in a visible tab, where timers run on time.
 */
export function timersFlushed(): Promise<void> {
  if (!document.hidden) return Promise.resolve();
  const due = Math.max(0, performance.timeOrigin + EARLY_TIMER_MS - Date.now());
  return new Promise((r) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      r();
    };
    setTimeout(finish, due);
    void sleep(due + 1100).then(finish);
  });
}

/** Load-time timers up to this long are waited for after a navigation (the page hook counts the same range). */
const EARLY_TIMER_MS = 400;

/** The next animation frame, or a short wait in background tabs, where frames never come. */
export function nextFrame(fallbackMs = 50): Promise<void> {
  return new Promise((r) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      r();
    };
    requestAnimationFrame(finish);
    void sleep(fallbackMs).then(finish);
  });
}

function* shadowRoots(): Generator<ShadowRoot> {
  for (const el of walk(document)) {
    const sr = shadowOf(el);
    if (sr) yield sr;
  }
}
