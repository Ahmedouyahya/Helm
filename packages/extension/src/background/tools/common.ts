import { HelmError, quote, type StepAct, shortUrl, truncate } from "@helm/shared";
import type { DialogReport } from "../../content/dialogs.ts";
import type { ContentOp, OpArgs, OpResult } from "../../content/ops.ts";
import { ACTION_TIMEOUT_MS, LOAD_TIMEOUT_MS } from "../core/config.ts";
import { store } from "../core/store.ts";
import { isAttached } from "../services/cdp.ts";
import { enableDeep } from "../services/deep/lifecycle.ts";
import { rememberStep, takeAnnounced } from "../services/memory.ts";
import { getTab, NavLost, navCount, pageAfter, send, splitRef, viewer, waitForLoad } from "../services/page.ts";
import type { Ctx, HandlerResult } from "./types.ts";

export interface Target {
  ref?: string;
  selector?: string;
  label?: string;
}

/** How the activity feed names a target: the ref, else the label in quotes, else the selector. */
export function targetName(a: Target): string {
  return a.ref ?? (a.label ? `"${truncate(a.label, 30)}"` : a.selector) ?? "";
}

/** Content-side target + the frame it lives in. */
export function target(a: Target): { frameId: number; t: Target } {
  const { ref, frameId } = splitRef(a.ref);
  return { frameId, t: { ref, selector: a.selector, label: a.label } };
}

/** What a page action may report back: a summary line and the dialogs it triggered. */
export interface ActionData {
  summary?: string;
  target?: { role: string; name: string };
  dialogs?: DialogReport[];
}

/** Read the summary and dialogs from any op result (most ops are actions; some return other shapes). */
function actionNotes(data: unknown): ActionData {
  if (!data || typeof data !== "object") return {};
  const d = data as ActionData;
  const t = d.target;
  return {
    summary: typeof d.summary === "string" ? d.summary : undefined,
    dialogs: Array.isArray(d.dialogs) ? d.dialogs : undefined,
    target: t && typeof t.role === "string" && typeof t.name === "string" ? { role: t.role, name: t.name } : undefined,
  };
}

export interface ActOpts {
  /** what was acted on, when the page did not report it (trusted input, key presses) */
  step?: { role: string; name: string };
  frameId?: number;
  snapshot?: boolean | "full";
  timeoutMs?: number;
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
): Promise<{ data: OpResult<K> | null; text: string; navigated: boolean; tab: chrome.tabs.Tab }> {
  const tabId = ctx.tabId;
  const before = navCount.get(tabId) ?? 0;
  takeAnnounced(tabId);
  let data: OpResult<K> | null = null;
  let lost = false;
  try {
    data = await send(tabId, o.frameId ?? 0, op, args, o.timeoutMs ?? ACTION_TIMEOUT_MS);
  } catch (e) {
    if (e instanceof NavLost) lost = true;
    else throw e;
  }
  const r = await settle(ctx, data, lost || (navCount.get(tabId) ?? 0) !== before, o.snapshot);
  const act = STEP_ACTS[ctx.tool];
  // an action that navigated lost its answer with the document; the page announced its target first
  const said = takeAnnounced(tabId);
  const step = o.step ?? actionNotes(data).target ?? said;
  if (act && step) void rememberStep(r.tab, ctx.url, { act, ...step }).catch(() => {});
  if (step) actedOn.set(ctx.activityId, step);
  return r;
}

/** What each call acted on (role and name), for flows: a step saved by label instead of by ref. */
const actedOn = new Map<string, { role: string; name: string }>();
export function takeActedOn(activityId: string): { role: string; name: string } | undefined {
  const t = actedOn.get(activityId);
  actedOn.delete(activityId);
  return t;
}

/** Tools whose successful actions site memory keeps. */
const STEP_ACTS: Partial<Record<Ctx["tool"], StepAct>> = {
  browser_click: "click",
  browser_type: "type",
  browser_select: "select",
  browser_press: "press",
};

export async function settle<T>(
  ctx: Ctx,
  data: T | null,
  navigatedHint: boolean,
  wantSnapshot?: boolean | "full",
): Promise<{ data: T | null; text: string; navigated: boolean; tab: chrome.tabs.Tab }> {
  const tabId = ctx.tabId;
  let navigated = navigatedHint;
  let tab = await getTab(tabId);
  if (tab.status === "loading") {
    navigated = true;
    await waitForLoad(tabId, LOAD_TIMEOUT_MS);
    tab = await getTab(tabId);
  }
  const lines: string[] = [];
  const notes = actionNotes(data);
  if (notes.summary) lines.push(notes.summary);
  // the report comes from the page's own world, so it is quoted as page content
  for (const d of notes.dialogs ?? [])
    lines.push(
      `The page reported a ${d.type} dialog: ${quote(truncate(d.message, 200))}; it was ${d.handled === "ask" ? "left for the user" : `auto-${d.handled === "accept" ? "accepted" : "dismissed"}`}.`,
    );
  if (navigated) lines.push(`Page navigated → ${shortUrl(tab.url ?? "", 100)}`);
  if (wantSnapshot !== false) {
    lines.push("");
    lines.push(await pageAfter(tabId, viewer(ctx), wantSnapshot === "full"));
  }
  return { data, text: lines.join("\n").trim(), navigated, tab };
}

export async function wantsTrusted(ctx: Ctx, explicit: boolean | undefined, frameId: number): Promise<boolean> {
  if (explicit === false) return false;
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
