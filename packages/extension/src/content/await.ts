import { HelmError } from "@helm/shared/errors";
import { abortCheck } from "./cancel.ts";
import {
  accName,
  allLabelled,
  clean,
  controls,
  deepQueryAll,
  isCandidate,
  isVisible,
  type Resolved,
  refFor,
  resolve,
  roleOf,
  type TargetArgs,
} from "./dom.ts";
import { overlay } from "./overlay.ts";
import { bodyText, urlMatches } from "./read.ts";
import { pageBusy, sleep } from "./wait.ts";

/**
 * Waiting for one thing. The page says when something changed (a MutationObserver), so an answer comes
 * within a few milliseconds of the change, in hidden tabs too, and nothing is read while nothing happens.
 */

/** A page without shadow roots reports every change; this is for the rest, and for an address that changed alone. */
const LOOK_AGAIN_MS = 250;
/** Shortest time between two looks at a page that never stops changing. */
const GAP_MS = 40;

/** Call `look` now and after every change of the page until it returns something or `ms` have passed. */
export async function untilSeen<T>(look: () => T | null, ms: number, still: () => boolean = () => true): Promise<T | null> {
  const check = abortCheck();
  const first = look();
  if (first !== null || ms <= 0) return first;
  const until = Date.now() + ms;
  let changed: (() => void) | null = null;
  let dirty = false;
  const observer = new MutationObserver(() => {
    dirty = true;
    changed?.();
  });
  observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  try {
    for (;;) {
      const left = until - Date.now();
      if (left <= 0) return look();
      if (!dirty) await Promise.race([new Promise<void>((r) => (changed = r)), sleep(Math.min(left, LOOK_AGAIN_MS))]);
      check();
      dirty = false;
      const t0 = performance.now();
      const seen = look();
      if (seen !== null) return seen;
      if (!still()) return null;
      // a look at a heavy page is not free: rest a few times as long as it took
      await sleep(Math.min(Math.max(GAP_MS, (performance.now() - t0) * 4), 1000, Math.max(0, until - Date.now())));
      check();
    }
  } finally {
    observer.disconnect();
  }
}

// ───────── an element that is still on its way ─────────

/** How long an action looks for its target while the page is still at work, and how long the page must rest to give up. */
const PATIENCE_MS = 2500;
const REST_MS = 250;

const isDisabled = (el: Element): boolean => el.matches(":disabled") || el.getAttribute("aria-disabled") === "true";

/**
 * Find what an action is aimed at. A label or selector that is not there yet, or a button that is not
 * enabled yet, gets a moment while the page is still loading or drawing; a page at rest is taken at its word.
 */
export async function locateTarget(t: TargetArgs, enabled = false): Promise<Resolved> {
  let missing: unknown = null;
  let last: Resolved | null = null;
  let restSince = Date.now();
  const look = (): Resolved | null => {
    try {
      last = resolve(t);
      missing = null;
      return enabled && isDisabled(last.el) ? null : last;
    } catch (e) {
      if (t.ref || !(e instanceof HelmError) || e.code !== "ELEMENT_NOT_FOUND") throw e;
      missing = e;
      last = null;
      return null;
    }
  };
  const found = await untilSeen(look, PATIENCE_MS, () => {
    const b = pageBusy();
    if (b.requests || b.timers || document.readyState === "loading") restSince = Date.now();
    return Date.now() - restSince < REST_MS;
  });
  if (found) return found;
  if (last) return last;
  throw missing;
}

/** For a flow's next step: is its target there (and usable) within `ms`? */
export async function appear(a: TargetArgs & { ms: number; enabled?: boolean }): Promise<boolean> {
  const there = await untilSeen(() => {
    try {
      const { el } = resolve(a);
      return a.enabled && isDisabled(el) ? null : true;
    } catch (e) {
      // several with that name is an answer too: the step itself says so
      return e instanceof HelmError && e.code === "INVALID_ARGS" ? true : null;
    }
  }, a.ms);
  return there === true;
}

// ───────── a change the agent waits for ─────────

/** One thing to wait for; every field given must hold. */
export interface Until {
  text?: string;
  textGone?: string;
  selector?: string;
  label?: string;
  url?: string;
}

export interface Awaited {
  /** which of the conditions was met, or -1 */
  met: number;
  /** what is there instead, for a wait that ended without it */
  why: string;
  /** the part of the page where it happened, as lines (text first, then its controls with refs) */
  where?: string[];
  /** an error the page announced while waiting for something else */
  alert?: string;
}

const ERROR_WORDS =
  /(?<![\p{L}\p{N}])(?:error(?:e?s)?|fail(?:ed|ure|s)?|invalid|declined|denied|rejected|expired|unable|incorrect|wrong|cannot|can['’]t|could ?n[o'’]t|not (?:found|allowed|available|valid)|try again|erreur|échec|échouée?s?|refusée?s?|impossible|fehler|ungültig|fehlgeschlagen|abgelehnt|inválid[oa]|rechazad[oa]|falló)(?![\p{L}\p{N}])|خطأ|فشل|مرفوض/iu;

/** Texts the page announces to people who cannot see it: alerts, and nothing else. */
function alerts(): string[] {
  return deepQueryAll('[role="alert"],[role="alertdialog"],[aria-live="assertive"]')
    .filter((el) => isVisible(el))
    .map((el) => clean((el as HTMLElement).innerText ?? el.textContent, 200))
    .filter(Boolean);
}

/** The part of the page to look in: all of it, or the element a ref or selector names. */
function region(within: string | undefined): Element | null {
  if (!within) return document.body;
  return /^e\d+$/.test(within) ? (tryResolve({ ref: within }) ?? null) : (deepQueryAll(within)[0] ?? null);
}
function tryResolve(t: TargetArgs): Element | null {
  try {
    return resolve(t).el;
  } catch {
    return null;
  }
}

/** Everything a selector matches in the part looked at, that part itself included. */
function matching(selector: string, root: Element): Element[] {
  if (root === document.body) return deepQueryAll(selector);
  return [...(root.matches(selector) ? [root] : []), ...deepQueryAll(selector, root)];
}

const textIn = (root: Element): string =>
  root === document.body ? bodyText() : ((root as HTMLElement).innerText ?? root.textContent ?? "").toLowerCase();

function unmet(c: Until, root: Element | null, text: () => string): string {
  if (c.url && !urlMatches(c.url)) return `the address is ${location.href}`;
  if (!root) return c.textGone && !c.text && !c.selector && !c.label ? "" : "the part to look in is not on the page";
  if (c.selector && !matching(c.selector, root).some((el) => isVisible(el))) return `nothing visible matches ${c.selector}`;
  if (c.text && !text().includes(c.text.toLowerCase())) return `"${c.text}" is not on the page`;
  if (c.textGone && text().includes(c.textGone.toLowerCase())) return `"${c.textGone}" is still on the page`;
  if (c.label) {
    // any one of that name will do: which of several is meant is a question for the click, not for the wait
    const all = allLabelled(c.label, root);
    if (!all.length) return `nothing called "${c.label}" is there`;
    if (all.every(isDisabled)) return `"${c.label}" is there but disabled`;
  }
  return "";
}

/** Text lines of an element, as the page shows them. */
function linesIn(root: Element): string[] {
  const text = (root as HTMLElement).innerText ?? root.textContent ?? "";
  return text
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l.length > 1);
}

/** The smallest visible element that shows the condition. */
function spot(c: Until, root: Element): Element | null {
  if (c.selector) return matching(c.selector, root).find((el) => isVisible(el)) ?? null;
  if (c.label) return allLabelled(c.label, root).find((el) => !isDisabled(el)) ?? null;
  if (!c.text) return null;
  const want = c.text.toLowerCase();
  let at: Element = root;
  for (;;) {
    const inner = [...at.children].find((k) => (k.textContent ?? "").toLowerCase().includes(want) && isVisible(k));
    if (!inner) return at === root ? null : at;
    at = inner;
  }
}

const PART_CHARS = 240;
const PART_ENDS = "body,main,nav,header,footer,aside,[role=main]";
/** The change with a little of what surrounds it: enough to go on without reading the page again. */
function part(el: Element): string[] {
  let box = el;
  for (let n = el.parentElement; n && !n.matches(PART_ENDS) && (n.textContent ?? "").length < PART_CHARS; n = n.parentElement) box = n;
  const lines = linesIn(box)
    .slice(0, 12)
    .map((l) => clean(l, 200));
  for (const c of [box, ...controls(box)]) {
    if (lines.length >= 20) break;
    if (!isCandidate(c) || !isVisible(c)) continue;
    const [role, name] = [roleOf(c), accName(c)];
    lines.push(`[${refFor(c, role, name)}] ${role} ${JSON.stringify(name)}${isDisabled(c) ? " disabled" : ""}`);
  }
  return lines;
}

/** Bring what happened into view and mark it, so that a person watching sees what the agent saw. */
function show(el: Element): void {
  const r = el.getBoundingClientRect();
  if (r.bottom < 0 || r.top > innerHeight) el.scrollIntoView({ block: "center", behavior: "instant" });
  void overlay.point(el, "Seen").catch(() => {});
}

/** What the part looked like when the last look for a change ended, for a wait that takes several. */
let lastLook: { within?: string; lines: Map<string, number>; there: boolean } | null = null;

/** Wait until one of `any` holds, or something in the region changes when `change` is asked for. */
export async function awaitChange(a: {
  any: Until[];
  change?: boolean;
  within?: string;
  ms: number;
  alerts?: string[];
  /** the wait began earlier: what changed between two looks counts too */
  goOn?: boolean;
}): Promise<Awaited & { alerts: string[] }> {
  const known = new Set(a.alerts ?? alerts());
  const start = region(a.within);
  const earlier = a.goOn && lastLook && lastLook.within === a.within ? lastLook : null;
  const before = a.change ? (earlier ?? { within: a.within, lines: count(start ? linesIn(start) : []), there: Boolean(start) }) : null;
  lastLook = before;
  let why = "";
  const seen = await untilSeen((): Awaited | null => {
    const root = region(a.within);
    let cached: string | null = null;
    const text = () => (cached ??= root ? textIn(root) : "");
    for (const [i, c] of a.any.entries()) {
      why = unmet(c, root, text);
      if (why) continue;
      const el = root && spot(c, root);
      if (el) show(el);
      return { met: i, why: "", ...(el ? { where: part(el) } : {}) };
    }
    if (before && !root) {
      if (before.there) return { met: a.any.length, why: "", where: ["- the part you watch is no longer on the page"] };
    } else if (before && root) {
      const now = linesIn(root);
      const added: string[] = [];
      const left = new Map(before.lines);
      for (const l of now) {
        const n = left.get(l) ?? 0;
        if (n) left.set(l, n - 1);
        else added.push(l);
      }
      const gone = [...left].flatMap(([l, n]) => (n > 0 ? [l] : []));
      if (added.length || gone.length)
        return {
          met: a.any.length,
          why: "",
          where: [...added.slice(0, 15).map((l) => `+ ${clean(l, 200)}`), ...gone.slice(0, 8).map((l) => `- ${clean(l, 200)}`)],
        };
      why = "nothing changed";
    }
    // an error that shows up meanwhile usually means the awaited thing will never come
    const alert = alerts().find((t) => !known.has(t) && ERROR_WORDS.test(t));
    return alert ? { met: -1, why, alert } : null;
  }, a.ms);
  return { ...(seen ?? { met: -1, why }), alerts: [...known] };
}

function count(lines: string[]): Map<string, number> {
  const n = new Map<string, number>();
  for (const l of lines) n.set(l, (n.get(l) ?? 0) + 1);
  return n;
}
