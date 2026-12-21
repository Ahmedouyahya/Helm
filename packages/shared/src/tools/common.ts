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

export const tabId = z.number().int().describe("Default: the Helm tab used last.");

export const snapshot = z
  .union([z.boolean(), z.literal("full")])
  .describe(
    'What to report of the page afterwards. true (default): what changed, or the whole page when it is new to you. "full": the whole page. false: nothing.',
  );

export const ref = z.string().describe('Element ref from a snapshot: "e12", or "e3@7" inside frame 7.');

/** Ways to point at an element. Prefer ref; selector/text are fallbacks. */
export const target = {
  ref: ref.optional(),
  selector: z.string().optional().describe("CSS selector, when there is no ref."),
  label: z.string().optional().describe("Visible text or accessible name, when there is no ref. The closest match wins."),
  near: z.string().optional().describe('With label, when several share it: text of the row or card it is in ("Order 42").'),
};
export const targetCheck = (v: { ref?: string; selector?: string; label?: string }) => Boolean(v.ref || v.selector || v.label);
/** A change to wait for in the same call as the action that causes it. */
export const until = z
  .string()
  .min(1)
  .max(200)
  .describe('Then wait for this text to show ("Order placed"), or this address when it starts with "/". Saves a browser_wait_for.')
  .optional();
export const targetMsg = { message: "Give one of ref, selector or label" };

export const trusted = z.boolean().optional().describe("Real input events through deep mode. Default: on when the tab is in deep mode.");

export const pace = z
  .enum(["fast", "natural"])
  .optional()
  .describe("natural: human-like mouse path and typing rhythm. Default: the user's setting.");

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
