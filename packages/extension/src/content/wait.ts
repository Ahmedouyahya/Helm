import { CODE_GRACE_MS, LOAD_GRACE_MS, TICK_MAX_MS } from "../common/types.ts";
import { shadowRootsIn } from "./dom.ts";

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
 * hook (background/services/page-hooks.ts). 0 when the hook is not installed. `complete` says the hook
 * was there before the page's first script, so nothing is missing from the counts; `sure` says it saw
 * nothing start that it cannot count (2: and was there early, 1: but came after the page was parsed).
 * `sockets` counts those still in their first exchange, by which chats and dashboards get their content.
 * `own` counts only what started since the action did. The answer comes from the page's world, so it only
 * ever decides how long to wait, within the caller's cap.
 */
export function pageBusy(own = false): { timers: number; requests: number; complete: boolean; sure: number; sockets: number } {
  const n = { timers: 0, requests: 0, complete: false, sure: 0, sockets: 0 };
  const on = (e: Event) => {
    const [t, r, complete, sure, sockets] = String((e as CustomEvent).detail).split(" ");
    n.timers = Number(t) || 0;
    n.requests = Number(r) || 0;
    n.complete = complete === "1";
    n.sure = Number(sure) || 0;
    n.sockets = Number(sockets) || 0;
  };
  document.addEventListener("__helm_busy", on);
  document.dispatchEvent(new CustomEvent("__helm_busy?", { detail: own ? "own" : "all" }));
  document.removeEventListener("__helm_busy", on);
  return n;
}

/**
 * Keep a hidden page's frames and short timers running for a few seconds (page-hooks.ts says why): the
 * worker's timers are not throttled, so the page hook asks for a tick when something of the page is due.
 */
export function keepPageLive(why: "action" | "watch" = "action"): void {
  if (document.hidden) document.dispatchEvent(new CustomEvent("__helm_live", { detail: why }));
}

export function listenForTicks(): void {
  let ticking = false;
  document.addEventListener("__helm_tick?", (e) => {
    // the event comes from the page's world: one wait at a time, however often it asks
    if (ticking) return;
    ticking = true;
    const ms = Math.min(5000, Math.max(1, Number((e as CustomEvent).detail) || 1));
    void sleep(ms).then(() => {
      ticking = false;
      document.dispatchEvent(new CustomEvent("__helm_tick"));
    });
  });
}

/** DOM silence that counts as settled, once the page has no pending timers or requests. */
export const QUIET_MS = 200;
/** The same, on a page whose pending work is all counted: nothing is left that could still change it. */
const SURE_QUIET_MS = 60;
/** The same after a load, or when the hook came late: more may be on its way that the hook does not see. */
const LATE_QUIET_MS = 120;
/** Longer than a caller's cap by at most this, for a page that gets its content over a socket. */
const SOCKET_EXTRA_MS = 3000;
/** A page whose DOM never rests (a clock, a ticker, an animation) is not waited for longer than this. */
const RESTLESS_MS = 1200;
/** How long a page that took over a link may take to begin going there: a busy one has scripts to run first. */
const LEAVING_MS = 600;
/** How long an action waits for work the page had started before it. */
const OTHERS_HOLD_MS = 500;
/** How often pending work is looked at again. */
const POLL_MS = 30;

/**
 * How long pending short timers may hold a call after the DOM went quiet. A timer that matters
 * (a deferred render) fires within a throttled tick and changes the DOM; a page that always has
 * one pending (an async polling loop) must not cost every action the whole cap.
 */
const TIMER_HOLD_MS = 1000;

/**
 * Resolve once the document is loaded, the page has no pending short timers or requests, and the
 * DOM has been quiet for `quietMs` (less on a page known to have nothing pending); or after `capMs`
 * regardless. This is how actions know the page "settled". `own` (an action's wait) soon looks only at
 * work that started since the action did; a wait after a load looks at all of it. `leaving` says the page
 * took over a link to another address: it is given a moment to begin.
 */
export async function waitIdle(quietMs = QUIET_MS, capMs = 3000, own = true, leaving = false): Promise<{ quiet: boolean; ms: number }> {
  const t0 = performance.now();
  const from = location.href;
  /** nothing to see yet of the view a link promised */
  const promised = () => leaving && !sawWork && location.href === from && performance.now() - t0 < LEAVING_MS;
  /** the last change of the DOM */
  let last = t0;
  /** when the pending work was first seen done: what it brings may take a moment to reach the DOM */
  let doneAt = t0;
  let wasBusy = false;
  let sawWork = false;
  let cap = capMs;
  const short = Math.min(quietMs, SURE_QUIET_MS);
  const obs = new MutationObserver(() => {
    last = performance.now();
  });
  const opts = { subtree: true, childList: true, attributes: true, characterData: true };
  obs.observe(document, opts);
  // mutations inside shadow trees do not reach the document observer
  for (const root of shadowRootsIn(document)) obs.observe(root, opts);
  try {
    for (;;) {
      const now = performance.now();
      const left = cap - (now - t0);
      if (left <= 0) return { quiet: false, ms: Math.round(now - t0) };
      const since = now - last;
      if (since < short && now - t0 < RESTLESS_MS) {
        await sleep(Math.min(short - since, left));
        continue;
      }
      if (loadedEnough()) {
        // what the page was fetching before the action may still be its content, but holds it only briefly
        const busy = pageBusy(own && now - t0 >= OTHERS_HOLD_MS);
        const timers = since < quietMs + TIMER_HOLD_MS ? busy.timers : 0;
        const pending = timers + busy.requests + busy.sockets > 0;
        if (busy.sockets) cap = Math.max(cap, Math.min(capMs + SOCKET_EXTRA_MS, now - t0 + 1000));
        if (wasBusy && !pending) doneAt = now;
        wasBusy = pending;
        sawWork ||= pending;
        if (pending || promised()) {
          /* look again in a moment */
        } else if (since >= quietMs && now - doneAt >= short) return { quiet: true, ms: Math.round(now - t0) };
        else if (since < short) return { quiet: false, ms: Math.round(now - t0) };
        else {
          // a caller that asks for a longer silence than usual gets it
          const enough =
            quietMs > QUIET_MS ? quietMs : busy.sure === 2 && own ? short : busy.sure === 1 ? Math.min(quietMs, LATE_QUIET_MS) : quietMs;
          if (since >= enough && now - doneAt >= enough && !animating()) return { quiet: true, ms: Math.round(now - t0) };
        }
      }
      await sleep(Math.min(POLL_MS, left));
    }
  } finally {
    obs.disconnect();
  }
}

/** Is something fading or sliding that will be over soon? Pages often remove or show things when it ends. */
function animating(): boolean {
  // a hidden page has no frames: its animations stand still
  if (document.hidden || typeof document.getAnimations !== "function") return false;
  return document.getAnimations().some((a) => {
    const end = Number(a.effect?.getComputedTiming().endTime);
    return a.playState === "running" && Number.isFinite(end) && end - Number(a.currentTime ?? 0) <= QUIET_MS;
  });
}

/**
 * The document is loaded, or as good as: a page whose parsed document is this old and that still waits
 * for some file (a stalled image, a tracker) can be used, and must not cost every action its whole cap.
 */
function loadedEnough(): boolean {
  if (document.readyState === "complete") return true;
  const age = parsedAge();
  return age !== null && (age >= LOAD_GRACE_MS || (age >= CODE_GRACE_MS && codeLoaded()));
}

/** Milliseconds since the document was parsed and its deferred scripts ran; null before that. */
function parsedAge(): number | null {
  if (document.readyState === "loading") return null;
  const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  return nav?.domContentLoadedEventEnd ? performance.now() - nav.domContentLoadedEventEnd : null;
}

/**
 * Has every script and stylesheet the document names arrived? What a page still loads after that is
 * pictures, fonts and frames, which change neither what can be read nor what can be clicked.
 */
export function codeLoaded(): boolean {
  if (document.readyState === "complete") return true;
  if (parsedAge() === null) return false;
  const arrived = new Set<string>();
  for (const e of performance.getEntriesByType("resource") as PerformanceResourceTiming[]) if (e.responseEnd > 0) arrived.add(e.name);
  for (const s of Array.from(document.scripts)) {
    if (!s.src || s.noModule || (s.type && !/javascript|ecmascript|^module$/i.test(s.type))) continue;
    if (!arrived.has(s.src)) return false;
  }
  for (const l of Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"][href]'))) {
    if (l.sheet || l.disabled || (l.media && !matchMedia(l.media).matches)) continue;
    if (!arrived.has(l.href)) return false;
  }
  return true;
}

/**
 * After a load in a hidden tab, wait until the short timers the page set while loading have run.
 * Browsers run a hidden page's timers in batches about once a second, and the page hook may have
 * been installed after the page's first scripts, so those timers are not counted by pageBusy().
 * A timer of the page's own kind, due once every such early timer is due, fires in the same batch
 * as the last of them. Returns at once in a visible tab, where timers run on time, for a document old
 * enough that they have all run (back/forward), when the hook was there before any page script, and for a
 * page that already shows its content.
 */
export function timersFlushed(): Promise<void> {
  const age = Date.now() - performance.timeOrigin;
  if (!document.hidden || age > EARLY_TIMER_MS + TICK_MS || pageBusy().complete || !unfinished()) return Promise.resolve();
  const due = Math.max(0, EARLY_TIMER_MS - age);
  return new Promise((r) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      r();
    };
    setTimeout(finish, due);
    void sleep(due + TICK_MS).then(finish);
  });
}

/** Does the page still look like an empty shell that a script is about to fill? */
function unfinished(): boolean {
  if (!document.scripts.length) return false;
  if (document.querySelector('[aria-busy="true"],[role="progressbar"]')) return true;
  const text = (document.body?.innerText ?? "").trim();
  return text.length < SHELL_TEXT_MAX || /^loading\b/im.test(text);
}
/** A page with less text than this may be waiting for its script. */
const SHELL_TEXT_MAX = 200;

/** Load-time timers up to this long are waited for after a navigation (the page hook counts the same range). */
const EARLY_TIMER_MS = 400;
/** A little over the second hidden pages wait between two batches of timers. */
const TICK_MS = 1100;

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
