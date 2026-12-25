/** Reading the page. */
import { z } from "zod";
import { ref, tabId, target, targetCheck, targetMsg, tool } from "./common.ts";

export const pageTools = [
  tool({
    name: "browser_snapshot",
    title: "Snapshot",
    description:
      'Compact list of the page\'s interactive elements with refs (e1…eN) you pass to actions. mode:"full" also includes headings, landmarks and short text. Refs stay valid until the page navigates. Prefer this over screenshots.',
    schema: z.object({
      tabId: tabId.optional(),
      mode: z.enum(["interactive", "full"]).optional(),
      ref: ref.optional().describe("Only snapshot inside this element."),
    }),
    readOnly: true,
  }),
  tool({
    name: "browser_read",
    title: "Read text",
    description:
      'Readable text of the page (prefers <main>) or of one element, normalized and capped (default 20k chars). Best for research/reading; use browser_snapshot to act. as:"order" keeps the text under a name: in a saved flow, steps after it that used the value get {{order}}, read afresh on every run.',
    schema: z
      .object({
        tabId: tabId.optional(),
        ref: ref.optional(),
        selector: z.string().optional(),
        maxChars: z.number().int().min(100).max(200_000).optional(),
        offset: z.number().int().min(0).optional().describe("Start at this character, to read on after a cut."),
        as: z
          .string()
          .regex(/^[\w.-]{1,40}$/)
          .optional()
          .describe("Name for the value read. Needs ref, selector or match; waits up to 8 s for it."),
        match: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe('With as: a regular expression; the value is its first group, e.g. "Order #(\\d+)".'),
      })
      .refine((a) => a.as === undefined || Boolean(a.ref || a.selector || a.match), "as needs ref, selector or match")
      .refine((a) => a.match === undefined || a.as !== undefined, "match needs as"),
    readOnly: true,
  }),
  tool({
    name: "browser_inspect",
    title: "Inspect element",
    description: "Details for one element: tag, attributes, box model, key computed styles, selector, and text.",
    schema: z.object({ ...target, tabId: tabId.optional() }).refine(targetCheck, targetMsg),
    readOnly: true,
  }),
  tool({
    name: "browser_find",
    title: "Find on page",
    description:
      "Find elements by visible text (case-insensitive substring). Returns refs for matches, including non-interactive text and text inside frames.",
    schema: z.object({
      text: z.string().min(1),
      tabId: tabId.optional(),
      exact: z.boolean().optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    readOnly: true,
  }),
  tool({
    name: "browser_extract",
    title: "Extract data",
    description:
      'Structured extraction: "tables" (as JSON rows), "links", "forms" (fields + values), "markdown" (page as Markdown), "meta" (title, description, og:*, canonical), "images".',
    schema: z.object({
      kind: z.enum(["tables", "links", "forms", "markdown", "meta", "images"]),
      tabId: tabId.optional(),
      ref: ref.optional().describe("Scope to an element."),
      maxChars: z.number().int().min(100).max(200_000).optional(),
    }),
    readOnly: true,
  }),
  tool({
    name: "browser_frames",
    title: "Frames",
    description: "List frames (iframes) with frameId and url. Refs inside frame N are written eX@N.",
    schema: z.object({ tabId: tabId.optional() }),
    readOnly: true,
  }),
  tool({
    name: "browser_diff",
    title: "Diff page",
    description: "What changed on the page since the last snapshot Helm returned for this tab (added/removed/changed elements).",
    schema: z.object({ tabId: tabId.optional() }),
    readOnly: true,
  }),
] as const;
