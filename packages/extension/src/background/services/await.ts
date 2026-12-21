import { HelmError, truncate } from "@helm/shared";
import { isScriptable } from "../../common/scriptable.ts";
import type { Awaited, Until } from "../../content/await.ts";
import { sleep } from "../core/cancellation.ts";
import { usableIn } from "../core/load-state.ts";
import { childFrames, getTab, NavLost, send, splitRef } from "./page.ts";

/**
 * Waiting for one change, across page loads and into frames. The page itself says when it happened
 * (content/await.ts); this keeps asking the page that is there now, whichever that is.
 */

export interface WaitAsk {
  /** any of these ends the wait */
  any: Until[];
  /** so does any change of the text */
  change?: boolean;
  within?: string;
  ms: number;
}

export interface WaitEnd {
  /** which condition held (`any.length` for a change), or -1 */
  met: number;
  why: string;
  where?: string[];
  alert?: string;
  /** how long it took */
  ms: number;
}

/** One question to the page lasts this long; with frames less, so that a frame added meanwhile is looked at too. */
const ROUND_MS = 15_000;
const ROUND_WITH_FRAMES_MS = 1_500;

const onlyUrl = (u: Until) => u.url !== undefined && !u.text && !u.textGone && !u.selector && !u.label;
/** In a frame only things that appear count: its address and what it lacks say nothing about the page. */
const inFrame = (u: Until) => !u.url && !u.textGone;

export function urlHolds(pattern: string, url: string): boolean {
  const m = /^\/(.+)\/([a-z]*)$/.exec(pattern);
  if (m?.[1]) {
    try {
      return new RegExp(m[1], m[2]).test(url);
    } catch {
      /* not a pattern after all: a path between slashes */
    }
  }
  return url.includes(pattern);
}

export async function waitForPage(tabId: number, ask: WaitAsk, signal: AbortSignal): Promise<WaitEnd> {
  const started = Date.now();
  const until = started + ask.ms;
  const part = splitPart(ask.within);
  let alerts: string[] | undefined;
  let why = "";
  const end = (r: Awaited): WaitEnd => ({ met: r.met, why: r.why, where: r.where, alert: r.alert, ms: Date.now() - started });
  for (let first = true; ; first = false) {
    signal.throwIfAborted();
    const left = until - Date.now();
    if (left <= 0 && !first) return { met: -1, why, ms: Date.now() - started };
    const tab = await getTab(tabId);
    if (!isScriptable(tab.url) || (tab.status === "loading" && usableIn(tabId) === null)) {
      const i = isScriptable(tab.url) ? -1 : ask.any.findIndex((u) => onlyUrl(u) && urlHolds(u.url as string, tab.url ?? ""));
      if (i >= 0) return { met: i, why: "", ms: Date.now() - started };
      why = "the page is still loading";
      await sleep(Math.min(100, Math.max(left, 1)), signal);
      continue;
    }
    const frames = part.frameId === 0 && ask.any.some(inFrame) ? await childFrames(tabId) : [];
    const asked = Date.now();
    const ms = Math.max(0, Math.min(left, frames.length ? ROUND_WITH_FRAMES_MS : ROUND_MS));
    try {
      const top = send(
        tabId,
        part.frameId,
        "awaitChange",
        { any: ask.any, change: ask.change, within: part.within, ms, goOn: !first, ...(alerts ? { alerts } : {}) },
        ms + 5000,
      );
      const inside = frames.map((f) => {
        const any = ask.any.map((u) => (inFrame(u) ? u : { url: "\u0000" }));
        return send(tabId, f.frameId, "awaitChange", { any, ms }, ms + 5000)
          .then((r) => (r.met < 0 ? null : r))
          .catch(() => null);
      });
      const r = await firstMet(top, inside);
      if (r.met >= 0 || r.alert) return end(r);
      why = r.why;
      if ("alerts" in r) alerts = r.alerts as string[];
      // a page that answers at once instead of waiting (its script is going away) is not asked in a tight loop
      if (Date.now() - asked < Math.min(ms, 50)) await sleep(50, signal);
    } catch (e) {
      if (!(e instanceof NavLost) && !(e instanceof HelmError && e.code === "TIMEOUT")) throw e;
      // the page left, which is the biggest change there is
      if (ask.change && e instanceof NavLost) {
        const now = (await getTab(tabId)).url ?? "";
        return { met: ask.any.length, why: "", where: [`the tab went to ${truncate(now, 200)}`], ms: Date.now() - started };
      }
      // another page: an error it opens with is news
      alerts = [];
      await sleep(50, signal);
    }
  }
}

function splitPart(within: string | undefined): { within?: string; frameId: number } {
  if (!within) return { frameId: 0 };
  if (!/^e\d+(@\d+)?$/.test(within)) return { within, frameId: 0 };
  const { ref, frameId } = splitRef(within);
  return { within: ref, frameId };
}

/** The page's own answer, or a frame's when a frame has it first. */
function firstMet(top: Promise<Awaited>, inside: Promise<Awaited | null>[]): Promise<Awaited> {
  return new Promise((resolve, reject) => {
    top.then(resolve, reject);
    for (const p of inside) void p.then((r) => r && resolve(r));
  });
}

/** Text of `until` on an action: a text to show up, or an address when it starts like one. */
export const untilOf = (s: string): Until => (/^(\/|https?:)/.test(s) ? { url: s } : { text: s });

export function untilText(u: Until): string {
  const parts = [
    u.text && `"${truncate(u.text, 60)}"`,
    u.textGone && `"${truncate(u.textGone, 60)}" to go`,
    u.label && `"${truncate(u.label, 60)}" to be usable`,
    u.selector && truncate(u.selector, 60),
    u.url && `the address ${truncate(u.url, 60)}`,
  ].filter(Boolean);
  return parts.join(" and ") || "a condition";
}

export const seconds = (ms: number): string => `${(ms / 1000).toFixed(ms < 9950 ? 1 : 0)} s`;

/**
 * The frame that has an element, looking for up to `ms`: the page itself first, then the frames in it.
 * Null when it is nowhere.
 */
export async function frameWith(
  tabId: number,
  t: { label?: string; near?: string; selector?: string },
  ms: number,
  signal: AbortSignal,
  enabled = false,
): Promise<number | null> {
  const until = Date.now() + ms;
  for (let first = true; ; first = false) {
    signal.throwIfAborted();
    const left = Math.max(0, until - Date.now());
    const frames = await childFrames(tabId);
    // look everywhere once before waiting anywhere
    const wait = frames.length ? (first ? 0 : Math.min(left, 500)) : Math.min(left, 5000);
    try {
      if (await send(tabId, 0, "appear", { ...t, enabled, ms: wait }, wait + 5000)) return 0;
    } catch (e) {
      if (!(e instanceof NavLost)) throw e;
      await sleep(80, signal);
    }
    const inside = await Promise.all(
      frames.map((f) => send(tabId, f.frameId, "appear", { ...t, enabled, ms: 0 }, 2500).catch(() => false)),
    );
    const i = inside.indexOf(true);
    if (i >= 0) return (frames[i] as { frameId: number }).frameId;
    if (Date.now() >= until) return null;
  }
}
