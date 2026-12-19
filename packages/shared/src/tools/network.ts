/** Network and emulation. */
import { z } from "zod";
import { LONG_TIMEOUT_MS } from "../constants.ts";
import { requiredFor, tabId, tool } from "./common.ts";

export const networkTools = [
  tool({
    name: "browser_network",
    title: "Network log",
    description:
      'Network capture: "start" recording, "dump" requests (filter by type/url/status/method; includeBodies needs deep mode), "har" export to a path, "stop", "clear". Without deep mode you get metadata via webRequest.',
    schema: z
      .object({
        action: z.enum(["start", "dump", "stop", "clear", "har"]),
        tabId: tabId.optional(),
        type: z.string().optional().describe("Resource type, e.g. xhr, fetch, document, script, image."),
        url: z.string().optional().describe("Substring or /regex/ to match URLs."),
        status: z.string().optional().describe('e.g. "404", "4xx", ">=400"'),
        method: z.string().optional(),
        includeBodies: z.boolean().optional(),
        limit: z.number().int().min(1).max(1000).optional(),
        path: z.string().optional().describe("For har: absolute path to write."),
      })
      .refine(...requiredFor(["har"], "path")),
    timeoutMs: LONG_TIMEOUT_MS,
  }),
  tool({
    name: "browser_intercept",
    title: "Intercept requests",
    description:
      'Block, mock or redirect matching requests (deep mode). action "add" a rule {url, do:"block"|"mock"|"redirect", status, body, contentType, headers, redirectUrl}; "list", "remove" id, "clear".',
    schema: z
      .object({
        action: z.enum(["add", "list", "remove", "clear"]),
        id: z.string().optional(),
        rule: z
          .object({
            url: z.string().describe("Glob (*, ?) or /regex/ matched against the full URL."),
            do: z.enum(["block", "mock", "redirect"]),
            status: z.number().int().optional(),
            body: z.string().optional(),
            contentType: z.string().optional(),
            headers: z.record(z.string(), z.string()).optional(),
            redirectUrl: z.string().optional(),
          })
          .refine((r) => r.do !== "redirect" || Boolean(r.redirectUrl), { message: "redirect needs redirectUrl", path: ["redirectUrl"] })
          .optional(),
        tabId: tabId.optional(),
      })
      .refine(...requiredFor(["add"], "rule"))
      .refine(...requiredFor(["remove"], "id")),
    deep: "required",
  }),
  tool({
    name: "browser_throttle",
    title: "Throttle network",
    description: 'Network conditions (deep mode): preset "offline" | "slow-3g" | "fast-3g" | "4g" | "none", or custom values.',
    schema: z.object({
      preset: z.enum(["offline", "slow-3g", "fast-3g", "4g", "none"]).optional(),
      latencyMs: z.number().optional(),
      downloadKbps: z.number().optional(),
      uploadKbps: z.number().optional(),
      tabId: tabId.optional(),
    }),
    deep: "required",
  }),
  tool({
    name: "browser_emulate",
    title: "Emulate device",
    description:
      'Emulation (deep mode): device preset ("iphone-15", "pixel-8", "ipad", "desktop-1080"), viewport, userAgent, locale, timezone, colorScheme, reducedMotion, geolocation, touch, permissions. reset:true clears all.',
    schema: z.object({
      device: z.enum(["iphone-15", "pixel-8", "ipad", "desktop-1080"]).optional(),
      width: z.number().int().optional(),
      height: z.number().int().optional(),
      deviceScaleFactor: z.number().optional(),
      mobile: z.boolean().optional(),
      userAgent: z.string().optional(),
      locale: z.string().optional(),
      timezone: z.string().optional(),
      colorScheme: z.enum(["light", "dark", "no-preference"]).optional(),
      reducedMotion: z.boolean().optional(),
      geolocation: z.object({ latitude: z.number(), longitude: z.number(), accuracy: z.number().optional() }).optional(),
      touch: z.boolean().optional(),
      permissions: z.array(z.string()).optional().describe('e.g. ["geolocation","notifications"]'),
      reset: z.boolean().optional(),
      tabId: tabId.optional(),
    }),
    deep: "required",
  }),
] as const;
