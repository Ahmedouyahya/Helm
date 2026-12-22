import { HelmError, quote, type StepAct, shortUrl, truncate } from "@helm/shared";
import { isScriptable } from "../../common/scriptable.ts";
import type { DialogReport } from "../../content/dialogs.ts";
import type { Target as Acted } from "../../content/dom.ts";
import type { ContentOp, OpArgs, OpResult } from "../../content/ops.ts";
import { ACTION_TIMEOUT_MS, LOAD_TIMEOUT_MS } from "../core/config.ts";
import { deepNeeded, deepSupported } from "../core/firefox.ts";
import { loadFailure, usableIn } from "../core/load-state.ts";
import { store } from "../core/store.ts";
import { requestApproval } from "../services/approvals.ts";
import { frameWith, seconds, untilOf, untilText, waitForPage } from "../services/await.ts";
import { isAttached } from "../services/cdp.ts";
import { enableDeep } from "../services/deep/lifecycle.ts";
import { rememberStep, takeAnnounced } from "../services/memory.ts";
import { codeArrived } from "../services/network.ts";
import { getTab, NavLost, navCount, pageAfter, send, splitRef, viewer, waitForLoad } from "../services/page.ts";
import type { Ctx, HandlerResult } from "./types.ts";

export interface Target {
  ref?: string;
  selector?: string;
  label?: string;
  near?: string;
}

/** How the activity feed names a target: the ref, else the label in quotes, else the selector. */
export function targetName(a: Target): string {
  return a.ref ?? (a.label ? `"${truncate(a.label, 30)}"` : a.selector) ?? "";
}

/** Content-side target + the frame it lives in. */
export function target(a: Target): { frameId: number; t: Target } {
  const { ref, frameId } = splitRef(a.ref);
  return { frameId, t: { ref, selector: a.selector, label: a.label, ...(a.near ? { near: a.near } : {}) } };
}

/** What a page action may report back: a summary line and the dialogs it triggered. */
export interface ActionData {
  summary?: string;
  target?: Acted;
  dialogs?: DialogReport[];
  /** the page opened a file chooser, which Helm kept closed (content/chooser.ts) */
  chooser?: { name: string; accept: string; multiple: boolean };
}

/** Read the summary and dialogs from any op result (most ops are actions; some return other shapes). */
function actionNotes(data: unknown): ActionData {
  if (!data || typeof data !== "object") return {};
  const d = data as ActionData;
  const t = d.target;
  return {
    summary: typeof d.summary === "string" ? d.summary : undefined,
    dialogs: Array.isArray(d.dialogs) ? d.dialogs : undefined,
    chooser: d.chooser && typeof d.chooser === "object" ? d.chooser : undefined,
    target: t && typeof t.role === "string" && typeof t.name === "string" ? t : undefined,
  };
}

export interface ActOpts {
  /** what was acted on, when the page did not report it (trusted input, key presses) */
  step?: { role: string; name: string };
  /** the element, when `step` is about something else (the key that was pressed on it) */
  on?: Acted;
  /** a change to wait for once the action is done */
  until?: string;
  frameId?: number;
  /** act in that frame or not at all: it is the one that was checked, or that the user said yes to */
  here?: boolean;
  snapshot?: boolean | "full";
  timeoutMs?: number;
}

/** How long an action's own `until` waits: long enough for a slow server, short enough to fit in the call. */
const UNTIL_MS = 15_000;

/** Send an action; when a label or selector is nowhere on the page itself, look for it in the frames on it. */
async function sendAction<K extends ContentOp>(ctx: Ctx, op: K, args: OpArgs<K>, o: ActOpts): Promise<OpResult<K>> {
  const timeout = o.timeoutMs ?? ACTION_TIMEOUT_MS;
  try {
    return await send(ctx.tabId, o.frameId ?? 0, op, args, timeout);
  } catch (e) {
    const t = (args ?? {}) as Target;
    if (!(e instanceof HelmError) || e.code !== "ELEMENT_NOT_FOUND" || o.frameId || o.here || t.ref || !(t.label || t.selector)) throw e;
    const frame = await frameWith(ctx.tabId, { label: t.label, near: t.near, selector: t.selector }, 0, ctx.signal);
    if (!frame) throw e;
    return send(ctx.tabId, frame, op, args, timeout);
  }
}

/**
 * Run a page action and settle: if it navigated, wait for the load;
 * then (by default) append a fresh snapshot. Navigation mid-action is success, not an error.
 */
export async function act<K extends ContentOp>(
  ctx: Ctx,
  op: K,
  args: OpArgs<K>,
  o: ActOpts = {},
): Promise<{ data: OpResult<K> | null; text: string; navigated: boolean; tab: chrome.tabs.Tab; said?: Acted }> {
  const tabId = ctx.tabId;
  const before = navCount.get(tabId) ?? 0;
  takeAnnounced(tabId);
  let data: OpResult<K> | null = null;
  let lost = false;
  try {
    data = await sendAction(ctx, op, args, o);
  } catch (e) {
    if (e instanceof NavLost) lost = true;
    else throw e;
  }
  const r = await settle(ctx, data, lost || (navCount.get(tabId) ?? 0) !== before, o.until ? false : o.snapshot);
  const act = STEP_ACTS[ctx.tool];
  // an action that navigated lost its answer with the document; the page announced its target first
  const said = takeAnnounced(tabId);
  const target = actionNotes(data).target ?? said;
  const step = o.step ?? target;
  if (act && step) void rememberStep(r.tab, ctx.url, { act, role: step.role, name: step.name }).catch(() => {});
  const on = o.on ?? target ?? o.step;
  if (on) actedOn.set(ctx.activityId, on);
  if (o.until) r.text = `${r.text}\n${await waited(ctx, o.until, o.snapshot)}`.trim();
  return { ...r, said };
}

/** The action is done either way: a change that does not come is told, not thrown, so that nobody does it twice. */
async function waited(ctx: Ctx, until: string, snapshot?: boolean | "full"): Promise<string> {
  const cond = untilOf(until);
  const what = untilText(cond);
  const end = await waitForPage(ctx.tabId, { any: [cond], ms: UNTIL_MS }, ctx.signal);
  const lines =
    end.met >= 0
      ? [`Then ${what} came after ${seconds(end.ms)}.`, ...(end.where?.length ? ["Where it is:", ...end.where.map((l) => `  ${l}`)] : [])]
      : end.alert
        ? [`The action was done, but instead of ${what} the page reported ${quote(end.alert)}.`]
        : [
            `The action was done, but ${what} did not come within ${UNTIL_MS / 1000} s (${end.why}). Do not repeat the action before you know why.`,
          ];
  if (snapshot !== false) lines.push("", await pageAfter(ctx.tabId, viewer(ctx), snapshot === "full"));
  return lines.join("\n");
}

/** What each call acted on, for flows: a step is saved by what the page calls it, never by ref. */
const actedOn = new Map<string, Acted>();
export function takeActedOn(activityId: string): Acted | undefined {
  const t = actedOn.get(activityId);
  actedOn.delete(activityId);
  return t;
}

/** For a tool that acts on nothing but names a place a flow has to find again. */
export function noteActedOn(activityId: string, on: Acted): void {
  actedOn.set(activityId, on);
}

/** Trusted input goes to coordinates of the page itself, so there the frame has to be known before anything is done. */
export async function aim(ctx: Ctx, a: Target): Promise<{ frameId: number; t: Target }> {
  const base = target(a);
  if (a.ref || !(a.label || a.selector) || !isAttached(ctx.tabId)) return base;
  const frame = await frameWith(ctx.tabId, { label: a.label, near: a.near, selector: a.selector }, 0, ctx.signal).catch(() => null);
  return { ...base, frameId: frame ?? 0 };
}

const PRESSES = /(?:\.\s*|\[\s*["'`])(?:click|submit|requestSubmit|dispatchEvent)\b/g;
/** Call sites a card shows, and how much of the script around each. */
const SITES = 4;
const AROUND = { before: 50, after: 25 };

/**
 * The page a question is about: its address, the document in the frame, and how often the tab went somewhere.
 * The part after # is left out: some pages change it as they scroll, others show another page by it (`hash`).
 */
export async function pageOf(tabId: number, frameId = 0, hash = false): Promise<string> {
  const f = await chrome.webNavigation.getFrame({ tabId, frameId }).catch(() => null);
  const url = (await getTab(tabId)).url;
  const at = (u: string | undefined) => (hash ? u : u?.split("#")[0]);
  return JSON.stringify([at(url), frameId ? at(f?.url) : "", f?.documentId, navCount.get(tabId) ?? 0]);
}

/** Each place where the script seems to click, so that none is hidden behind a long beginning. */
function pressSites(code: string): string {
  const flat = code.replace(/\s+/g, " ").trim();
  const found = [...flat.matchAll(PRESSES)];
  const shown = found.slice(0, SITES).map((m) => {
    const from = Math.max(0, m.index - AROUND.before);
    const to = Math.min(flat.length, m.index + m[0].length + AROUND.after);
    return `${from ? "…" : ""}${flat.slice(from, to)}${to < flat.length ? "…" : ""}`;
  });
  const more = found.length - shown.length;
  return `${shown.join(" | ")}${more > 0 ? ` | and ${more} more` : ""} (${flat.length} characters in all; the whole script is in Activity)`;
}

/**
 * With "Ask before risky clicks" on: a script can click too, and what it clicks cannot be told beforehand, so the
 * user is asked about one that looks like it does. It is a guardrail for an honest agent: code can hide a click.
 * Returns the page the yes is for, or nothing when nobody had to be asked.
 */
export async function guardScript(ctx: Ctx, code: string, frameId = 0): Promise<string | undefined> {
  if (!store.settings.confirmRisky || code.search(PRESSES) < 0) return undefined;
  // nothing about the script itself is looked at again, so here every change of the address counts
  const before = await pageOf(ctx.tabId, frameId, true);
  const answer = await requestApproval("risky", ctx.tabId, {
    agent: ctx.agent,
    signal: ctx.signal,
    reason: `Run a script that can click buttons or send forms: ${pressSites(code)}`,
  });
  if (answer === "deny")
    throw new HelmError("DENIED", "The user did not allow this script.", "Use browser_click: the user is asked about risky buttons only.");
  if ((await pageOf(ctx.tabId, frameId, true)) !== before)
    throw new HelmError(
      "DENIED",
      "The page changed while the user was deciding, so the script did not run.",
      "Look at the page and ask again.",
    );
  return before;
}

/** Tools whose successful actions site memory keeps. */
const STEP_ACTS: Partial<Record<Ctx["tool"], StepAct>> = {
  browser_click: "click",
  browser_type: "type",
  browser_select: "select",
  browser_press: "press",
};

/** How long an action waits for the scripts of the view it opened. */
const VIEW_CAP_MS = 2500;
/** An address that changed without a new document promises new content: how long the DOM must rest then. */
const VIEW_QUIET_MS = 300;

/**
 * Many sites change pages without loading one: the address changes at once, then a script for the new view is
 * fetched and draws it. The page cannot count an import(), but the worker sees the request.
 */
async function viewArrived(tab: chrome.tabs.Tab, before: string | undefined): Promise<chrome.tabs.Tab> {
  const tabId = tab.id as number;
  const path = (u: string | undefined) => (u ?? "").split("#")[0];
  const until = Date.now() + VIEW_CAP_MS;
  let changed = path(tab.url) !== path(before);
  while ((changed || !codeArrived(tabId)) && Date.now() < until && isScriptable(tab.url)) {
    changed = false;
    while (!codeArrived(tabId) && Date.now() < until) await sleep(40);
    const there = await send(
      tabId,
      0,
      "idle",
      { afterLoad: true, quietMs: VIEW_QUIET_MS, capMs: Math.max(300, until - Date.now()) },
      5000,
    ).catch(() => null);
    if (!there) break;
  }
  return getTab(tabId);
}

export async function settle<T>(
  ctx: Ctx,
  data: T | null,
  navigatedHint: boolean,
  wantSnapshot?: boolean | "full",
): Promise<{ data: T | null; text: string; navigated: boolean; tab: chrome.tabs.Tab }> {
  const tabId = ctx.tabId;
  let navigated = navigatedHint;
  let tab = await getTab(tabId);
  // a page that can be used but still waits for some file says "loading" too, without going anywhere
  if (tab.status === "loading" && (navigatedHint || usableIn(tabId) === null)) {
    navigated = true;
    await waitForLoad(tabId, LOAD_TIMEOUT_MS);
    tab = await getTab(tabId);
  }
  if (!navigated) tab = await viewArrived(tab, ctx.url);
  const lines: string[] = [];
  const notes = actionNotes(data);
  if (notes.summary) lines.push(notes.summary);
  if (notes.chooser)
    lines.push(
      `This opens a file chooser${notes.chooser.accept ? ` for ${quote(truncate(notes.chooser.accept, 80))}` : ""}, which Helm keeps closed. To attach ${notes.chooser.multiple ? "files" : "a file"}, call browser_upload on the same element.`,
    );
  // the report comes from the page's own world, so it is quoted as page content
  for (const d of notes.dialogs ?? [])
    lines.push(
      `The page reported a ${d.type} dialog: ${quote(truncate(d.message, 200))}; it was ${d.handled === "ask" ? "left for the user" : `auto-${d.handled === "accept" ? "accepted" : "dismissed"}`}.`,
    );
  if (navigated) lines.push(`Page navigated → ${shortUrl(tab.url ?? "", 100)}`);
  const failure = navigated ? loadFailure(tabId) : undefined;
  if (failure) lines.push(`The page did not load: ${failure}.`);
  else if (wantSnapshot !== false) {
    lines.push("");
    lines.push(await pageAfter(tabId, viewer(ctx), wantSnapshot === "full"));
  }
  return { data, text: lines.join("\n").trim(), navigated, tab };
}

export async function wantsTrusted(ctx: Ctx, explicit: boolean | undefined, frameId: number): Promise<boolean> {
  if (explicit === false) return false;
  if (explicit === true && !deepSupported()) throw deepNeeded("trusted:true needs deep mode.");
  let deep = isAttached(ctx.tabId);
  if (explicit === true && !deep && store.deepAllowed((await getTab(ctx.tabId)).url)) {
    await enableDeep(ctx.tabId);
    deep = true;
  }
  if (explicit === true && !deep)
    throw new HelmError(
      "DEEP_MODE_REQUIRED",
      "trusted:true needs deep mode on this tab.",
      "Call browser_deep_mode {enable:true} first, or omit trusted.",
    );
  // trusted input inside child frames needs frame offsets we do not track yet → synthetic
  return deep && frameId === 0;
}

export function ok(text: string, summary?: string, extra: Partial<HandlerResult> = {}): HandlerResult {
  return { text, summary, ...extra };
}

export function normalizeUrl(u: string): string {
  const s = u.trim();
  if (!s) return "about:blank";
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(s)) return `http://${s}`;
  // a scheme is "x://" or one of the schemes written without slashes; "example.com:8080" is a host
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(s)?.[1] ?? NO_SLASH_SCHEME.exec(s)?.[1];
  if (!scheme) return `https://${s}`;
  assertWebUrl(s);
  return s;
}

const NO_SLASH_SCHEME =
  /^(about|javascript|data|blob|mailto|tel|sms|view-source|file|filesystem|chrome|chrome-extension|chrome-untrusted|edge|brave|opera|vivaldi|devtools|intent|ws|wss):/i;

/**
 * Helm opens and navigates to web pages only. Browser and extension pages (Helm's own panel among
 * them), local files, and javascript:, data: or blob: URLs are refused, whichever tool asks.
 */
export function assertWebUrl(url: string): void {
  const s = url.trim();
  if (/^https?:\/\//i.test(s) || s.toLowerCase() === "about:blank") return;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(s)?.[1] ?? "?";
  throw new HelmError(
    "DENIED",
    `Helm opens only web pages (http and https), not ${scheme}: addresses.`,
    "Browser pages, extension pages, local files and javascript:, data: or blob: URLs are out of reach on purpose. Ask the user to open it if they need it.",
  );
}

import { sleep } from "../core/cancellation.ts";

export { sleep };
