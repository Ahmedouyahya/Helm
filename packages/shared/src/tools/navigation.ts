/** Navigation. */
import { z } from "zod";
import { snapshot, tabId, tool } from "./common.ts";

export const navigationTools = [
  tool({
    name: "browser_navigate",
    title: "Navigate",
    description: "Load a URL in a Helm tab, wait for it to finish loading, and return a snapshot.",
    schema: z.object({ url: z.string(), tabId: tabId.optional(), snapshot: snapshot.optional() }),
    timeoutMs: 45_000,
  }),
  tool({
    name: "browser_history",
    title: "Back / forward / reload",
    description: "Go back, forward, or reload, then return a snapshot.",
    schema: z.object({
      action: z.enum(["back", "forward", "reload"]),
      tabId: tabId.optional(),
      hard: z.boolean().optional().describe("Bypass cache on reload."),
      snapshot: snapshot.optional(),
    }),
    timeoutMs: 45_000,
  }),
] as const;
