import type { SessionInfo, ToolArgs, ToolDef, ToolFile, ToolImage, ToolName } from "@helm/shared";
import type { Capability } from "../policy/rules.ts";

/** What a running handler gets from the executor. */
export interface Ctx {
  /** call id (bridge) or generated for batch steps */
  id: string;
  tool: ToolName;
  /** aborted by Stop, takeover, a bridge cancel/timeout, or a revoked grant */
  signal: AbortSignal;
  /** resolved target tab for tab-scoped tools; -1 otherwise */
  tabId: number;
  /** the tab's URL when the call started (before the action could navigate) */
  url?: string;
  agent: string;
  session?: SessionInfo;
  activityId: string;
  /** running as a step inside browser_batch */
  batch: boolean;
  /** update the live activity summary */
  summary(s: string): void;
  /** run another tool as a child of this call (used by browser_batch) */
  run(tool: string, args: Record<string, unknown>): Promise<HandlerResult>;
}

export interface HandlerResult {
  text: string;
  images?: ToolImage[];
  files?: ToolFile[];
  /** past-tense human summary for the activity feed; overrides the spec's describe().done */
  summary?: string;
  /** what browser_read {as} read, for the steps of a flow that come after it */
  value?: { name: string; value: string };
  /** args as the activity log should show them, when only the result knows (e.g. a password field) */
  safeArgs?: unknown;
}

/** How a call reads in the Activity feed while it runs and after it finished. */
export interface Phrase {
  doing: string;
  done: string;
}

export const say = (doing: string, done: string): Phrase => ({ doing, done });

/** Pick the phrase for an action-style tool; every action must have one. */
export function byAction<A extends string>(action: A, phrases: Record<A, readonly [string, string]>): Phrase {
  const [doing, done] = phrases[action];
  return { doing, done };
}

export type Scope = "tab" | "none";

/**
 * Extension-side half of a tool: how it runs and how it reads in Activity.
 * The shared ToolDef (schema, deep-mode need, timeout) is the other half.
 */
export interface Spec<A> {
  /** "tab": resolves a target tab, checks the grant, runs in that tab's queue */
  scope: Scope | ((args: A) => Scope);
  /** may target a tab that is not granted yet (browser_tab_claim asks for the grant itself) */
  claim?: boolean;
  /** the tab to use when the call names none (a paused flow run goes on in its own tab) */
  tabOf?(args: A): number | undefined;
  /** Activity wording; a constant phrase or one built from the args */
  describe: Phrase | ((args: A) => Phrase);
  /**
   * What the call can do beyond Helm's own masked reads: "script" (runs code the agent wrote in the
   * page, or changes what the page runs), "picture" (screenshots, PDFs). The rules in policy/rules.ts
   * decide from this, so a new tool is covered by declaring it, never by being added to a list.
   */
  caps?: readonly Capability[] | ((args: A) => readonly Capability[]);
  /**
   * Can the call change something on the page or its site? Not said: yes, unless the catalogue calls the tool
   * readOnly. A tool that only moves around, or works on Helm's or the browser's own things, says false; one that
   * runs other calls does too, because each of those is judged by itself. Read-only sites refuse the rest.
   */
  changes?: boolean | ((args: A) => boolean);
  /** args as the activity log should show them (drop file contents, clipboard text…) */
  redact?(args: A): unknown;
  run(args: A, ctx: Ctx): Promise<HandlerResult>;
}

/** A tools file: specs for some of the catalogue, each typed by its own schema. */
export type ToolSpecs = { [N in ToolName]?: Spec<ToolArgs<N>> };

/** The complete registry: a catalogue tool without a spec is a compile error. */
export type Registry = { [N in ToolName]: Spec<ToolArgs<N>> };

export function capsOf<A>(spec: Spec<A>, args: A): readonly Capability[] {
  return typeof spec.caps === "function" ? spec.caps(args) : (spec.caps ?? []);
}

export function changesOf<A>(spec: Spec<A>, def: Pick<ToolDef, "readOnly">, args: A): boolean {
  return (typeof spec.changes === "function" ? spec.changes(args) : spec.changes) ?? !def.readOnly;
}

export function phraseFor<A>(spec: Spec<A>, args: A): Phrase {
  return typeof spec.describe === "function" ? spec.describe(args) : spec.describe;
}

/** A tool's scope for these arguments (a few tools act on a tab for one action and on none for the others). */
export function scopeOf<A>(spec: Spec<A>, args: A): Scope {
  return typeof spec.scope === "function" ? spec.scope(args) : spec.scope;
}
