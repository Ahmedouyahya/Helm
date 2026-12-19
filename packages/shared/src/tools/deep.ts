/** Deep mode (Chrome debugger). */
import { z } from "zod";
import { APPROVAL_TIMEOUT_MS, TOOL_TIMEOUT_SLACK_MS } from "../constants.ts";
import { tabId, tool } from "./common.ts";

export const deepTools = [
  tool({
    name: "browser_deep_mode",
    title: "Deep mode",
    description:
      "Enable/disable deep mode (Chrome debugger) for a tab: trusted input, full-page screenshots, PDF, network bodies, interception, emulation, browser_cdp. The browser shows a debugging banner while on. May require one click from the user.",
    schema: z.object({ enable: z.boolean(), tabId: tabId.optional() }),
    timeoutMs: APPROVAL_TIMEOUT_MS + TOOL_TIMEOUT_SLACK_MS,
  }),
  tool({
    name: "browser_cdp",
    title: "Raw CDP",
    description:
      'Send a raw Chrome DevTools Protocol command to the tab (deep mode), e.g. {method:"Runtime.evaluate", params:{expression:"1+1"}}. The escape hatch for anything not covered by other tools (WebAuthn, Performance, Tracing…).',
    schema: z.object({ method: z.string(), params: z.record(z.string(), z.unknown()).optional(), tabId: tabId.optional() }),
    deep: "required",
    timeoutMs: 60_000,
  }),
] as const;
