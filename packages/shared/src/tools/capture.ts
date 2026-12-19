/** Screenshots and PDF. */
import { z } from "zod";
import { ref, tabId, tool } from "./common.ts";

export const captureTools = [
  tool({
    name: "browser_screenshot",
    title: "Screenshot",
    description:
      'Capture the page as an image. mode: "viewport" (default), "annotated" (ref badges drawn on interactive elements - great for visual grounding), "element" (needs ref), "full" (whole page, deep mode). Use sparingly; snapshots are cheaper.',
    schema: z.object({
      tabId: tabId.optional(),
      mode: z.enum(["viewport", "full", "element", "annotated"]).optional(),
      ref: ref.optional(),
      clip: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }).optional(),
      format: z.enum(["png", "jpeg"]).optional(),
      quality: z.number().int().min(10).max(100).optional(),
      path: z.string().optional().describe("Also save to this absolute path."),
    }),
    readOnly: true,
  }),
  tool({
    name: "browser_pdf",
    title: "Save as PDF",
    description: "Print the page to PDF and save it to an absolute path (deep mode).",
    schema: z.object({
      path: z.string(),
      tabId: tabId.optional(),
      landscape: z.boolean().optional(),
      printBackground: z.boolean().optional(),
    }),
    deep: "required",
    timeoutMs: 60_000,
  }),
] as const;
