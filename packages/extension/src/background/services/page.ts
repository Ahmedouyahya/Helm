import { changesOrSnapshot, formatSnapshot, HelmError, type PageSnapshot, parseRef, type SnapshotMode, type TabLine } from "@helm/shared";
import type { ContentResponse } from "../../common/types.ts";
import type { ContentOp, OpArgs, OpResult } from "../../content/ops.ts";
import { laneSignal, raceSignal } from "../core/cancellation.ts";
import { LOAD_TIMEOUT_MS, PAGE_SEND_TIMEOUT_MS } from "../core/config.ts";
import { store } from "../core/store.ts";

/** Per-tab count of committed top-level navigations; lets actions notice they navigated. */
export const navCount = new Map<number, number>();
const loadWaiters = new Map<number, Set<() => void>>();

/** Forget a closed tab's navigation counter and wake anyone waiting for it to load. */
export function forgetTabPages(tabId: number): void {
  navCount.delete(tabId);
  const w = loadWaiters.get(tabId);
  loadWaiters.delete(tabId);
  for (const fn of w ?? []) fn();
}

export function bumpNav(tabId: number): void {
  navCount.set(tabId, (navCount.get(tabId) ?? 0) + 1);
  store.lastSnapshot.delete(tabId);
}

export function notifyLoaded(tabId: number): void {
  const w = loadWaiters.get(tabId);
  if (!w) return;
  loadWaiters.delete(tabId);
  for (const fn of w) fn();
}

const RESTRICTED = /^(chrome|brave|edge|about|devtools|view-source|chrome-extension|chrome-search|chrome-untrusted):/i;

export function isScriptable(url: string | undefined): boolean {
  if (!url) return false;
  if (url === "about:blank") return false;
  if (RESTRICTED.test(url)) return false;
  if (/^https:\/\/(chrome\.google\.com\/webstore|chromewebstore\.google\.com)/.test(url)) return false;
  return true;
}

export async function getTab(tabId: number): Promise<chrome.tabs.Tab> {
  try {
    return await chrome.tabs.get(tabId);
  } catch {
    throw new HelmError("NO_TAB", `Tab ${tabId} does not exist (it may have been closed).`);
  }
}

/** Resolve when the tab's top document finished loading (or the cap passes). */
export async function waitForLoad(tabId: number, timeoutMs = LOAD_TIMEOUT_MS): Promise<boolean> {
  const t = await getTab(tabId);
  if (t.status === "complete") return true;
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
      set?.delete(fire);
      signal?.removeEventListener("abort", onAbort);
      resolve(ok);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const fire = () => done(true);
    set.add(fire);
    const timer = setTimeout(() => done(false), timeoutMs);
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

function isNotInjected(msg: string): boolean {
  return /Receiving end does not exist|Could not establish connection/i.test(msg);
}
function isNavLoss(msg: string): boolean {
  return /message port closed|message channel closed|back\/forward cache|frame was removed|No frame with id|Frame with ID .* was removed/i.test(
    msg,
  );
}

export class NavLost extends Error {}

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
    const res = (await Promise.race([chrome.tabs.sendMessage(tabId, { helm: 1, op, args }, { frameId }), timeout])) as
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
  try {
    return await rawSend(tabId, frameId, op, args, timeoutMs);
  } catch (e) {
    if (e instanceof HelmError) throw e;
    const msg = String((e as Error)?.message ?? e);
    if (isNotInjected(msg)) {
      // fresh document or never injected
      const tab = await getTab(tabId);
      if (tab.status === "loading" && frameId === 0) await waitForLoad(tabId, 10_000);
      await inject(tabId, frameId === 0 ? undefined : [frameId]);
      try {
        return await rawSend(tabId, frameId, op, args, timeoutMs);
      } catch (e2) {
        if (e2 instanceof HelmError) throw e2;
        const m2 = String((e2 as Error)?.message ?? e2);
        if (isNavLoss(m2)) throw new NavLost(m2);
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

export async function buildSnapshot(tabId: number, opts: SnapOptions = {}): Promise<PageSnapshot> {
  const { ref, frameId } = splitRef(opts.ref);
  const snap = await sendStable(tabId, frameId, "snapshot", { mode: opts.mode ?? "interactive", ref });
  if (frameId !== 0) {
    for (const n of snap.nodes) if (n.ref) n.ref = `${n.ref}@${frameId}`;
    return snap;
  }
  if (opts.frames !== false && !ref && (snap.iframeCount ?? 0) > 0) {
    let frames: chrome.webNavigation.GetAllFrameResultDetails[] = [];
    try {
      frames = (await chrome.webNavigation.getAllFrames({ tabId })) ?? [];
    } catch {
      /* ignore */
    }
    const children = frames.filter((f) => f.frameId !== 0 && /^https?:|^file:/.test(f.url) && !f.errorOccurred).slice(0, 10);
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
  const snap = await buildSnapshot(tabId, opts);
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
