import { FLOW_LIMITS, FLOW_TOOLS, formatError, HelmError, toErrorShape, truncate } from "@helm/shared";
import type { Flow, FlowPauseView, FlowRecordingView, FlowStep } from "../../common/types.ts";
import { originOf, store } from "../core/store.ts";

/**
 * Flows: recorded steps that Helm replays by itself, so repeated work costs the agent one call
 * instead of one call per step. Steps are stored by label (refs do not survive a reload), typed
 * passwords become {{placeholders}}, and a flow can hand a step to whoever runs it: the agent, or
 * the user when it runs from the panel. Replayed steps run through the executor like any call, so
 * each one is in Activity and Stop ends the run.
 */

type ActStep = Extract<FlowStep, { tool: string }>;
type Target = { role: string; name: string };
const TOOLS = new Set<string>(FLOW_TOOLS);
/** Arguments that describe one call, not the step: dropped when a step is saved. */
const TRANSIENT = new Set(["tabId", "snapshot", "pace", "ref", "frameId"]);

interface Recording {
  tabId: number;
  by: "agent" | "you";
  /** whose steps are recorded: a session id, or "panel" for the user */
  owner: string;
  name?: string;
  description?: string;
  start?: string;
  site: string;
  steps: FlowStep[];
}

interface PausedRun {
  run: string;
  flow: string;
  tabId: number;
  next: number;
  vars: Record<string, string>;
  owner: string;
  failed?: string;
}

let flows: Flow[] = [];
let recordings: Recording[] = [];
let paused: PausedRun[] = [];
/** The last steps each tab did, for "save the last N". */
const recent = new Map<number, ActStep[]>();
/** Activity ids of flow runs in progress: their steps are replays, not new steps to learn. */
const replaying = new Set<string>();
/** Tabs and sites already told about their flows, and sessions already offered to save one. */
const hinted = new Set<string>();
/** Steps per session and site since the last save, for the one-time "save these as a flow" tip. */
const streak = new Map<string, number>();
const TIP_AFTER = 6;

export const flowsReady: Promise<void> = Promise.all([
  chrome.storage.local.get("flows").then((s) => {
    if (Array.isArray(s.flows)) flows = s.flows as Flow[];
  }),
  chrome.storage.session.get(["flowRec", "flowPaused"]).then((s) => {
    if (Array.isArray(s.flowRec)) recordings = s.flowRec as Recording[];
    if (Array.isArray(s.flowPaused)) paused = s.flowPaused as PausedRun[];
  }),
])
  .then(() => publish())
  .catch(() => {});

const saveFlows = () => chrome.storage.local.set({ flows }).catch(() => {});
const saveSession = () => chrome.storage.session.set({ flowRec: recordings, flowPaused: paused }).catch(() => {});

/** Mirror what the panel shows into the store. */
function publish(): void {
  const rec = recordings.find((r) => r.owner === "panel") ?? recordings[0];
  store.flowRecording = rec
    ? ({ tabId: rec.tabId, by: rec.by, name: rec.name, says: rec.steps.map(sayOf) } satisfies FlowRecordingView)
    : null;
  store.flowPaused = paused.map((p): FlowPauseView => {
    const f = find(p.flow);
    // a hand-off pause resumes after the hand-off, but the card is about the hand-off itself
    const prev = f && !p.failed && p.next > 0 ? f.steps[p.next - 1] : undefined;
    const at = prev && "hand" in prev ? p.next - 1 : p.next;
    const s = f?.steps[at];
    return {
      run: p.run,
      flow: p.flow,
      tabId: p.tabId,
      step: at + 1,
      of: f?.steps.length ?? 0,
      say: s ? ("hand" in s ? s.hand : s.say) : "",
      ...(p.failed ? { failed: p.failed } : {}),
      mine: p.owner === "panel",
    };
  });
  store.changed();
}

const sayOf = (s: FlowStep) => ("hand" in s ? `Hand-off: ${s.hand}` : s.say);
const find = (name: string) => flows.find((f) => f.name.toLowerCase() === name.trim().toLowerCase());
const need = (name: string | undefined): Flow => {
  const f = name ? find(name) : undefined;
  if (!f)
    throw new HelmError(
      "INVALID_ARGS",
      name ? `There is no flow named "${name}".` : "Name the flow.",
      flows.length
        ? `Saved flows: ${flows.map((x) => `"${x.name}"`).join(", ")}.`
        : "Record one with browser_flow record, or save your last steps with browser_flow save.",
    );
  return f;
};

export function listFlows(): Flow[] {
  return flows;
}

// ───────── learning steps ─────────

/** Turn a successful call into a replayable step, or null when it cannot be replayed safely. */
export function toStep(tool: string, args: Record<string, unknown>, safeArgs: unknown, target?: Target): ActStep | null {
  if (!TOOLS.has(tool)) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) if (!TRANSIENT.has(k) && v !== undefined) out[k] = v;
  if (args.ref !== undefined) {
    // a ref names an element of one snapshot only; the label the page gave it is what can be found again
    if (!target?.name) return null;
    out.label = target.name;
  }
  const label = typeof out.label === "string" ? out.label : target?.name;
  if (tool === "browser_type") {
    const hidden = (safeArgs as { text?: unknown } | undefined)?.text === "•••";
    if (hidden) out.text = `{{${slug(label || "password")}}}`;
  }
  return { tool, args: out, say: describeStep(tool, out, label) };
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 30) || "value";

/** "pro", or "red", "blue": the options a select step picks, as a person would write them. */
function chosen(v: unknown): string {
  const list = (Array.isArray(v) ? v : [v])
    .filter((x) => x !== undefined && x !== null && x !== "")
    .map((x) => `"${truncate(String(x), 30)}"`);
  return list.length ? list.join(", ") : '""';
}

function describeStep(tool: string, a: Record<string, unknown>, label?: string): string {
  const what = label ? `"${truncate(label, 40)}"` : typeof a.selector === "string" ? truncate(a.selector, 40) : "";
  switch (tool) {
    case "browser_navigate":
      return `Go to ${truncate(String(a.url ?? ""), 60)}`;
    case "browser_click":
      return `Click ${what}`;
    case "browser_type":
      return typeof a.secret === "string" ? `Type the secret "${a.secret}" into ${what}` : `Type ${quoteText(a.text)} into ${what}`;
    case "browser_select":
      return `Choose ${chosen(a.values ?? a.value)} in ${what}`;
    case "browser_press":
      return `Press ${String(a.keys ?? a.key ?? "")}`;
    case "browser_scroll":
      return `Scroll ${String(a.to ?? a.direction ?? "")}`.trim();
    case "browser_hover":
      return `Hover ${what}`;
    case "browser_wait_for":
      return `Wait for ${truncate(String(a.text ?? a.selector ?? a.url ?? "the page"), 40)}`;
    case "browser_expect":
      return "Check the page";
    default:
      return tool.replace(/^browser_/, "");
  }
}

const quoteText = (t: unknown) => {
  const s = String(t ?? "");
  return /^\{\{.*\}\}$/.test(s) ? s : `"${truncate(s, 30)}"`;
};

/**
 * Called by the executor after every successful call. Keeps the tab's recent steps, adds the step
 * to a recording in progress, and returns a one-time tip when the agent keeps doing steps that a
 * flow could replay.
 */
export function observe(
  tool: string,
  args: Record<string, unknown>,
  safeArgs: unknown,
  c: { tabId: number; url?: string; owner: string; parent?: string; target?: Target },
): string {
  if (c.tabId < 0 || (c.parent && replaying.has(c.parent))) return "";
  const step = toStep(tool, args, safeArgs, c.target);
  if (!step) return "";
  const list = recent.get(c.tabId) ?? [];
  list.push(step);
  if (list.length > FLOW_LIMITS.recent) list.shift();
  recent.set(c.tabId, list);
  const rec = recordings.find((r) => r.tabId === c.tabId && (r.owner === c.owner || r.by === "you"));
  if (rec && rec.by === "agent") {
    if (rec.steps.length < FLOW_LIMITS.steps) rec.steps.push(step);
    void saveSession();
    publish();
    return "";
  }
  if (rec || c.parent) return "";
  const site = originOf(c.url);
  if (!site) return "";
  const key = `${c.owner}|${site}`;
  const n = (streak.get(key) ?? 0) + 1;
  streak.set(key, n);
  if (n < TIP_AFTER || hinted.has(`tip|${key}`)) return "";
  hinted.add(`tip|${key}`);
  return `Tip: if this is work you will repeat, browser_flow {action:"save", name:"<a name>", last:${Math.min(n, FLOW_LIMITS.recent)}} keeps these steps as a flow that replays without you.`;
}

/** The first result on a site with saved flows names them, once per tab. */
export function flowHint(tabId: number, url: string | undefined): string {
  const site = originOf(url);
  if (!site) return "";
  const here = flows.filter((f) => f.site === site);
  if (!here.length || hinted.has(`${tabId}|${site}`)) return "";
  hinted.add(`${tabId}|${site}`);
  const names = here
    .slice(0, 6)
    .map((f) => `"${f.name}" (${f.steps.length} steps${f.description ? `: ${truncate(f.description, 60)}` : ""})`);
  return `Saved flows for this site, replayed without spending tokens: ${names.join(", ")}. Run one with browser_flow {action:"run", name}.`;
}

/** The user's own clicks and typing while they record from the panel. */
export function onUserStep(
  tabId: number,
  s: { kind: string; role?: string; name?: string; value?: string; sensitive?: boolean; key?: string },
): void {
  const rec = recordings.find((r) => r.tabId === tabId && r.by === "you");
  if (!rec || rec.steps.length >= FLOW_LIMITS.steps || (!s.name && s.kind !== "press")) return;
  const label = (s.name ?? "").slice(0, 120);
  let step: ActStep | null = null;
  if (s.kind === "click") step = { tool: "browser_click", args: { label }, say: `Click "${truncate(label, 40)}"` };
  else if (s.kind === "type") {
    const text = s.sensitive ? `{{${slug(label || "password")}}}` : (s.value ?? "").slice(0, 2000);
    // typing into the same field again replaces the earlier step: the field ends with the last value
    const last = rec.steps.at(-1);
    if (last && "tool" in last && last.tool === "browser_type" && last.args.label === label) rec.steps.pop();
    step = { tool: "browser_type", args: { label, text }, say: describeStep("browser_type", { text }, label) };
  } else if (s.kind === "select")
    step = {
      tool: "browser_select",
      args: { label, values: [s.value ?? ""] },
      say: `Choose "${truncate(s.value ?? "", 30)}" in "${truncate(label, 40)}"`,
    };
  else if (s.kind === "press" && s.key) step = { tool: "browser_press", args: { keys: s.key }, say: `Press ${s.key}` };
  if (!step) return;
  rec.steps.push(step);
  void saveSession();
  publish();
}

/** The user typed an address or reloaded in a tab being recorded. */
export function onUserNavigate(tabId: number, url: string): void {
  const rec = recordings.find((r) => r.tabId === tabId && r.by === "you");
  if (!rec || !/^https?:/.test(url)) return;
  if (!rec.steps.length) {
    rec.start = url;
    return;
  }
  rec.steps.push({ tool: "browser_navigate", args: { url }, say: `Go to ${truncate(url, 60)}` });
  void saveSession();
  publish();
}

// ───────── recording ─────────

export async function startRecording(
  tabId: number,
  by: "agent" | "you",
  owner: string,
  name?: string,
  description?: string,
): Promise<string> {
  await flowsReady;
  const tab = await chrome.tabs.get(tabId);
  const site = originOf(tab.url);
  if (!site) throw new HelmError("UNSUPPORTED", "Only http(s) pages can be recorded.");
  recordings = recordings.filter((r) => r.tabId !== tabId && r.owner !== owner);
  recordings.push({ tabId, by, owner, name, description, start: tab.url, site, steps: [] });
  await saveSession();
  publish();
  return site;
}

export function addHandStep(owner: string, say: string): void {
  const rec = recordings.find((r) => r.owner === owner);
  if (!rec) throw new HelmError("INVALID_ARGS", "Nothing is being recorded.");
  const hand = say.trim().slice(0, FLOW_LIMITS.handChars);
  if (!hand) throw new HelmError("INVALID_ARGS", "Say what the hand-off step is.");
  rec.steps.push({ hand });
  void saveSession();
  publish();
}

export async function stopRecording(owner: string, name?: string, description?: string): Promise<Flow | null> {
  const rec = recordings.find((r) => r.owner === owner);
  recordings = recordings.filter((r) => r !== rec);
  await saveSession();
  publish();
  if (!rec?.steps.length) return null;
  return save({
    name: name ?? rec.name ?? `Flow ${flows.length + 1}`,
    description: description ?? rec.description,
    site: rec.site,
    start: rec.start,
    steps: rec.steps,
    by: rec.by,
  });
}

export function isRecording(tabId: number): boolean {
  return recordings.some((r) => r.tabId === tabId);
}

/** Save the last N steps a tab did, with hand-off steps inserted where the agent says. */
export async function saveLast(
  tabId: number,
  url: string | undefined,
  name: string,
  last: number,
  hands: { after: number; say: string }[] = [],
  description?: string,
): Promise<Flow> {
  const site = originOf(url);
  if (!site) throw new HelmError("UNSUPPORTED", "Flows are saved for http(s) sites.");
  const steps: FlowStep[] = (recent.get(tabId) ?? []).slice(-last);
  if (!steps.length)
    throw new HelmError(
      "INVALID_ARGS",
      "This tab has no steps to save yet.",
      "Do the steps first, or record them with browser_flow record.",
    );
  for (const h of [...hands].sort((a, b) => b.after - a.after)) steps.splice(Math.min(h.after, steps.length), 0, { hand: h.say });
  return save({ name, description, site, steps, by: "agent" });
}

async function save(f: Pick<Flow, "name" | "site" | "steps" | "by"> & { start?: string; description?: string }): Promise<Flow> {
  await flowsReady;
  const name = f.name.trim().slice(0, FLOW_LIMITS.nameChars);
  if (!name) throw new HelmError("INVALID_ARGS", "Name the flow.");
  const steps = f.steps.slice(0, FLOW_LIMITS.steps);
  const now = Date.now();
  const old = find(name);
  const flow: Flow = {
    name,
    ...(f.description ? { description: f.description.slice(0, 200) } : {}),
    site: f.site,
    ...(f.start ? { start: f.start } : {}),
    steps,
    vars: varsOf(steps),
    by: f.by,
    created: old?.created ?? now,
    updated: now,
    runs: old?.runs ?? 0,
    fails: old?.fails ?? 0,
  };
  flows = [flow, ...flows.filter((x) => x !== old)];
  if (flows.length > FLOW_LIMITS.flows) flows.length = FLOW_LIMITS.flows;
  await saveFlows();
  store.changed();
  return flow;
}

function varsOf(steps: FlowStep[]): string[] {
  const out = new Set<string>();
  for (const s of steps)
    if ("tool" in s) for (const m of JSON.stringify(s.args).matchAll(/\{\{([\w.-]{1,40})\}\}/g)) out.add(m[1] as string);
  return [...out];
}

export async function deleteFlow(name: string): Promise<boolean> {
  await flowsReady;
  const f = find(name);
  if (!f) return false;
  flows = flows.filter((x) => x !== f);
  await saveFlows();
  store.changed();
  return true;
}

export function showFlow(name: string): string {
  const f = need(name);
  const lines = f.steps.map((s, i) => `${i + 1}. ${sayOf(s)}`);
  return [
    `"${f.name}" on ${f.site}${f.description ? `: ${f.description}` : ""}`,
    `${f.steps.length} steps, run ${f.runs} times${f.fails ? ` (${f.fails} stopped early)` : ""}${f.vars.length ? `; needs vars ${f.vars.join(", ")}` : ""}.`,
    ...lines,
  ].join("\n");
}

// ───────── running ─────────

export interface RunCtx {
  tabId: number;
  url?: string;
  activityId: string;
  signal: AbortSignal;
  owner: string;
  run(tool: string, args: Record<string, unknown>): Promise<{ text: string; summary?: string }>;
  summary(s: string): void;
}

function fill(v: unknown, vars: Record<string, string>, missing: Set<string>): unknown {
  if (typeof v === "string")
    return v.replace(/\{\{([\w.-]{1,40})\}\}/g, (m, k: string) => {
      if (vars[k] !== undefined) return vars[k];
      missing.add(k);
      return m;
    });
  if (Array.isArray(v)) return v.map((x) => fill(x, vars, missing));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, vars, missing)]));
  return v;
}

/** Replay a flow from step `from`. Returns a short report; pauses (and says how to go on) at hand-offs and failures. */
export async function runFlow(
  name: string,
  c: RunCtx,
  vars: Record<string, string> = {},
  from = 0,
  runId?: string,
): Promise<{ text: string; done: boolean }> {
  await flowsReady;
  const f = need(name);
  const missing = new Set<string>(f.vars.filter((v) => vars[v] === undefined));
  if (missing.size)
    throw new HelmError(
      "INVALID_ARGS",
      `Flow "${f.name}" needs values for ${[...missing].map((m) => `{{${m}}}`).join(", ")}.`,
      "Pass them in vars. For a password, ask the user to save it as a secret and change that step to type the secret.",
    );
  const run = runId ?? `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const lines: string[] = [];
  replaying.add(c.activityId);
  try {
    // a flow that starts on another page goes there first
    if (from === 0 && f.start && originOf(c.url) !== f.site) {
      await c.run("browser_navigate", { url: f.start, snapshot: false });
      lines.push(`Opened ${truncate(f.start, 60)}`);
    }
    for (let i = from; i < f.steps.length; i++) {
      const step = f.steps[i] as FlowStep;
      c.summary(`Flow "${truncate(f.name, 24)}" ${i + 1}/${f.steps.length}: ${truncate(sayOf(step), 40)}`);
      if ("hand" in step) {
        pause({ run, flow: f.name, tabId: c.tabId, next: i + 1, vars, owner: c.owner });
        return {
          done: false,
          text: `${lines.join("\n")}${lines.length ? "\n" : ""}${i + 1}. Your part: ${step.hand}\nPaused at step ${i + 1} of ${f.steps.length} (run ${run}). Do this part, then call browser_flow {action:"resume", run:"${run}"}.`,
        };
      }
      const missingNow = new Set<string>();
      const args = fill(step.args, vars, missingNow) as Record<string, unknown>;
      try {
        await c.run(step.tool, { snapshot: false, ...args });
        lines.push(`${i + 1}. ✓ ${step.say}`);
      } catch (e) {
        if (c.signal.aborted) throw e;
        const shape = toErrorShape(e);
        pause({ run, flow: f.name, tabId: c.tabId, next: i, vars, owner: c.owner, failed: shape.message });
        f.fails++;
        f.lastRun = Date.now();
        f.lastOk = false;
        void saveFlows();
        throw new HelmError(
          shape.code,
          `${lines.join("\n")}${lines.length ? "\n" : ""}${i + 1}. ✗ ${step.say}: ${formatError(shape).replace(/\n/g, " ")}\nFlow "${f.name}" paused at step ${i + 1} of ${f.steps.length} (run ${run}).`,
          `Fix it and go on: browser_flow {action:"resume", run:"${run}"} retries the step, skip:true skips it, replace:{tool,args} runs a corrected step and saves it into the flow.`,
        );
      }
    }
    unpause(run);
    f.runs++;
    f.lastRun = Date.now();
    f.lastOk = true;
    void saveFlows();
    store.changed();
    return { done: true, text: `${lines.join("\n")}\nFlow "${f.name}" done: ${f.steps.length} steps.` };
  } finally {
    replaying.delete(c.activityId);
  }
}

function pause(p: PausedRun): void {
  paused = [...paused.filter((x) => x.run !== p.run), p].slice(-10);
  void saveSession();
  publish();
}

function unpause(run: string): void {
  if (!paused.some((p) => p.run === run)) return;
  paused = paused.filter((p) => p.run !== run);
  void saveSession();
  publish();
}

export function pausedRun(run: string | undefined): PausedRun {
  const p = paused.find((x) => x.run === run) ?? (run ? undefined : paused.at(-1));
  if (!p)
    throw new HelmError("INVALID_ARGS", run ? `There is no paused run ${run}.` : "No flow is paused.", "Start one with browser_flow run.");
  return p;
}

export function cancelRun(run: string): void {
  unpause(run);
}

/** Go on with a paused run: retry, skip, or replace the step it stopped at (saved into the flow). */
export async function resumeFlow(
  p: PausedRun,
  c: RunCtx,
  o: { skip?: boolean; replace?: { tool: string; args: Record<string, unknown> } },
): Promise<{ text: string; done: boolean }> {
  const f = need(p.flow);
  let next = p.next;
  if (o.replace && p.failed) {
    const step = toStep(o.replace.tool, o.replace.args, undefined);
    if (!step)
      throw new HelmError(
        "INVALID_ARGS",
        "That step cannot be saved into a flow.",
        `Use one of ${FLOW_TOOLS.join(", ")}, with label or selector, not ref.`,
      );
    f.steps[next] = step;
    f.vars = varsOf(f.steps);
    f.updated = Date.now();
    await saveFlows();
  } else if (o.skip) next++;
  return runFlow(f.name, c, p.vars, next, p.run);
}

export function forgetFlowTab(tabId: number): void {
  recent.delete(tabId);
  const before = recordings.length + paused.length;
  recordings = recordings.filter((r) => r.tabId !== tabId);
  paused = paused.filter((p) => p.tabId !== tabId);
  if (recordings.length + paused.length !== before) {
    void saveSession();
    publish();
  }
}
