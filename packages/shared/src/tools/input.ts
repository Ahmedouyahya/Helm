/** Interaction. */
import { z } from "zod";
import { MAX_TOOL_TIMEOUT_MS, MAX_WAIT_MS } from "../constants.ts";
import { pace, ref, requiredFor, snapshot, tabId, target, targetCheck, targetMsg, tool, trusted } from "./common.ts";

const requiredText = requiredFor(["write"], "text");

export const inputTools = [
  tool({
    name: "browser_click",
    title: "Click",
    description:
      "Click an element (scrolls it into view first), wait for the page to settle, and return a fresh snapshot. Supports right/middle click, double click and modifier keys. x/y clicks viewport coordinates instead.",
    schema: z
      .object({
        ...target,
        x: z.number().optional(),
        y: z.number().optional(),
        tabId: tabId.optional(),
        button: z.enum(["left", "right", "middle"]).optional(),
        clickCount: z.number().int().min(1).max(3).optional(),
        modifiers: z.array(z.enum(["Alt", "Control", "Meta", "Shift"])).optional(),
        trusted,
        pace,
        snapshot: snapshot.optional(),
      })
      .refine((v) => targetCheck(v) || (v.x !== undefined && v.y !== undefined), {
        message: "Give ref, selector, label, or x+y",
      }),
  }),
  tool({
    name: "browser_type",
    title: "Type",
    description:
      "Type text into an input, textarea or contenteditable. Clears it first by default; submit:true presses Enter / submits the form afterwards. To enter something the user stored in Helm (a password, a card number, an address), pass secret with its name instead of text: Helm types the value and you never see it. browser_secrets lists the names.",
    schema: z
      .object({
        ...target,
        text: z.string().optional().describe("Text to type."),
        secret: z
          .string()
          .optional()
          .describe("Name of a secret the user saved in Helm, typed instead of text. Only works on the sites the user allowed for it."),
        clear: z.boolean().optional(),
        submit: z.boolean().optional(),
        tabId: tabId.optional(),
        trusted,
        pace,
        snapshot: snapshot.optional(),
      })
      .refine(targetCheck, targetMsg)
      .refine((v) => (v.text === undefined) !== (v.secret === undefined), { message: "Give exactly one of text or secret" }),
  }),
  tool({
    name: "browser_press",
    title: "Press keys",
    description:
      'Press a key or chord on the focused element (or on ref). Examples: "Enter", "Escape", "Tab", "ArrowDown", "Control+a", "Meta+Shift+K".',
    schema: z.object({
      key: z.string().min(1),
      ref: ref.optional(),
      repeat: z.number().int().min(1).max(50).optional(),
      tabId: tabId.optional(),
      trusted,
      snapshot: snapshot.optional(),
    }),
  }),
  tool({
    name: "browser_scroll",
    title: "Scroll",
    description:
      "Scroll the page or a scrollable element. Use to:'top'|'bottom', a direction + amount (px, default ~one screen), or ref alone to scroll that element into view.",
    schema: z.object({
      direction: z.enum(["up", "down", "left", "right"]).optional(),
      amount: z.number().optional(),
      to: z.enum(["top", "bottom"]).optional(),
      ref: ref.optional(),
      container: ref.optional().describe("Scroll inside this scrollable element instead of the page."),
      tabId: tabId.optional(),
      snapshot: snapshot.optional(),
    }),
  }),
  tool({
    name: "browser_hover",
    title: "Hover",
    description: "Move the pointer over an element (reveals menus/tooltips). Real CSS :hover needs deep mode (trusted).",
    schema: z.object({ ...target, tabId: tabId.optional(), trusted, snapshot: snapshot.optional() }).refine(targetCheck, targetMsg),
  }),
  tool({
    name: "browser_select",
    title: "Select option",
    description: "Choose option(s) in a <select> by value or visible label.",
    schema: z
      .object({ ...target, values: z.array(z.string()).min(1), tabId: tabId.optional(), snapshot: snapshot.optional() })
      .refine(targetCheck, targetMsg),
  }),
  tool({
    name: "browser_focus",
    title: "Focus element",
    description: "Focus an element (and scroll it into view).",
    schema: z.object({ ...target, tabId: tabId.optional() }).refine(targetCheck, targetMsg),
  }),
  tool({
    name: "browser_drag",
    title: "Drag",
    description: "Drag from one element to another (or to viewport coordinates). Uses HTML5 drag events plus pointer events.",
    schema: z
      .object({
        from: ref,
        to: ref.optional(),
        toX: z.number().optional(),
        toY: z.number().optional(),
        tabId: tabId.optional(),
        trusted,
        snapshot: snapshot.optional(),
      })
      .refine((v) => v.to !== undefined || (v.toX !== undefined && v.toY !== undefined), {
        message: "Give to (a ref) or toX + toY",
        path: ["to"],
      }),
  }),
  tool({
    name: "browser_clipboard",
    title: "Clipboard",
    description: "Read or write the system clipboard (plain text).",
    schema: z.object({ action: z.enum(["read", "write"]), text: z.string().optional() }).refine(...requiredText),
  }),
  tool({
    name: "browser_upload",
    title: "Upload files",
    description: "Attach local files to a file input. Give absolute paths (read by the local bridge) or inline base64 files.",
    schema: z
      .object({
        ...target,
        paths: z.array(z.string()).optional(),
        files: z.array(z.object({ name: z.string(), mimeType: z.string().optional(), base64: z.string() })).optional(),
        tabId: tabId.optional(),
        snapshot: snapshot.optional(),
      })
      .refine(targetCheck, targetMsg)
      .refine((v) => Boolean(v.paths?.length || v.files?.length), { message: "Give paths or files" }),
  }),
  tool({
    name: "browser_download",
    title: "Downloads",
    description:
      'Downloads: "list" recent, "wait" for the next (or a given id) to finish, "save" a URL to the Downloads folder (optional filename).',
    schema: z
      .object({
        action: z.enum(["list", "wait", "save"]),
        url: z.string().optional(),
        filename: z.string().optional(),
        id: z.number().int().optional(),
        timeoutMs: z.number().int().min(100).max(MAX_WAIT_MS).optional(),
      })
      .refine(...requiredFor(["save"], "url")),
    timeoutMs: MAX_TOOL_TIMEOUT_MS,
  }),
] as const;
