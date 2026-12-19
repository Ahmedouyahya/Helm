/** Scripts, console and dialogs. */
import { z } from "zod";
import { tabId, tool } from "./common.ts";

export const scriptingTools = [
  tool({
    name: "browser_eval",
    title: "Evaluate JS",
    description:
      "Run JavaScript in the page (main world) and return the JSON-serializable result. Accepts an expression (`document.title`) or a function body with return. Awaits promises.",
    schema: z.object({ code: z.string(), tabId: tabId.optional(), frameId: z.number().int().optional() }),
  }),
  tool({
    name: "browser_inject",
    title: "Inject CSS/JS",
    description: "Inject a <style> (css) or run a script (js) in the page. Injected CSS can be removed with remove:true.",
    schema: z.object({
      css: z.string().optional(),
      js: z.string().optional(),
      remove: z.boolean().optional(),
      tabId: tabId.optional(),
    }),
  }),
  tool({
    name: "browser_console",
    title: "Console logs",
    description: "Captured console messages and uncaught errors for the tab (with stack traces). Filter by level/pattern, or clear.",
    schema: z.object({
      action: z.enum(["read", "clear"]).optional(),
      level: z.enum(["all", "error", "warn", "info", "log", "debug"]).optional(),
      pattern: z.string().optional(),
      limit: z.number().int().min(1).max(500).optional(),
      tabId: tabId.optional(),
    }),
    readOnly: true,
  }),
  tool({
    name: "browser_dialogs",
    title: "Dialog policy",
    description:
      'How alert/confirm/prompt/beforeunload are handled on a tab: "accept" (default for Helm tabs), "dismiss", or "ask" (leave them for the user). action "list" shows dialogs that appeared.',
    schema: z.object({
      action: z.enum(["set", "list"]).optional(),
      policy: z.enum(["accept", "dismiss", "ask"]).optional(),
      promptText: z.string().optional().describe("Answer for prompt() when accepting."),
      tabId: tabId.optional(),
    }),
  }),
] as const;
