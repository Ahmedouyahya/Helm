import {
  type CallFrame,
  type ExtToBridge,
  getTool,
  HelmError,
  isToolName,
  type SessionInfo,
  type ToolDef,
  type ToolName,
  toErrorShape,
  validateArgs,
} from "@helm/shared";
import type { Activity } from "../../common/types.ts";
import { asHelmError, raceSignal } from "../core/cancellation.ts";
import { ACTIVITY_RESULT_CHARS, DEFAULT_AGENT } from "../core/config.ts";
import { documentsReady } from "../core/documents.ts";
import { store } from "../core/store.ts";
import { enforce } from "../policy/enforce.ts";
import type { Capability } from "../policy/rules.ts";
import type { Holder } from "../services/agent-tabs.ts";
import { withEffects } from "../services/effects.ts";
import { flowsReady } from "../services/flows.ts";
import { guardCall } from "../services/guard.ts";
import { forgetMiss } from "../services/memory.ts";
import { getTab } from "../services/page.ts";
import { scrubSecrets, secretsReady } from "../services/secrets.ts";
import { defaultTab, syncOverlays } from "../services/tabs.ts";
import { takeActedOn } from "../tools/common.ts";
import { REGISTRY } from "../tools/index.ts";
import { type Ctx, capsOf, changesOf, type HandlerResult, type Phrase, phraseFor, type Spec, scopeOf } from "../tools/types.ts";
import { finishResult } from "./result.ts";
import { TabQueue } from "./tab-queue.ts";

/**
 * The executor turns a tool call into browser work, in fixed stages:
 *
 *   record → resolve → validate → guard → (tab queue) → preflight → run → after-check → finish
 *
 * Whether a call may touch its page is decided in one place, policy/rules.ts, at three moments
 * (when the tab is chosen, in its turn, and on the page the call ended on). What happens to the
 * result on its way back is executor/result.ts, with the secret scrub fixed after every step that
 * adds text.
 * Every call gets an Activity entry first, so even a call rejected for bad arguments or because
 * Helm is paused is visible. Every call is cancellable: Stop, takeover, a bridge cancel/timeout and
 * a revoked grant abort its signal; queued calls then never start and running ones are released.
 */

export interface Link {
  send(f: ExtToBridge): void;
}

interface LiveCall {
  ctrl: AbortController;
  tabId?: number;
}

const PROGRESS_EVERY_MS = 300;

const live = new Map<string, LiveCall>();
const queue = new TabQueue();

/** Entry point for bridge calls. Never throws; always answers the bridge. */
export function handleCall(frame: CallFrame, link: Link): void {
  // register before any await, so a cancel that arrives right away still finds the call
  const ctrl = new AbortController();
  live.set(frame.id, { ctrl });
  const args = isRecord(frame.args) ? frame.args : {};
  void execute(frame.tool, args, { id: frame.id, session: frame.session, signal: ctrl.signal, progress: teller(frame.id, link) }).then(
    (res) =>
      link.send({
        type: "result",
        id: frame.id,
        ok: true,
        data: { text: res.text, ...(res.images ? { images: res.images } : {}), ...(res.files ? { files: res.files } : {}) },
      }),
    (e) => link.send({ type: "result", id: frame.id, ok: false, error: toErrorShape(e) }),
  );
}

/** Tell the bridge what a call is doing now, a few times a second at most: the last words count. */
function teller(id: string, link: Link): (text: string) => void {
  let at = 0;
  let next = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const send = () => {
    at = Date.now();
    timer = undefined;
    if (live.has(id)) link.send({ type: "progress", id, text: next });
  };
  return (text) => {
    next = scrubSecrets(text);
    const wait = at + PROGRESS_EVERY_MS - Date.now();
    if (wait <= 0) send();
    else if (!timer) timer = setTimeout(send, wait);
  };
}

/** The bridge gave up on a call (timeout or the agent cancelled it). */
export function cancelCall(id: string): void {
  live.get(id)?.ctrl.abort(new HelmError("TIMEOUT", "The agent cancelled this call, or it took too long."));
}

/** Stop button / takeover: everything in flight ends now. */
export function abortAll(reason: HelmError): void {
  for (const c of live.values()) c.ctrl.abort(reason);
}

/** The user took a tab back: calls on it end now. */
export function abortTab(tabId: number, reason: HelmError): void {
  for (const c of live.values()) if (c.tabId === tabId) c.ctrl.abort(reason);
}

/** Calls in flight (tests and diagnostics). */
export function liveCalls(): number {
  return live.size;
}

export interface ExecOpts {
  id: string;
  session?: SessionInfo;
  /** activity id of the batch this call is a step of */
  parent?: string;
  /** the caller's signal (bridge call or parent batch) */
  signal?: AbortSignal;
  /** hears what the call is doing while it runs */
  progress?: (text: string) => void;
  /** batch steps run inside the batch's queue turn and default to its tab */
  tabId?: number;
}

interface Resolved {
  name: ToolName;
  def: ToolDef;
  spec: Spec<Record<string, unknown>>;
}

export async function execute(tool: string, rawArgs: Record<string, unknown>, opts: ExecOpts): Promise<HandlerResult> {
  const ctrl = new AbortController();
  const signal = ctrl.signal;
  const unlink = linkSignal(opts.signal, ctrl);
  const call: LiveCall = live.get(opts.id) ?? { ctrl };
  call.ctrl = ctrl;
  live.set(opts.id, call);

  const agent = opts.session?.label ?? DEFAULT_AGENT;
  const activity = record(tool, rawArgs, agent, opts);
  let phrase: Phrase | undefined;
  try {
    await Promise.all([store.ready, secretsReady, flowsReady, documentsReady]);
    const { name, def, spec } = resolve(tool);
    activity.tool = name;
    const args = validate(name, spec, rawArgs, opts.tabId);
    phrase = phraseFor(spec, args);
    store.updateActivity(activity.id, { summary: phrase.doing, args: spec.redact?.(args) ?? args });
    store.setRunning(opts.id, { summary: phrase.doing });
    guard();

    let tabId = -1;
    let url: string | undefined;
    if (scopeOf(spec, args) === "tab") {
      tabId = await resolveTab(spec, args, { agent, session: opts.session });
      call.tabId = tabId;
      // page-side paced work (natural typing) must stop too, not just the worker's wait for it
      signal.addEventListener("abort", () => void chrome.tabs.sendMessage(tabId, { helm: 1, op: "abort", args: {} }).catch(() => {}), {
        once: true,
      });
      const tab = await getTab(tabId);
      url = tab.url;
      store.updateActivity(activity.id, { tabId, url: tab.url });
      store.setRunning(opts.id, { tabId, url: tab.url });
    }

    let guardNote = "";
    let from = url;
    const needs = { deep: def.deep, caps: capsOf(spec, args), changes: changesOf(spec, def, args) };
    const runIt = async (): Promise<HandlerResult> => {
      if (tabId >= 0 && !spec.claim) await preflight(tabId, needs, opts.session, agent, signal);
      // an earlier call queued on this tab may have navigated it since this one was resolved
      if (tabId >= 0) url = (await chrome.tabs.get(tabId).catch(() => null))?.url ?? url;
      from = url;
      // Helm guard (when on) looks at the call against the page it acts on, as it is now
      guardNote = await guardCall(name, args, { tabId, url, agent, activity, signal });
      const out = await withEffects({ tool: name, tabId, agent, session: opts.session, url }, () =>
        spec.run(args, makeCtx(name, tabId, url, agent, activity, opts, signal)),
      );
      // the call may have navigated: the page it ended on is judged before its content goes back
      // (a call that closed its tab left no page to judge)
      const after = tabId >= 0 && !spec.claim ? await chrome.tabs.get(tabId).catch(() => null) : null;
      if (after) {
        url = after.url ?? url;
        await enforce({ moment: "after", tabId, url, session: opts.session?.id, agent, signal });
      }
      return out;
    };
    // batch steps already hold their tab's turn
    const work = tabId >= 0 && opts.parent === undefined ? queue.run(tabId, signal, runIt) : runIt();
    const raw = await raceSignal(work, signal);
    // a call that closed its tab or gave it back holds it no longer
    if (tabId >= 0 && store.peek(tabId)?.lease) renewLease(tabId, opts.session, agent);
    const res = await finishResult(raw, {
      tool: name,
      args,
      tabId,
      url,
      from,
      session: opts.session,
      parent: opts.parent,
      activityId: activity.id,
      agent,
      guardNote,
    });
    store.updateActivity(activity.id, {
      status: "ok",
      duration: Date.now() - activity.started,
      summary: res.summary ?? scrubSecrets(phrase.done),
      result: res.text.slice(0, ACTIVITY_RESULT_CHARS),
      ...(res.safeArgs !== undefined ? { args: res.safeArgs } : {}),
      hasImage: Boolean(res.images?.length),
    });
    return res;
  } catch (e) {
    takeActedOn(activity.id);
    if (e instanceof HelmError && e.code === "ELEMENT_NOT_FOUND" && call.tabId !== undefined)
      void chrome.tabs.get(call.tabId).then(
        (t) => forgetMiss(t, rawArgs.label),
        () => {},
      );
    const raw = signal.aborted ? toErrorShape(asHelmError(signal.reason)) : toErrorShape(e);
    // an error can quote what was typed or what the page shows: it gets the same scrub as a result
    const shape = { ...raw, message: scrubSecrets(raw.message), ...(raw.hint ? { hint: scrubSecrets(raw.hint) } : {}) };
    const cancelled = shape.code === "PAUSED" || signal.aborted;
    store.updateActivity(activity.id, {
      status: cancelled ? "cancelled" : "error",
      // the live summary may say "Waiting for you…"; a finished call must not read as still running
      ...(phrase ? { summary: unfinished(phrase, cancelled) } : {}),
      // only the page can say that a field is a password field, and this time it did not get to
      ...(activity.tool === "browser_type" ? { args: masked(rawArgs) } : {}),
      duration: Date.now() - activity.started,
      error: shape,
    });
    throw HelmError.from(shape);
  } finally {
    unlink();
    if (live.get(opts.id) === call) live.delete(opts.id);
    store.clearRunning(opts.id);
  }
}

// ───────── stages ─────────

/** The Activity entry comes first: a call is visible even if every later stage rejects it. */
function record(tool: string, rawArgs: Record<string, unknown>, agent: string, opts: ExecOpts): Activity {
  const activity: Activity = {
    id: crypto.randomUUID(),
    tool,
    summary: getTool(tool)?.title ?? tool,
    status: "running",
    started: Date.now(),
    agent,
    // until validation passes and the tool's own redaction applies, typed text and values are not shown
    args: masked(rawArgs),
    parent: opts.parent,
  };
  store.addActivity(activity);
  store.setRunning(opts.id, { id: opts.id, tool, summary: activity.summary, started: activity.started });
  return activity;
}

const PRIVATE_ARG = /^(text|value|values|secret|password|token|content|cookie|clipboard)$/i;

/** Raw call arguments as the Activity log may show them before validation: text-like values hidden. */
function masked(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args ?? {})) {
    if (PRIVATE_ARG.test(k) && v !== undefined && k !== "secret") out[k] = "•••";
    else if (typeof v === "string") out[k] = scrubSecrets(v);
    else out[k] = v;
  }
  return out;
}

function resolve(tool: string): Resolved {
  const def = getTool(tool);
  if (!def || !isToolName(tool)) throw new HelmError("INVALID_ARGS", `Unknown tool "${tool}".`);
  return { name: tool, def, spec: REGISTRY[tool] as unknown as Spec<Record<string, unknown>> };
}

function validate(name: ToolName, spec: Spec<Record<string, unknown>>, rawArgs: Record<string, unknown>, batchTab?: number) {
  const withTab =
    batchTab !== undefined && scopeOf(spec, rawArgs) === "tab" && rawArgs.tabId === undefined ? { ...rawArgs, tabId: batchTab } : rawArgs;
  const v = validateArgs(name, withTab);
  if (!v.ok) throw new HelmError("INVALID_ARGS", v.message);
  return v.args as Record<string, unknown>;
}

/** Stop and takeover win over everything. */
function guard(): void {
  if (store.takeover)
    throw new HelmError(
      "PAUSED",
      "The user has taken over the browser.",
      "The user is acting manually. Wait until they hand control back; your next call will include a fresh snapshot.",
    );
  if (store.paused) throw new HelmError("PAUSED", "Helm is paused by the user.");
}

async function resolveTab(
  spec: Spec<Record<string, unknown>>,
  args: Record<string, unknown>,
  by: Holder & { agent: string },
): Promise<number> {
  const tabId = typeof args.tabId === "number" ? args.tabId : (spec.tabOf?.(args) ?? (await defaultTab(by)));
  const tab = await getTab(tabId);
  // fail fast on a tab Helm may not drive, before waiting for its turn
  if (!spec.claim) await enforce({ moment: "resolve", tabId, url: tab.url, agent: by.agent });
  return tabId;
}

/** In the tab's turn, right before the handler: the page and its state may have changed while queued. */
async function preflight(
  tabId: number,
  needs: { deep: ToolDef["deep"]; caps: readonly Capability[]; changes: boolean },
  session: SessionInfo | undefined,
  agent: string,
  signal: AbortSignal,
): Promise<void> {
  const tab = await getTab(tabId);
  await enforce({ moment: "before", tabId, url: tab.url, ...needs, session: session?.id, agent, signal });
  renewLease(tabId, session, agent);
  const m = store.meta(tabId);
  if (!m.agent) m.agent = agent;
  // demo mode is for watching: the tab the agent works on comes forward
  if ((store.settings.followAgent || store.settings.mode === "demo") && !tab.active)
    await chrome.tabs.update(tabId, { active: true }).catch(() => {});
  store.changed();
  syncOverlays();
}

/** Keep the lease fresh at the start and end of every call, so a long call never lets it lapse. */
function renewLease(tabId: number, session: SessionInfo | undefined, agent?: string): void {
  const m = store.meta(tabId);
  m.lastUsed = Date.now();
  if (session) m.lease = { session: session.id, agent: agent ?? m.lease?.agent ?? DEFAULT_AGENT, at: Date.now() };
}

function makeCtx(
  tool: ToolName,
  tabId: number,
  url: string | undefined,
  agent: string,
  activity: Activity,
  opts: ExecOpts,
  signal: AbortSignal,
): Ctx {
  return {
    id: opts.id,
    tool,
    signal,
    tabId,
    url,
    agent,
    session: opts.session,
    activityId: activity.id,
    batch: opts.parent !== undefined,
    summary: (s) => {
      store.updateActivity(activity.id, { summary: s });
      store.setRunning(opts.id, { summary: s });
      opts.progress?.(s);
    },
    run: (t, a) => {
      if (signal.aborted) return Promise.reject(asHelmError(signal.reason));
      return execute(t, a, {
        id: crypto.randomUUID(),
        session: opts.session,
        parent: activity.id,
        signal,
        tabId: tabId >= 0 ? tabId : undefined,
      });
    },
  };
}

// ───────── helpers ─────────

/** Abort `ctrl` when `parent` aborts; returns a function that drops the link. */
function linkSignal(parent: AbortSignal | undefined, ctrl: AbortController): () => void {
  if (!parent) return () => {};
  if (parent.aborted) {
    ctrl.abort(parent.reason);
    return () => {};
  }
  const on = () => ctrl.abort(parent.reason);
  parent.addEventListener("abort", on, { once: true });
  return () => parent.removeEventListener("abort", on);
}

/** "Clicking e3" becomes "Tried clicking e3", or "Stopped while clicking e3" when the user stopped it. */
export function unfinished(phrase: Phrase, cancelled: boolean): string {
  const doing = phrase.doing.charAt(0).toLowerCase() + phrase.doing.slice(1);
  return cancelled ? `Stopped while ${doing}` : `Tried ${doing}`;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
