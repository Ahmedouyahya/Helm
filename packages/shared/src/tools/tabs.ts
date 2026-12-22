/** Tabs, windows and browser history. */
import { z } from "zod";
import { APPROVAL_TIMEOUT_MS, TOOL_TIMEOUT_SLACK_MS } from "../constants.ts";
import { snapshot, tabId, tool } from "./common.ts";

export const tabsTools = [
  tool({
    name: "browser_tabs",
    title: "List tabs",
    description:
      "List open tabs with id, title, url and Helm state (owned = opened by Helm, granted = you may act on it, yours = you used it last, deep = deep mode on). Start here when you need a tab id.",
    schema: z.object({ all: z.boolean().optional().describe("Include tabs from all windows (default true).") }),
    readOnly: true,
  }),
  tool({
    name: "browser_tab_open",
    title: "Open tab",
    description:
      "Open a new tab of your own (no approval needed) and return its snapshot. Use this to start any task. One tab is enough for most tasks: go on in it with browser_navigate or by clicking, and open another only to keep both pages. An address one of your tabs already shows gives you that tab. Close them when you are done.",
    schema: z.object({
      url: z.string().optional().describe("URL to open (default about:blank). Scheme optional: 'example.com' works."),
      active: z
        .boolean()
        .optional()
        .describe("Bring the new tab to the front (default false: the agent works in the background so the user can keep their tab)."),
      new: z.boolean().optional().describe("Open a second tab although one of yours already shows this address."),
      windowId: z.number().int().optional(),
      snapshot: snapshot.optional(),
    }),
  }),
  tool({
    name: "browser_tab_claim",
    title: "Claim existing tab",
    description:
      "Ask the user for permission to drive an existing tab they opened. Blocks up to 120 s until they click Allow or Deny (in the Helm panel or on the page). Returns the snapshot when allowed.",
    schema: z.object({
      tabId: z.number().int(),
      reason: z.string().max(140).optional().describe("One short sentence shown to the user."),
    }),
    timeoutMs: APPROVAL_TIMEOUT_MS + TOOL_TIMEOUT_SLACK_MS,
  }),
  tool({
    name: "browser_tab_focus",
    title: "Focus tab",
    description:
      "Bring a tab (and its window) to the front for the user to see. You never need this to act on a tab: every tool works in the background. When the user has gone to another tab, it stays where it is.",
    schema: z.object({ tabId: z.number().int() }),
  }),
  tool({
    name: "browser_tab_close",
    title: "Close tab",
    description:
      "Close tabs you no longer need. tabId closes one; all:true closes every tab you opened and gives tabs you claimed back to the user (do this when the task is done). keep lists tabs to leave open for the user instead, such as the page with the result: they become the user's. Closing a tab the user opened asks them first.",
    schema: z
      .object({
        tabId: z.number().int().optional().describe("The tab to close."),
        all: z.boolean().optional().describe("Every tab of yours, except those in keep."),
        keep: z.array(z.number().int()).max(50).optional().describe("Tabs to leave open and hand to the user."),
      })
      .refine((v) => v.tabId !== undefined || v.all || Boolean(v.keep?.length), { message: "Give tabId, all or keep" })
      .refine((v) => !(v.tabId !== undefined && v.all), { message: "Give tabId or all, not both" }),
    // may wait for the user's yes
    timeoutMs: APPROVAL_TIMEOUT_MS + TOOL_TIMEOUT_SLACK_MS,
  }),
  tool({
    name: "browser_tab_update",
    title: "Update tab",
    description: "Pin/unpin, mute/unmute, duplicate, or set a short label shown on the tab chip in the Helm panel.",
    schema: z.object({
      tabId: tabId.optional(),
      pinned: z.boolean().optional(),
      muted: z.boolean().optional(),
      duplicate: z.boolean().optional(),
      label: z.string().max(40).optional(),
    }),
  }),
  tool({
    name: "browser_tab_move",
    title: "Move tab",
    description: "Move a tab to another position and/or window.",
    schema: z.object({
      tabId: z.number().int(),
      index: z.number().int().optional().describe("-1 = end"),
      windowId: z.number().int().optional(),
    }),
  }),
  tool({
    name: "browser_tab_group",
    title: "Group tabs",
    description: "Group tabs under a title/color, or ungroup them.",
    schema: z.object({
      tabIds: z.array(z.number().int()).min(1),
      title: z.string().optional(),
      color: z.enum(["grey", "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange"]).optional(),
      ungroup: z.boolean().optional(),
    }),
  }),
  tool({
    name: "browser_tab_restore",
    title: "Restore closed tab",
    description: "Reopen the most recently closed tab or window (or a specific sessionId from the list).",
    schema: z.object({
      sessionId: z.string().optional(),
      list: z.boolean().optional().describe("List recently closed items instead of restoring."),
    }),
  }),
  tool({
    name: "browser_window_open",
    title: "Open window",
    description: "Open a new browser window (owned by Helm).",
    schema: z.object({
      url: z.string().optional(),
      incognito: z.boolean().optional(),
      width: z.number().int().optional(),
      height: z.number().int().optional(),
      state: z.enum(["normal", "minimized", "maximized", "fullscreen"]).optional(),
    }),
  }),
  tool({
    name: "browser_window_list",
    title: "List windows",
    description: "List browser windows with their tabs.",
    schema: z.object({}),
    readOnly: true,
  }),
  tool({
    name: "browser_search_history",
    title: "History & bookmarks",
    description: "Search the browser's history or bookmarks.",
    schema: z.object({
      source: z.enum(["history", "bookmarks"]),
      query: z.string().optional(),
      limit: z.number().int().min(1).max(200).optional(),
    }),
    readOnly: true,
  }),
] as const;
