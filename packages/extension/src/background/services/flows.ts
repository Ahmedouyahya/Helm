import { FLOW_LIMITS, FLOW_TOOLS, formatError, HelmError, pageKey, toErrorShape, truncate } from "@helm/shared";
import type { Flow, FlowPauseView, FlowRecordingView, FlowStep } from "../../common/types.ts";
import type { Target } from "../../content/dom.ts";
import { sessionReady } from "../core/carry.ts";
import { originOf, store } from "../core/store.ts";
import { frameWith } from "./await.ts";

/**
 * Flows: recorded steps that Helm replays by itself, so repeated work costs the agent one call
 * instead of one call per step. Steps are stored by what the page calls things (refs do not survive a
 * reload), with the row or card they are in when several are called the same, so a replay acts on the
 * same thing or on nothing. Typed passwords become {{placeholders}}, and a flow can hand a step to
 * whoever runs it: the agent, or the user when it runs from the panel. Replayed steps run through the executor like any call, so
 * each one is in Activity and Stop ends the run.
 */

type ActStep = Extract<FlowStep, { tool: string }>;
/** A value a step read from the page (browser_read with `as`). */
interface ReadValue {
  name: string;
  value: string;
}
const TOOLS = new Set<string>(FLOW_TOOLS);
/** Arguments that describe one call, not the step: dropped when a step is saved. */
const TRANSIENT = new Set(["tabId", "snapshot", "pace", "ref", "frameId", "x", "y"]);
/** Tools that change a page in a way a flow cannot repeat: a recording says so instead of leaving a silent gap. */
const LOST = new Set(["browser_eval", "browser_drag", "browser_cdp", "browser_storage", "browser_cookies", "browser_inject"]);
/** How long a replay looks for the next thing to act on, and for one that is not always there. */
const STEP_WAIT_MS = 8_000;
const OPTIONAL_WAIT_MS = 1_200;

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
  /** the recorded tab, then the ones its steps opened */
  tabs: number[];
  lost: string[];
}

/** What is left of a run over a list of values. */
interface Rest {
  sets: Record<string, string>[];
  done: number;
  total: number;
}

interface PausedRun {
  run: string;
  flow: string;
  /** the tab the run is in now */
  tabId: number;
  tabs: number[];
  rest?: Rest;
  next: number;
  vars: Record<string, string>;
  owner: string;
  failed?: string;
}

let flows: Flow[] = [];
let recordings: Recording[] = [];
let paused: PausedRun[] = [];
/** The last steps each tab did and the page each was done on, for "save the last N". */
const recent = new Map<number, { step: ActStep; url: string; value?: ReadValue }[]>();
/** What recordings read from pages so far, by owner. In memory only: it is page text. */
const readSoFar = new Map<string, Record<string, string>>();
/** The tabs of the runs in progress; a tab a step opens joins its opener's run. */
const running = new Map<string, number[]>();
/** What the replayed step of a run turned out to be, for a corrected step that is to be kept. */
const replayed = new Map<string, ActStep | null>();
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
  sessionReady
    .then(() => chrome.storage.session.get(["flowRec", "flowPaused"]))
    .then((s) => {
      // a build from before tabs were followed kept neither list
      if (Array.isArray(s.flowRec))
        recordings = (s.flowRec as Recording[]).map((r) => ({ ...r, tabs: r.tabs ?? [r.tabId], lost: r.lost ?? [] }));
      if (Array.isArray(s.flowPaused)) paused = (s.flowPaused as PausedRun[]).map((p) => ({ ...p, tabs: p.tabs ?? [p.tabId] }));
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
    ? ({
        tabId: rec.tabId,
        by: rec.by,
        name: rec.name,
        says: rec.steps.map(sayOf),
        full: isFull(rec),
        lost: rec.lost,
      } satisfies FlowRecordingView)
    : null;
  store.flowTabs = new Set([...recordings, ...paused].flatMap((r) => r.tabs));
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

const sayOf = (s: FlowStep) =>
  "hand" in s ? `Hand-off: ${s.hand}` : `${s.say}${s.tab ? " (in the new tab)" : ""}${s.optional ? " (if it is there)" : ""}`;
const isFull = (r: Recording) => r.steps.length >= FLOW_LIMITS.steps;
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
  if (!TOOLS.has(tool) || !repeats(tool, args)) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) if (!TRANSIENT.has(k) && v !== undefined) out[k] = v;
  // a box to scroll, or an assertion about an element, named by a ref: nothing to find it by later
  if (
    out.container !== undefined ||
    JSON.stringify(out.assertions ?? "").includes('"ref"') ||
    /^e\d+(@\d+)?$/.test(String(out.within ?? ""))
  )
    return null;
  const place = target && target.role !== "key" ? target : undefined;
  if (args.ref !== undefined || (args.x !== undefined && !out.label && !out.selector)) {
    // a ref or a point names an element of one moment only; what the page calls it can be found again
    const label = place?.label ?? place?.name;
    if (label) out.label = label;
    if (label && place?.near) out.near = place.near;
    else if (place?.selector) {
      delete out.label;
      out.selector = place.selector;
    }
    if (!out.label && !out.selector) return null;
  } else if (out.label && !out.near && place?.near) out.near = place.near;
  const label = typeof out.label === "string" ? out.label : place?.name || undefined;
  if (tool === "browser_type") {
    const hidden = (safeArgs as { text?: unknown } | undefined)?.text === "•••";
    if (hidden) out.text = `{{${slug(label || "password")}}}`;
  }
  return { tool, args: out, say: describeStep(tool, out, label) };
}

/** Reading for the agent's own eyes is no step of a flow; reading a value for the next steps is. */
const repeats = (tool: string, args: Record<string, unknown>) => tool !== "browser_read" || typeof args.as === "string";

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Where a step used something an earlier step read, it gets the {{name}}: the next run reads another value. A very
 * short value (a count, a letter) turns up by chance too, so it only counts as all of what was typed or chosen.
 */
function withRead(step: ActStep, known: Record<string, string>): ActStep {
  const names = Object.entries(known).sort((a, b) => b[1].length - a[1].length);
  if (!names.length) return step;
  const swap = (v: unknown, whole: boolean): unknown => {
    if (typeof v === "string")
      return names.reduce((s, [name, value]) => {
        if (value.length < 3) return whole && s === value ? `{{${name}}}` : s;
        return s.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped(value)}(?![\\p{L}\\p{N}])`, "gu"), () => `{{${name}}}`);
      }, v);
    if (Array.isArray(v)) return v.map((x) => swap(x, whole));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x, whole)]));
    return v;
  };
  const args = Object.fromEntries(
    Object.entries(step.args).map(([k, v]) => [k, k === "as" || k === "match" ? v : swap(v, k === "text" || k === "values")]),
  );
  if (JSON.stringify(args) === JSON.stringify(step.args)) return step;
  return { ...step, args, say: describeStep(step.tool, args, labelOf(args)) };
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
  const near = typeof a.near === "string" ? ` near "${truncate(a.near, 30)}"` : "";
  const what = label ? `"${truncate(label, 40)}"${near}` : typeof a.selector === "string" ? truncate(a.selector, 40) : "";
  switch (tool) {
    case "browser_navigate":
      return `Go to ${truncate(String(a.url ?? ""), 60)}`;
    case "browser_click":
      return `Click ${what}`;
    case "browser_type":
      return typeof a.secret === "string"
        ? `Type the secret "${a.secret}" into ${what}`
        : `Type ${quoteText(a.text)} into ${what}${a.submit ? " and press Enter" : ""}`;
    case "browser_select":
      return `Choose ${chosen(a.values ?? a.value)} in ${what}`;
    case "browser_press":
      return `Press ${String(a.key ?? "")}${what ? ` in ${what}` : ""}`;
    case "browser_scroll":
      return `Scroll ${a.to || a.direction || !what ? String(a.to ?? a.direction ?? "down") : `to ${what}`}`;
    case "browser_focus":
      return `Focus ${what}`;
    case "browser_history":
      return a.action === "reload" ? "Reload the page" : `Go ${String(a.action ?? "back")}`;
    case "browser_hover":
      return `Hover ${what}`;
    case "browser_wait_for":
      return `Wait for ${truncate(String(a.text ?? a.label ?? a.selector ?? a.url ?? (a.textGone ? `"${a.textGone}" to go` : "the page")), 40)}`;
    case "browser_read":
      return `Read {{${String(a.as)}}} from ${what || "the page"}`;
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
 * flow could replay. `from` is the page the step was done on, `url` the one it ended on.
 */
export function observe(
  tool: string,
  args: Record<string, unknown>,
  safeArgs: unknown,
  c: { tabId: number; url?: string; from?: string; owner: string; parent?: string; target?: Target; value?: ReadValue },
): string {
  if (c.tabId < 0) return "";
  const step = asHandOff(tool, args, c.target) ?? toStep(tool, args, safeArgs, c.target);
  if (c.parent && replaying.has(c.parent)) {
    replayed.set(c.parent, step && "tool" in step ? step : null);
    return "";
  }
  const rec = recordings.find((r) => r.tabs.includes(c.tabId) && r.owner === c.owner && r.by === "agent");
  if (rec) {
    const known = readSoFar.get(rec.owner) ?? {};
    if (step && !isFull(rec)) rec.steps.push("tool" in step ? inTab(withRead(step, known), rec.tabs.indexOf(c.tabId)) : step);
    else if (!step && (LOST.has(tool) || (TOOLS.has(tool) && repeats(tool, args)))) rec.lost.push(tool);
    else if (!step) return "";
    if (c.value) readSoFar.set(rec.owner, { ...known, [c.value.name]: c.value.value });
    void saveSession();
    publish();
  }
  if (!step || !("tool" in step)) return "";
  const list = recent.get(c.tabId) ?? [];
  list.push({ step, url: c.from ?? c.url ?? "", ...(c.value ? { value: c.value } : {}) });
  if (list.length > FLOW_LIMITS.recent) list.shift();
  recent.set(c.tabId, list);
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

const inTab = (s: ActStep, i: number): ActStep => (i > 0 ? { ...s, tab: i } : s);

/** Files come from outside the browser, so a replay asks for them instead of repeating the upload. */
function asHandOff(tool: string, args: Record<string, unknown>, target?: Target): { hand: string } | null {
  if (tool !== "browser_upload") return null;
  const names = ((args.files as { name?: string }[] | undefined) ?? []).map((f) => f.name).filter(Boolean);
  const where = target?.label ?? target?.name ?? args.label ?? args.selector ?? "the upload field";
  return { hand: `Attach ${names.length ? truncate(names.join(", "), 120) : "the file"} to "${truncate(String(where), 60)}"` };
}

/** A tab opened by a recorded or running tab: the steps in it belong to the same flow. */
export function onTabOpened(tabId: number, opener: number | undefined): void {
  if (opener === undefined) return;
  const rec = recordings.find((r) => r.tabs.includes(opener));
  if (rec && !rec.tabs.includes(tabId)) {
    rec.tabs.push(tabId);
    void saveSession();
    publish();
  }
  for (const tabs of running.values()) if (tabs.includes(opener) && !tabs.includes(tabId)) tabs.push(tabId);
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

/** What the page reports of the user's own clicks and typing (content/record.ts). */
export interface UserStep extends Partial<Target> {
  kind: string;
  value?: string;
  values?: string[];
  sensitive?: boolean;
  key?: string;
}

/** The user's own clicks and typing while they record from the panel. */
export function onUserStep(tabId: number, s: UserStep): void {
  const rec = recordings.find((r) => r.tabs.includes(tabId) && r.by === "you");
  if (!rec) return;
  const target: Target = { role: s.role ?? "", name: s.name ?? "", label: s.label, near: s.near, selector: s.selector };
  const act = (tool: string, args: Record<string, unknown>, safe?: unknown) => toStep(tool, { ref: "e0", ...args }, safe, target);
  const last = rec.steps.at(-1);
  const same = (step: ActStep) =>
    last &&
    "tool" in last &&
    last.tool === step.tool &&
    (last.tab ?? 0) === Math.max(0, rec.tabs.indexOf(tabId)) &&
    (["label", "near", "selector"] as const).every((k) => last.args[k] === step.args[k]);
  let step: FlowStep | null = null;
  if (s.kind === "click") step = act("browser_click", {});
  else if (s.kind === "file") step = { hand: `Attach the file to "${truncate(target.label ?? target.name ?? "the upload field", 60)}"` };
  else if (s.kind === "type") {
    step = act("browser_type", { text: s.sensitive ? "" : (s.value ?? "").slice(0, 2000) }, s.sensitive ? { text: "•••" } : undefined);
    // typing into the same field again replaces the earlier step: the field ends with the last value
    if (step && same(step as ActStep)) rec.steps.pop();
  } else if (s.kind === "select") step = act("browser_select", { values: s.values ?? [s.value ?? ""] });
  else if (s.kind === "press" && s.key) {
    // Enter after typing into a field belongs to the typing: it goes to that field, whatever has the focus then
    if (s.key === "Enter" && last && "tool" in last && last.tool === "browser_type" && !last.args.submit) {
      const typed = act("browser_type", {});
      if (typed && same(typed)) {
        rec.steps.pop();
        const args = { ...last.args, submit: true };
        step = { ...last, args, say: `${last.say} and press Enter` };
      }
    }
    step ??= target.name || target.selector ? act("browser_press", { key: s.key }) : null;
    step ??= { tool: "browser_press", args: { key: s.key }, say: `Press ${s.key}` };
  }
  if (!step) return;
  if (!isFull(rec)) rec.steps.push("tool" in step ? inTab(step, rec.tabs.indexOf(tabId)) : step);
  void saveSession();
  publish();
}

/** The user typed an address, or went back or forward, in a tab being recorded. */
export function onUserNavigate(tabId: number, url: string): void {
  const rec = recordings.find((r) => r.tabs.includes(tabId) && r.by === "you");
  const site = originOf(url);
  if (!rec || !site) return;
  if (!rec.steps.length) {
    rec.start = url;
    rec.site = site;
  } else if (!isFull(rec))
    rec.steps.push(inTab({ tool: "browser_navigate", args: { url }, say: `Go to ${truncate(url, 60)}` }, rec.tabs.indexOf(tabId)));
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
  const other = recordings.find((r) => r.tabs.includes(tabId) && r.owner !== owner);
  if (other)
    throw new HelmError(
      "TAB_BUSY",
      other.by === "you" ? "The user is recording a flow on this tab." : "An agent is recording a flow on this tab.",
      "Wait until that recording is saved, or use another tab.",
    );
  recordings = recordings.filter((r) => r.owner !== owner);
  readSoFar.delete(owner);
  recordings.push({ tabId, tabs: [tabId], by, owner, name, description, start: tab.url, site, steps: [], lost: [] });
  await saveSession();
  publish();
  return site;
}

export function addHandStep(owner: string, say: string): void {
  const rec = recordings.find((r) => r.owner === owner);
  if (!rec) throw new HelmError("INVALID_ARGS", "Nothing is being recorded.");
  const hand = say.trim().slice(0, FLOW_LIMITS.handChars);
  if (!hand) throw new HelmError("INVALID_ARGS", "Say what the hand-off step is.");
  if (isFull(rec)) throw new HelmError("INVALID_ARGS", `A flow has at most ${FLOW_LIMITS.steps} steps.`);
  rec.steps.push({ hand });
  void saveSession();
  publish();
}

/** Take back the last step of a recording. */
export function undoStep(owner: string): void {
  recordings.find((r) => r.owner === owner)?.steps.pop();
  void saveSession();
  publish();
}

/** Whose recording the panel shows. */
export function shownRecording(): string | undefined {
  return (recordings.find((r) => r.owner === "panel") ?? recordings[0])?.owner;
}

/** What a recording could not keep, for the agent that made it. */
export function lostSteps(owner: string): string {
  const rec = recordings.find((r) => r.owner === owner);
  const notes = rec?.lost.length
    ? [
        `Not in the flow, because it cannot be replayed: ${[...new Set(rec.lost)].join(", ")}. Add a hand-off step for it (save with hand), or do it another way.`,
      ]
    : [];
  if (rec && isFull(rec)) notes.push(`A flow has at most ${FLOW_LIMITS.steps} steps: the ones after that were not kept.`);
  return notes.map((n) => `\n${n}`).join("");
}

export async function stopRecording(owner: string, name?: string, description?: string, keep = true): Promise<Flow | null> {
  const rec = recordings.find((r) => r.owner === owner);
  if (rec?.steps.length && keep) roomFor(name ?? rec.name);
  recordings = recordings.filter((r) => r !== rec);
  readSoFar.delete(owner);
  await saveSession();
  publish();
  if (!rec?.steps.length || !keep) return null;
  let n = flows.length + 1;
  while (find(`Flow ${n}`)) n++;
  return save({
    name: name ?? rec.name ?? `Flow ${n}`,
    description: description ?? rec.description,
    site: rec.site,
    start: rec.start,
    steps: rec.steps,
    by: rec.by,
  });
}

/** Is the user recording on this tab? Then its pages report what they do. */
export function isRecording(tabId: number): boolean {
  return recordings.some((r) => r.by === "you" && r.tabs.includes(tabId));
}

/** Tabs whose user is recording their own steps, also right after a restart. */
export async function recordingTabs(): Promise<number[]> {
  await flowsReady;
  return [...new Set(recordings.filter((r) => r.by === "you").flatMap((r) => r.tabs))];
}

export function recordedTabs(owner: string): number[] {
  return recordings.find((r) => r.owner === owner)?.tabs ?? [];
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
  const done = (recent.get(tabId) ?? []).slice(-last);
  const start = done[0]?.url || url;
  const site = originOf(done[0]?.step.tool === "browser_navigate" ? String(done[0].step.args.url) : start) ?? originOf(url);
  if (!site) throw new HelmError("UNSUPPORTED", "Flows are saved for http(s) sites.");
  roomFor(name);
  const known: Record<string, string> = {};
  const steps: FlowStep[] = done.map((d) => {
    const step = withRead(d.step, known);
    if (d.value) known[d.value.name] = d.value.value;
    return step;
  });
  if (!steps.length)
    throw new HelmError(
      "INVALID_ARGS",
      "This tab has no steps to save yet.",
      "Do the steps first, or record them with browser_flow record.",
    );
  // from the last place to the first, and those at one place backwards, so that they end up in the order given
  const end = steps.length;
  for (const h of [...hands].reverse().sort((a, b) => b.after - a.after)) steps.splice(Math.min(h.after, end), 0, { hand: h.say });
  return save({ name, description, site, start: originOf(start) ? start : undefined, steps, by: "agent" });
}

function roomFor(name: string | undefined): void {
  if (flows.length < FLOW_LIMITS.flows || (name && find(name))) return;
  throw new HelmError(
    "INVALID_ARGS",
    `There are ${flows.length} saved flows, the most Helm keeps.`,
    "Delete one first: browser_flow delete.",
  );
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
  // a run that paused in the old steps cannot go on in the new ones
  dropRuns(name);
  await saveFlows();
  store.changed();
  return flow;
}

/** The values a run has to be given: what the steps use, without what an earlier step reads from the page. */
function varsOf(steps: FlowStep[]): string[] {
  const out = new Set<string>();
  const read = new Set<string>();
  for (const s of steps) {
    if (!("tool" in s)) continue;
    for (const m of JSON.stringify(s.args).matchAll(/\{\{([\w.-]{1,40})\}\}/g)) if (!read.has(m[1] as string)) out.add(m[1] as string);
    if (s.tool === "browser_read" && typeof s.args.as === "string") read.add(s.args.as);
  }
  return [...out];
}

export async function deleteFlow(name: string): Promise<boolean> {
  await flowsReady;
  const f = find(name);
  if (!f) return false;
  flows = flows.filter((x) => x !== f);
  dropRuns(f.name);
  await saveFlows();
  store.changed();
  return true;
}

function dropRuns(flow: string): void {
  const left = paused.filter((p) => p.flow.toLowerCase() !== flow.toLowerCase());
  if (left.length === paused.length) return;
  paused = left;
  void saveSession();
  publish();
}

/** The user's corrections from the panel: a new name or description, a step taken out or made optional. */
export async function editFlow(
  name: string,
  e: { rename?: string; description?: string; removeStep?: number; optional?: number },
): Promise<void> {
  await flowsReady;
  const f = need(name);
  const to = e.rename?.trim().slice(0, FLOW_LIMITS.nameChars);
  if (to && find(to) && find(to) !== f) throw new HelmError("INVALID_ARGS", `There already is a flow named "${to}".`);
  if (e.removeStep !== undefined && f.steps.length < 2)
    throw new HelmError("INVALID_ARGS", "This is the flow's only step.", "Delete the flow instead.");
  if (e.removeStep !== undefined || e.optional !== undefined || to) dropRuns(f.name);
  if (to) f.name = to;
  if (e.description !== undefined) f.description = e.description.trim().slice(0, 200) || undefined;
  if (e.removeStep !== undefined) f.steps.splice(e.removeStep, 1);
  const s = e.optional === undefined ? undefined : f.steps[e.optional];
  if (s && "tool" in s) s.optional = s.optional ? undefined : true;
  f.vars = varsOf(f.steps);
  f.updated = Date.now();
  await saveFlows();
  store.changed();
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
  run(tool: string, args: Record<string, unknown>): Promise<{ text: string; summary?: string; value?: ReadValue }>;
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

interface RunState {
  /** the step to begin with */
  from?: number;
  run?: string;
  tabs?: number[];
  rest?: Rest;
  /** run this instead of step `from`, and keep it in the flow once it worked */
  replace?: { tool: string; args: Record<string, unknown> };
  /** go to the flow's first page even when the tab is on it already */
  fresh?: boolean;
}

/** Replay a flow. Returns a short report; pauses (and says how to go on) at hand-offs and failures. */
export async function runFlow(
  name: string,
  c: RunCtx,
  given: Record<string, string> = {},
  st: RunState = {},
): Promise<{ text: string; done: boolean; read: Record<string, string> }> {
  await flowsReady;
  const f = need(name);
  // what the run was given, and what its steps read on the way
  const vars = { ...given };
  const read: Record<string, string> = {};
  const missing = new Set<string>(f.vars.filter((v) => vars[v] === undefined));
  if (missing.size)
    throw new HelmError(
      "INVALID_ARGS",
      `Flow "${f.name}" needs values for ${[...missing].map((m) => `{{${m}}}`).join(", ")}.`,
      "Pass them in vars. For a password, ask the user to save it as a secret and change that step to type the secret.",
    );
  const run = st.run ?? `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const from = st.from ?? 0;
  const tabs = st.tabs ?? [c.tabId];
  const lines: string[] = [];
  const report = (more: string) => [...(st.rest ? [`Run ${st.rest.done + 1} of ${st.rest.total}`] : []), ...lines, more].join("\n");
  const hold = (next: number, tab: number, failed?: string) =>
    pause({
      run,
      flow: f.name,
      tabId: tabs[tab] ?? c.tabId,
      tabs: [...tabs],
      next,
      vars,
      owner: c.owner,
      ...(st.rest ? { rest: st.rest } : {}),
      failed,
    });
  replaying.add(c.activityId);
  running.set(run, tabs);
  try {
    // a flow that starts on another page goes there first
    const first = f.steps[0];
    const begins = f.start && !(first && "tool" in first && first.tool === "browser_navigate");
    if (from === 0 && begins && (st.fresh || !samePage(c.url, f.start as string))) {
      await c.run("browser_navigate", { url: f.start, snapshot: false });
      lines.push(`Opened ${truncate(f.start as string, 60)}`);
    }
    for (let i = from; i < f.steps.length; i++) {
      const kept = f.steps[i] as FlowStep;
      const swap = i === from ? st.replace : undefined;
      const step: FlowStep = swap
        ? { ...swap, say: describeStep(swap.tool, swap.args, labelOf(swap.args)), tab: "tool" in kept ? kept.tab : 0 }
        : kept;
      c.summary(`Flow "${truncate(f.name, 24)}" ${i + 1}/${f.steps.length}: ${truncate(sayOf(step), 40)}`);
      if ("hand" in step) {
        hold(i + 1, tabs.length - 1);
        return {
          done: false,
          read,
          text: report(
            `${i + 1}. Your part: ${step.hand}\nPaused at step ${i + 1} of ${f.steps.length} (run ${run}). Do this part${tabs.length > 1 ? ` on tab ${tabs.at(-1)}` : ""}, then call browser_flow {action:"resume", run:"${run}"}.`,
          ),
        };
      }
      const at = step.tab ?? 0;
      try {
        const tabId = await tabFor(tabs, at, c.signal);
        const lacks = new Set<string>();
        const args = fill(step.args, vars, lacks) as Record<string, unknown>;
        if (lacks.size)
          throw new HelmError(
            "INVALID_ARGS",
            `There is no value for ${[...lacks].map((m) => `{{${m}}}`).join(", ")}: the step that reads it did not run.`,
          );
        if (!(await ready(tabId, step.tool, args, step.optional ? OPTIONAL_WAIT_MS : STEP_WAIT_MS, c.signal)) && step.optional) {
          lines.push(`${i + 1}. - ${step.say}: not there, passed over`);
          continue;
        }
        replayed.delete(c.activityId);
        const { value } = await c.run(step.tool, { snapshot: false, ...args, ...(at ? { tabId } : {}) });
        if (value) vars[value.name] = read[value.name] = value.value;
        if (swap) await keepStep(f, i, swap, replayed.get(c.activityId), at, vars);
        lines.push(`${i + 1}. ✓ ${swap ? sayOf(f.steps[i] as FlowStep) : step.say}${value ? `: "${truncate(value.value, 200)}"` : ""}`);
      } catch (e) {
        if (c.signal.aborted) throw e;
        const shape = toErrorShape(e);
        hold(i, at, shape.message);
        f.fails++;
        f.lastRun = Date.now();
        f.lastOk = false;
        void saveFlows();
        throw new HelmError(
          shape.code,
          report(
            `${i + 1}. ✗ ${step.say}: ${formatError(shape).replace(/\n/g, " ")}\nFlow "${f.name}" paused at step ${i + 1} of ${f.steps.length} (run ${run}).`,
          ),
          `Fix it and go on: browser_flow {action:"resume", run:"${run}"} retries the step, skip:true skips it, skip:"always" also makes it optional from now on, replace:{tool,args} runs a corrected step and saves it into the flow.`,
        );
      }
    }
    unpause(run);
    f.runs++;
    f.lastRun = Date.now();
    f.lastOk = true;
    void saveFlows();
    store.changed();
    return { done: true, read, text: report(`Flow "${f.name}" done: ${f.steps.length} steps.`) };
  } finally {
    replaying.delete(c.activityId);
    replayed.delete(c.activityId);
    running.delete(run);
  }
}

/** The same flow once for each set of values. One short line per finished run; a run that stops keeps the rest for later. */
export async function runEach(name: string, c: RunCtx, rest: Rest): Promise<{ text: string; done: boolean }> {
  const f = need(name);
  // before anything is done: half a list entered is worse than none
  rest.sets.forEach((vars, i) => {
    const lacks = f.vars.filter((v) => vars[v] === undefined);
    if (lacks.length)
      throw new HelmError(
        "INVALID_ARGS",
        `Set ${rest.done + i + 1} of ${rest.total} has no value for ${lacks.map((m) => `{{${m}}}`).join(", ")}.`,
      );
  });
  const lines: string[] = [];
  const { total } = rest;
  let { sets, done } = rest;
  for (; sets.length; done++) {
    const [vars = {}, ...later] = sets;
    const tab = await chrome.tabs.get(c.tabId).catch(() => null);
    const r = await runFlow(name, { ...c, url: tab?.url ?? c.url }, vars, { fresh: done > 0, rest: { sets: later, done, total } }).catch(
      (e) => {
        const shape = toErrorShape(e);
        throw c.signal.aborted ? e : new HelmError(shape.code, [...lines, shape.message].join("\n"), shape.hint);
      },
    );
    if (!r.done) return { done: false, text: [...lines, r.text].join("\n") };
    const read = Object.entries(r.read).map(([k, v]) => `${k}: "${truncate(v, 60)}"`);
    lines.push(`Run ${done + 1} of ${total} ✓ ${[truncate(shownValues(vars), 60), ...read].filter(Boolean).join(" · ")}`.trimEnd());
    sets = later;
  }
  return { done: true, text: `${lines.join("\n")}\nFlow "${f.name}" done ${total} times.` };
}

const PRIVATE_NAME = /pass|pwd|pin\b|secret|token|code|cvv|cvc|card|key/i;
/** The values of one run, to tell the runs of a list apart; those that sound private stay out. */
const shownValues = (vars: Record<string, string>) =>
  Object.entries(vars)
    .filter(([k]) => !PRIVATE_NAME.test(k))
    .map(([, v]) => v)
    .join(", ");

const hasVars = (v: unknown) => /\{\{[\w.-]{1,40}\}\}/.test(JSON.stringify(v ?? ""));
const labelOf = (a: Record<string, unknown>) => (typeof a.label === "string" ? a.label : undefined);

/** Two addresses of one kind of page: a flow for an order runs on the order that is open. */
function samePage(a: string | undefined, b: string): boolean {
  return originOf(a) === originOf(b) && pageKey(a ?? "") === pageKey(b);
}

/** Wait until the step's target is on the page and usable. Steps without one are always ready. */
async function ready(tabId: number, tool: string, a: Record<string, unknown>, ms: number, signal: AbortSignal): Promise<boolean> {
  if (!/^browser_(click|type|select|hover|focus|press|scroll|read)$/.test(tool)) return true;
  const { label, near, selector } = a as { label?: string; near?: string; selector?: string };
  if (!label && !selector) return true;
  return (await frameWith(tabId, { label, near, selector }, ms, signal, true)) !== null;
}

/** The tab a step runs in. One that an earlier step opens may take a moment to be there. */
async function tabFor(tabs: number[], at: number, signal: AbortSignal): Promise<number> {
  for (let i = 0; tabs[at] === undefined && i < 50; i++) {
    signal.throwIfAborted();
    await new Promise((r) => setTimeout(r, 100));
  }
  const id = tabs[at];
  if (id === undefined) throw new HelmError("NO_TAB", "The step before this one did not open the tab this step runs in.");
  return id;
}

/**
 * A corrected step worked: it goes into the flow the way a recording would have kept it, without what was typed
 * into a password field. Where it used a {{placeholder}}, or the value one had in this run, the placeholder is
 * kept: the next run has other values.
 */
async function keepStep(
  f: Flow,
  i: number,
  given: { tool: string; args: Record<string, unknown> },
  seen: ActStep | null | undefined,
  tab: number,
  vars: Record<string, string>,
): Promise<void> {
  const step = seen ?? (given.tool === "browser_type" ? null : toStep(given.tool, given.args, undefined));
  if (!step) return;
  const old = f.steps[i] as ActStep;
  const args = { ...step.args };
  for (const k of Object.keys(args)) {
    const was = old.tool === step.tool ? old.args[k] : undefined;
    if (hasVars(given.args[k])) args[k] = given.args[k];
    else if (hasVars(was) && JSON.stringify(fill(was, vars, new Set())) === JSON.stringify(given.args[k])) args[k] = was;
  }
  const say = JSON.stringify(args) === JSON.stringify(step.args) ? step.say : describeStep(step.tool, args, labelOf(args));
  f.steps[i] = inTab({ ...step, args, say, ...(old.optional ? { optional: true } : {}) }, tab);
  f.vars = varsOf(f.steps);
  f.updated = Date.now();
  await saveFlows();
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
  o: { skip?: boolean | "always"; replace?: { tool: string; args: Record<string, unknown> } },
): Promise<{ text: string; done: boolean }> {
  const f = need(p.flow);
  let from = p.next;
  const step = f.steps[from];
  if (o.replace && !p.failed)
    throw new HelmError(
      "INVALID_ARGS",
      `Run ${p.run} did not stop at a failed step, so there is none to replace: it waits for your part.`,
      `Do that part, then call browser_flow {action:"resume", run:"${p.run}"}.`,
    );
  const replace = o.replace;
  if (replace && !TOOLS.has(replace.tool))
    throw new HelmError("INVALID_ARGS", "That step cannot be saved into a flow.", `Use one of ${FLOW_TOOLS.join(", ")}.`);
  if (replace && !repeats(replace.tool, replace.args))
    throw new HelmError(
      "INVALID_ARGS",
      "browser_read is a step only when it reads a value for later ones.",
      'Give it a name with as:"...".',
    );
  if (replace) {
    // typed as it is, {{name}} would end up in the page
    const missing = new Set<string>();
    fill(replace.args, p.vars, missing);
    if (missing.size)
      throw new HelmError(
        "INVALID_ARGS",
        `This run has no value for ${[...missing].map((m) => `{{${m}}}`).join(", ")}.`,
        `It has ${Object.keys(p.vars).join(", ") || "none"}. Use one of those, or write the value itself.`,
      );
  }
  if (!replace && o.skip && p.failed) {
    if (o.skip === "always" && step && "tool" in step) {
      step.optional = true;
      await saveFlows();
    }
    from++;
  }
  const r = await runFlow(f.name, c, p.vars, { from, run: p.run, tabs: p.tabs, rest: p.rest, replace });
  if (!r.done || !p.rest?.sets.length) return r;
  const more = await runEach(f.name, { ...c, tabId: p.tabs[0] ?? c.tabId }, { ...p.rest, done: p.rest.done + 1 });
  return { done: more.done, text: `${r.text}\n${more.text}` };
}

export function forgetFlowTab(tabId: number): void {
  recent.delete(tabId);
  const before = recordings.length + paused.length;
  recordings = recordings.filter((r) => r.tabId !== tabId);
  // a tab a step opened may close: the flow goes on in the one before
  for (const r of recordings) if (r.tabs.includes(tabId)) r.tabs = r.tabs.map((t) => (t === tabId ? -1 : t));
  paused = paused.filter((p) => p.tabId !== tabId);
  if (recordings.length + paused.length !== before) {
    void saveSession();
    publish();
  }
}
