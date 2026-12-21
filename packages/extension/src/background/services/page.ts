import {
  changesOrSnapshot,
  formatSnapshot,
  HelmError,
  type PageSnapshot,
  parseRef,
  type SnapshotMode,
  shortUrl,
  type TabLine,
} from "@helm/shared";
import { inFirefox } from "../../common/browser.ts";
import { isScriptable } from "../../common/scriptable.ts";
import { CODE_GRACE_MS, type ContentResponse, LOAD_GRACE_MS } from "../../common/types.ts";
import type { ContentOp, OpArgs, OpResult } from "../../content/ops.ts";
import { laneSignal, raceSignal, sleep } from "../core/cancellation.ts";
import { LOAD_TIMEOUT_MS, PAGE_SEND_TIMEOUT_MS } from "../core/config.ts";
import { forgetLoad, loadFailure, usableIn } from "../core/load-state.ts";
import { store } from "../core/store.ts";
import { whereItWent } from "./agent-tabs.ts";
import { codeArrived } from "./network.ts";
import { filePreview, maybeViewer, viewerFile } from "./viewer-file.ts";

/** Per-tab count of committed top-level navigations; lets actions notice they navigated. */
export const navCount = new Map<number, number>();
const loadWaiters = new Map<number, Set<() => void>>();
/** calls waiting for a page to load; told when its document is parsed, which starts the grace period */
const parseWaiters = new Map<number, Set<() => void>>();
/** calls waiting for an answer from a page of the tab; told when that page is replaced */
const replaceWaiters = new Map<number, Set<() => void>>();

/** Forget a closed tab's navigation counter and wake anyone waiting for it to load. */
export function forgetTabPages(tabId: number): void {
  navCount.delete(tabId);
  forgetLoad(tabId);
  const w = loadWaiters.get(tabId);
  loadWaiters.delete(tabId);
  for (const fn of w ?? []) fn();
  for (const fn of replaceWaiters.get(tabId) ?? []) fn();
}

export function bumpNav(tabId: number): void {
  navCount.set(tabId, (navCount.get(tabId) ?? 0) + 1);
  store.lastSnapshot.delete(tabId);
  for (const fn of replaceWaiters.get(tabId) ?? []) fn();
}

export function notifyLoaded(tabId: number): void {
  const w = loadWaiters.get(tabId);
  if (!w) return;
  loadWaiters.delete(tabId);
  for (const fn of w) fn();
}

export function notifyParsed(tabId: number): void {
  for (const fn of parseWaiters.get(tabId) ?? []) fn();
}

/** Resolve once the tab's document was parsed, or after `capMs`. */
export async function waitForParse(tabId: number, capMs: number): Promise<void> {
  if (usableIn(tabId) !== null) return;
  const set = parseWaiters.get(tabId) ?? new Set<() => void>();
  parseWaiters.set(tabId, set);
  await new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      set.delete(done);
      if (!set.size && parseWaiters.get(tabId) === set) parseWaiters.delete(tabId);
      resolve();
    };
    const timer = setTimeout(done, capMs);
    set.add(done);
  });
}

export async function getTab(tabId: number): Promise<chrome.tabs.Tab> {
  try {
    return await chrome.tabs.get(tabId);
  } catch {
    throw new HelmError("NO_TAB", whereItWent(tabId));
  }
}

/** A navigation starts a moment after it is asked for; past this, whatever the tab shows is taken as the page. */
const START_CAP_MS = 2000;

/** Wait until a navigation asked for at navigation count `before` has replaced the page or failed (or the cap passes). */
export async function waitForCommit(tabId: number, before: number, signal?: AbortSignal): Promise<void> {
  const deadline = Date.now() + START_CAP_MS;
  while ((navCount.get(tabId) ?? 0) === before && !loadFailure(tabId) && Date.now() < deadline) await sleep(25, signal);
}

/**
 * Wait until a tab just opened on an address has begun loading it. Chromium says "loading" from the start;
 * Firefox first reports a finished about:blank, which must not pass for the page.
 */
export async function waitForStart(tabId: number, signal?: AbortSignal): Promise<void> {
  const deadline = Date.now() + START_CAP_MS;
  for (;;) {
    const t = await getTab(tabId);
    if (t.status === "loading" || (t.url && t.url !== "about:blank") || Date.now() > deadline) return;
    await sleep(25, signal);
  }
}

/**
 * Resolve once the tab's page can be used: it finished loading or only waits for pictures, fonts or
 * frames (true), or its document has been there for LOAD_GRACE_MS (false), or the cap passed (false).
 */
export async function waitForLoad(tabId: number, timeoutMs = LOAD_TIMEOUT_MS): Promise<boolean> {
  const t = await getTab(tabId);
  if (t.status === "complete") return true;
  if (usableIn(tabId) === 0) return false;
  const signal = laneSignal(tabId);
  return raceSignal(waitLoaded(tabId, timeoutMs, signal), signal);
}

function waitLoaded(tabId: number, timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    let set = loadWaiters.get(tabId);
    if (!set) loadWaiters.set(tabId, (set = new Set()));
    const onAbort = () => done(false);
    const done = (ok: boolean) => {
      clearTimeout(timer);
      clearInterval(poll);
      clearTimeout(grace);
      clearTimeout(code);
      ended = true;
      set?.delete(fire);
      parsed.delete(onParse);
      if (!parsed.size && parseWaiters.get(tabId) === parsed) parseWaiters.delete(tabId);
      signal?.removeEventListener("abort", onAbort);
      resolve(ok);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const fire = () => done(true);
    set.add(fire);
    let grace: ReturnType<typeof setTimeout> | undefined;
    let code: ReturnType<typeof setTimeout> | undefined;
    let ended = false;
    /** Ask the page whether its scripts and styles are all there, from CODE_GRACE_MS after it was parsed. */
    const askCode = (wait: number) => {
      clearTimeout(code);
      code = setTimeout(async () => {
        const left = usableIn(tabId);
        if (ended || left === null) return;
        const early = left - (LOAD_GRACE_MS - CODE_GRACE_MS);
        if (early > 0) return askCode(early);
        const there = await codeThere(tabId);
        if (ended) return;
        // a navigation that started while the page answered has its own document to wait for
        if (there && usableIn(tabId) !== null) done(true);
        else askCode(CODE_POLL_MS);
      }, wait);
    };
    const parsed = parseWaiters.get(tabId) ?? new Set<() => void>();
    parseWaiters.set(tabId, parsed);
    const onParse = () => {
      clearTimeout(grace);
      // looked at again when the time is up: a timer may fire a moment early, and a navigation that
      // started meanwhile has its own document to wait for
      const left = usableIn(tabId);
      if (left === 0) done(false);
      else if (left !== null) {
        grace = setTimeout(onParse, left);
        askCode(Math.max(0, left - (LOAD_GRACE_MS - CODE_GRACE_MS)));
      }
    };
    parsed.add(onParse);
    const timer = setTimeout(() => done(false), timeoutMs);
    onParse();
    // belt and braces: tabs.onUpdated can be missed while the worker spins up
    const poll = setInterval(async () => {
      try {
        if ((await chrome.tabs.get(tabId)).status === "complete") done(true);
      } catch {
        done(false);
      }
    }, 250);
  });
}

/** How often a page that still loads is asked for its scripts and styles. */
const CODE_POLL_MS = 100;

/** Does the page have all its scripts and styles? No answer (a busy or a leaving page) is a no. */
async function codeThere(tabId: number): Promise<boolean> {
  if (!codeArrived(tabId)) return false;
  try {
    return await rawSend(tabId, 0, "codeLoaded", undefined, 1000);
  } catch (e) {
    if (isNotInjected(String((e as Error)?.message ?? e))) await inject(tabId, [0]).catch(() => {});
    return false;
  }
}

function isNotInjected(msg: string): boolean {
  return /Receiving end does not exist|Could not establish connection/i.test(msg);
}
function isNavLoss(msg: string): boolean {
  return (
    /message port closed|message channel closed|back\/forward cache|frame was removed|No frame with id|Frame with ID .* was removed/i.test(
      msg,
    ) ||
    // Firefox's wording for the same losses
    /Actor '.*' destroyed|went out of scope|manager disconnected|Invalid frame IDs/i.test(msg)
  );
}

export class NavLost extends Error {}

/** An answer already on its way when the page is replaced still counts. */
const LAST_ANSWER_MS = 100;

/**
 * Wait for a page's answer, or throw NavLost once that page is replaced. Chromium fails the call by
 * itself then; Firefox leaves it open for good when the old page goes into the back/forward cache.
 */
export async function untilReplaced<T>(tabId: number, answer: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waiters = replaceWaiters.get(tabId) ?? new Set<() => void>();
  replaceWaiters.set(tabId, waiters);
  let onReplaced = () => {};
  const replaced = new Promise<never>((_, reject) => {
    onReplaced = () => {
      timer ??= setTimeout(() => reject(new NavLost("the page was replaced before it answered")), LAST_ANSWER_MS);
    };
    waiters.add(onReplaced);
  });
  try {
    return await Promise.race([answer, replaced]);
  } finally {
    clearTimeout(timer);
    waiters.delete(onReplaced);
    if (!waiters.size && replaceWaiters.get(tabId) === waiters) replaceWaiters.delete(tabId);
  }
}

/** The error for a tab that shows the browser's own error page: nothing there can be read or clicked. */
export function notLoaded(tab: chrome.tabs.Tab, why: string): HelmError {
  return new HelmError(
    "NAVIGATION_FAILED",
    `${shortUrl(tab.url || tab.pendingUrl || "The page", 100)} did not load: ${why}.`,
    `Check the address. Tab ${tab.id} is still open: use browser_navigate with tabId:${tab.id} to try again or go elsewhere.`,
  );
}

export async function inject(tabId: number, frameIds?: number[]): Promise<void> {
  const tab = await getTab(tabId);
  if (!isScriptable(tab.url) && !frameIds) {
    throw new HelmError(
      "UNSUPPORTED",
      `Helm cannot script ${tab.url || "this page"}.`,
      tab.url === "about:blank"
        ? "The tab is blank. Use browser_navigate to load a website first."
        : "Browser-internal pages and the extension store are off limits. Navigate to a website first.",
    );
  }
  try {
    await chrome.scripting.executeScript({
      target: frameIds ? { tabId, frameIds } : { tabId, allFrames: true },
      files: ["content.js"],
      injectImmediately: true,
    });
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    // Firefox says why a page failed only once its error page is parsed, a moment after "complete"
    if (/Missing host permission/i.test(msg)) await waitForParse(tabId, 500);
    const failure = loadFailure(tabId) ?? (/showing error page/i.test(msg) ? "the browser shows its error page" : undefined);
    if (failure) throw notLoaded(tab, failure);
    if (/Cannot access|cannot be scripted|Missing host permission/i.test(msg))
      throw new HelmError("UNSUPPORTED", `Helm cannot access this page: ${msg}`, "Navigate to a regular website first.");
    // some frames (sandboxed/about:blank) refuse injection; the top frame matters
    if (!frameIds) throw e;
  }
}

async function rawSend<K extends ContentOp>(
  tabId: number,
  frameId: number,
  op: K,
  args: OpArgs<K>,
  timeoutMs: number,
): Promise<OpResult<K>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new HelmError(
            "TIMEOUT",
            `The page did not respond to ${op} within ${Math.round(timeoutMs / 1000)} s (a dialog or heavy script may be blocking it).`,
          ),
        ),
      timeoutMs,
    );
  });
  try {
    const res = (await Promise.race([untilReplaced(tabId, chrome.tabs.sendMessage(tabId, { helm: 1, op, args }, { frameId })), timeout])) as
      | ContentResponse
      | undefined;
    if (!res) throw new Error("message port closed before a response was received");
    if (!res.ok) throw new HelmError(res.error.code, res.error.message, res.error.hint);
    return res.data as OpResult<K>;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Send an op to a frame's content script, injecting it on demand.
 * Throws NavLost if the document went away mid-call.
 */
export async function send<K extends ContentOp>(
  tabId: number,
  frameId: number,
  op: K,
  args: OpArgs<K>,
  timeoutMs = PAGE_SEND_TIMEOUT_MS,
): Promise<OpResult<K>> {
  // Firefox has one message for "no content script" and for "the page left while it worked on this", and
  // an op must not run twice; so there it is asked first whether anyone is listening
  const asked = inFirefox();
  let listening = false;
  try {
    if (asked) await rawSend(tabId, frameId, "ping", {}, timeoutMs);
    listening = asked;
    return await rawSend(tabId, frameId, op, args, timeoutMs);
  } catch (e) {
    if (e instanceof HelmError || e instanceof NavLost) throw e;
    const msg = String((e as Error)?.message ?? e);
    if (listening && isNotInjected(msg)) throw new NavLost(msg);
    if (isNotInjected(msg)) {
      // fresh document or never injected
      const tab = await getTab(tabId);
      if (tab.status === "loading" && frameId === 0) await waitForLoad(tabId, 10_000);
      await inject(tabId, frameId === 0 ? undefined : [frameId]);
      try {
        return await rawSend(tabId, frameId, op, args, timeoutMs);
      } catch (e2) {
        if (e2 instanceof HelmError || e2 instanceof NavLost) throw e2;
        const m2 = String((e2 as Error)?.message ?? e2);
        if (isNavLoss(m2) || (asked && isNotInjected(m2))) throw new NavLost(m2);
        throw new HelmError("INTERNAL", m2);
      }
    }
    if (isNavLoss(msg)) throw new NavLost(msg);
    throw new HelmError("INTERNAL", msg);
  }
}

/** Send to a frame, retrying once after a navigation (used for read-only ops). */
export async function sendStable<K extends ContentOp>(
  tabId: number,
  frameId: number,
  op: K,
  args: OpArgs<K>,
  timeoutMs?: number,
): Promise<OpResult<K>> {
  try {
    return await send(tabId, frameId, op, args, timeoutMs);
  } catch (e) {
    if (!(e instanceof NavLost)) throw e;
    await waitForLoad(tabId, 10_000);
    return send(tabId, frameId, op, args, timeoutMs);
  }
}

export function splitRef(ref: string | undefined): { ref?: string; frameId: number } {
  if (!ref) return { frameId: 0 };
  const p = parseRef(ref);
  if (!p) throw new HelmError("INVALID_ARGS", `"${ref}" is not a ref. Refs look like e12 (or e3@7 inside frame 7).`);
  return p;
}

/** Tabs the agent may use, for the snapshot header. */
export async function helmTabLines(): Promise<TabLine[]> {
  const tabs = await chrome.tabs.query({});
  return tabs
    .filter((t) => t.id !== undefined && store.isGranted(t.id, t.url))
    .map((t) => ({ id: t.id as number, title: t.title ?? "", active: Boolean(t.active), owned: store.peek(t.id as number)?.owned }));
}

export interface SnapOptions {
  mode?: SnapshotMode;
  ref?: string;
  frames?: boolean;
  /** the agent session this snapshot is returned to; it becomes that session's baseline for later diffs */
  seenBy?: string;
}

/** The agent session a call's result goes to, as a baseline key. */
export const viewer = (ctx: { session?: { id: string } }): string => ctx.session?.id ?? "local";

/** Frames of a page read into its snapshot at most. */
const FRAMES_MAX = 10;

/** The frames of a page worth looking into. */
export async function childFrames(tabId: number): Promise<{ frameId: number; url: string }[]> {
  const frames = (await chrome.webNavigation.getAllFrames({ tabId }).catch(() => null)) ?? [];
  // frames written in place (srcdoc, sandboxed, filled by a script) hold controls like any other; blank
  // ones are mostly leftovers, so they come last under the cap
  const rank = (f: { url: string }) => (/^about:blank/i.test(f.url) ? 1 : 0);
  return frames
    .filter((f) => f.frameId !== 0 && /^(https?|file|blob|data):|^about:(srcdoc|blank)/i.test(f.url) && !f.errorOccurred)
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, FRAMES_MAX);
}

export async function buildSnapshot(tabId: number, opts: SnapOptions = {}): Promise<PageSnapshot> {
  const { ref, frameId } = splitRef(opts.ref);
  const snap = await sendStable(tabId, frameId, "snapshot", { mode: opts.mode ?? "interactive", ref });
  if (frameId !== 0) {
    for (const n of snap.nodes) if (n.ref) n.ref = `${n.ref}@${frameId}`;
    return snap;
  }
  if (opts.frames !== false && !ref && (snap.iframeCount ?? 0) > 0) {
    const children = await childFrames(tabId);
    const results = await Promise.all(
      children.map(async (f) => {
        try {
          const s = await send(tabId, f.frameId, "snapshot", { mode: opts.mode ?? "interactive" }, 2500);
          return {
            frameId: f.frameId,
            url: f.url,
            nodes: s.nodes.map((n) => (n.ref ? { ...n, ref: `${n.ref}@${f.frameId}` } : n)),
            truncated: s.truncated,
          };
        } catch {
          return null;
        }
      }),
    );
    snap.frames = results.filter((x): x is NonNullable<typeof x> => Boolean(x?.nodes.length));
  }
  return snap;
}

export async function snapshotText(tabId: number, opts: SnapOptions = {}): Promise<string> {
  const tab = await getTab(tabId);
  if (!isScriptable(tab.url)) {
    const tabs = await helmTabLines();
    return `URL: ${tab.url || "about:blank"}\nTitle: ${tab.title || "(untitled)"}\n${tabs.length ? `Tabs: ${tabs.map((t) => `[${t.id}] ${t.title}`).join(" · ")}\n` : ""}\n(${tab.url === "about:blank" || !tab.url ? "Blank tab. Use browser_navigate to load a page." : "Browser-internal page: Helm cannot read or act on it."})`;
  }
  let snap: PageSnapshot;
  try {
    snap = await buildSnapshot(tabId, opts);
  } catch (e) {
    const file = maybeViewer(e) && !opts.ref ? await viewerFile(tabId) : null;
    if (!file) throw e;
    return `URL: ${tab.url}\nTitle: ${tab.title || "(untitled)"}\n\n${filePreview(file)}`;
  }
  const text = formatSnapshot(snap, { tabs: await helmTabLines() });
  // only whole, interactive-mode snapshots are comparable with the next one, and only what an
  // agent was actually given can be the baseline for telling it what changed
  if (opts.seenBy !== undefined && !opts.ref && (opts.mode ?? "interactive") === "interactive")
    store.lastSnapshot.set(tabId, { session: opts.seenBy, text });
  return text;
}

/**
 * The page after an action, as cheaply as the agent can use it: just the changes since the snapshot
 * it already has when the document is the same, the whole snapshot otherwise (or when `full`).
 */
export async function pageAfter(tabId: number, seenBy: string, full = false): Promise<string> {
  const last = full ? undefined : store.lastSnapshot.get(tabId);
  // another session's baseline (or none) means this agent has not seen the page: give it whole
  const before = last?.session === seenBy ? last.text : undefined;
  return changesOrSnapshot(before, await snapshotText(tabId, { seenBy }));
}

/** After an action that already succeeded (open, navigate), a page Helm cannot script is not an error. */
export async function snapshotAfter(tabId: number, seenBy: string): Promise<string> {
  try {
    return await snapshotText(tabId, { seenBy });
  } catch (e) {
    if (e instanceof HelmError && e.code === "UNSUPPORTED")
      return `(No snapshot: ${e.message} Browsers do not let extensions script this kind of page.)`;
    throw e;
  }
}
