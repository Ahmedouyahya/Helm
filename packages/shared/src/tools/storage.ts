/** Cookies, web storage and checkpoints. */
import { z } from "zod";
import { requiredFor, tabId, tool } from "./common.ts";

export const storageTools = [
  tool({
    name: "browser_cookies",
    title: "Cookies",
    description: "List, set, or remove cookies. Filter by url or domain.",
    schema: z
      .object({
        action: z.enum(["list", "set", "remove", "clear"]),
        url: z.string().optional(),
        domain: z.string().optional(),
        name: z.string().optional(),
        cookie: z
          .object({
            name: z.string(),
            value: z.string(),
            url: z.string().optional(),
            domain: z.string().optional(),
            path: z.string().optional(),
            secure: z.boolean().optional(),
            httpOnly: z.boolean().optional(),
            sameSite: z.enum(["no_restriction", "lax", "strict", "unspecified"]).optional(),
            expirationDate: z.number().optional(),
          })
          .optional(),
      })
      .refine(...requiredFor(["set"], "cookie"))
      .refine(...requiredFor(["remove"], "name")),
  }),
  tool({
    name: "browser_storage",
    title: "Web storage",
    description:
      'Read/write page storage. area: "local" | "session" (get/set/remove/clear/list), "indexeddb" (list databases, or read db+store), "cache" (list caches, or entries of one).',
    schema: z.object({
      area: z.enum(["local", "session", "indexeddb", "cache"]),
      action: z.enum(["list", "get", "set", "remove", "clear"]).optional(),
      key: z.string().optional(),
      value: z.string().optional(),
      db: z.string().optional(),
      store: z.string().optional(),
      cache: z.string().optional(),
      limit: z.number().int().min(1).max(1000).optional(),
      tabId: tabId.optional(),
    }),
  }),
  tool({
    name: "browser_checkpoint",
    title: "Checkpoint",
    description: "Save or restore a tab's state (URL + cookies + local/sessionStorage) under a name, to retry flows from a known point.",
    schema: z
      .object({
        action: z.enum(["save", "restore", "list", "delete"]),
        name: z.string().optional(),
        tabId: tabId.optional(),
      })
      .refine(...requiredFor(["save", "restore", "delete"], "name")),
    timeoutMs: 60_000,
  }),
] as const;
