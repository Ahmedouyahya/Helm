import { z } from "zod";

/** Whether a tool needs deep mode (the Chrome debugger) attached to its tab. */
export type DeepNeed = "none" | "required";

/**
 * One entry of the tool catalogue: the contract between the agent and Helm.
 * Descriptions are written for LLM ergonomics; schemas are the single source of argument truth.
 */
export interface ToolDef<S extends z.ZodType = z.ZodType> {
  name: string;
  title: string;
  description: string;
  schema: S;
  /** bridge-side timeout; defaults to DEFAULT_TIMEOUT_MS */
  timeoutMs?: number;
  deep?: DeepNeed;
  /** read-only tools never mutate the page */
  readOnly?: boolean;
}

/** Identity helper that keeps each tool's literal name and schema type for `ToolName` / `ToolArgs`. */
export function tool<const N extends string, S extends z.ZodType>(d: ToolDef<S> & { name: N }): ToolDef<S> & { name: N } {
  return d;
}

// ───────── shared argument fragments ─────────

export const tabId = z.number().int().describe("Tab id from browser_tabs. Defaults to the most recently used Helm tab.");

export const snapshot = z
  .union([z.boolean(), z.literal("full")])
  .describe(
    'What the result says about the page afterwards. Default (true): only what changed since your last snapshot of this page, since refs you already hold stay valid; the whole snapshot when the page is new. "full": always the whole snapshot. false: nothing (when chaining actions).',
  );

export const ref = z.string().describe('Element ref from the latest snapshot, e.g. "e12" (or "e3@7" inside frame 7).');

/** Ways to point at an element. Prefer ref; selector/text are fallbacks. */
export const target = {
  ref: ref.optional(),
  selector: z.string().optional().describe("CSS selector (fallback when there is no ref)."),
  label: z.string().optional().describe("Visible text / accessible name to match (fallback when there is no ref)."),
};
export const targetCheck = (v: { ref?: string; selector?: string; label?: string }) => Boolean(v.ref || v.selector || v.label);
export const targetMsg = { message: "Give one of ref, selector or label" };

export const trusted = z
  .boolean()
  .optional()
  .describe("Use trusted (CDP) input events. Default: on when deep mode is enabled for the tab.");

export const pace = z
  .enum(["fast", "natural"])
  .optional()
  .describe(
    "Input pace for this call. fast = instant; natural = human-like mouse path, press timing and typing rhythm. Default comes from Settings.",
  );

/**
 * Cross-field rule for action-style tools: `field` must be present when `action` is one of `actions`.
 * Use as `.refine(...requiredFor(["set"], "cookie"))`.
 */
export function requiredFor(
  actions: readonly string[],
  field: string,
): [(v: Record<string, unknown>) => boolean, { message: string; path: string[] }] {
  return [
    (v) => typeof v.action !== "string" || !actions.includes(v.action) || (v[field] !== undefined && v[field] !== ""),
    { message: `${field} is required when action is ${actions.map((a) => `"${a}"`).join(" or ")}`, path: [field] },
  ];
}
