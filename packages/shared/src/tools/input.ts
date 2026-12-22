/** Interaction. */
import { z } from "zod";
import { MAX_TOOL_TIMEOUT_MS, MAX_WAIT_MS } from "../constants.ts";
import { pace, ref, requiredFor, snapshot, tabId, target, targetCheck, targetMsg, tool, trusted, until } from "./common.ts";

const requiredText = requiredFor(["write"], "text");

export const inputTools = [
  tool({
    name: "browser_click",
    title: "Click",
    description:
      "Click an element (scrolled into view first), wait for the page to settle, and report what changed. Right/middle click, double click and modifier keys work too; x/y clicks viewport coordinates instead. If the click opens a new tab, the result gives its tabId.",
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
        until,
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
        text: z.string().optional().describe("Text to type. Dates as YYYY-MM-DD, times as HH:MM, colors as #rrggbb, sliders as a number."),
        secret: z
          .string()
          .optional()
          .describe("Name of a secret the user saved in Helm, typed instead of text. Only works on the sites the user allowed for it."),
        clear: z.boolean().optional(),
        submit: z.boolean().optional(),
        tabId: tabId.optional(),
        trusted,
        pace,
        until,
        snapshot: snapshot.optional(),
      })
      .refine(targetCheck, targetMsg)
      .refine((v) => (v.text === undefined) !== (v.secret === undefined), { message: "Give exactly one of text or secret" }),
  }),
  tool({
    name: "browser_fill",
    title: "Fill a form",
    description:
      "Fill several fields in one call: text fields, dropdowns, checkboxes, radios, sliders, dates. Each field is named by label (the text next to it), ref or selector, and gets a value: text; the option for a dropdown (a list for several); true or false for a checkbox or switch. submit presses a button by its label afterwards, or Enter in the last field with true. Stops at the first field that does not take its value and says which. Much faster than one browser_type per field.",
    schema: z.object({
      fields: z
        .array(
          z
            .object({
              label: target.label,
              ref: target.ref,
              selector: target.selector,
              near: target.near,
              value: z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]).optional(),
              secret: z.string().optional().describe("Name of a saved secret to type instead of value."),
            })
            .refine(targetCheck, targetMsg)
            .refine((v) => (v.value === undefined) !== (v.secret === undefined), { message: "Give exactly one of value or secret" }),
        )
        .min(1)
        .max(40),
      submit: z
        .union([z.boolean(), z.string()])
        .optional()
        .describe('Label of the button to press afterwards ("Save"), or true for Enter.'),
      until,
      tabId: tabId.optional(),
      snapshot: snapshot.optional(),
    }),
    timeoutMs: MAX_TOOL_TIMEOUT_MS,
  }),
  tool({
    name: "browser_press",
    title: "Press keys",
    description:
      'Press a key or chord on the focused element, or on the one you name. Examples: "Enter", "Escape", "Tab", "ArrowDown", "Control+a", "Meta+Shift+K".',
    schema: z.object({
      key: z.string().min(1),
      ...target,
      repeat: z.number().int().min(1).max(50).optional(),
      tabId: tabId.optional(),
      trusted,
      until,
      snapshot: snapshot.optional(),
    }),
  }),
  tool({
    name: "browser_scroll",
    title: "Scroll",
    description:
      "Scroll the page or a scrollable element. Use to:'top'|'bottom', a direction + amount (px, default ~one screen), or name an element alone to scroll it into view.",
    schema: z.object({
      direction: z.enum(["up", "down", "left", "right"]).optional(),
      amount: z.number().optional(),
      to: z.enum(["top", "bottom"]).optional(),
      ...target,
      container: z.string().max(500).optional().describe("Ref or CSS selector of a scrollable element to scroll instead of the page."),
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
      .object({ ...target, values: z.array(z.string()).min(1), tabId: tabId.optional(), until, snapshot: snapshot.optional() })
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
    description:
      "Attach local files. The target may be the page's upload button, its file field (even a hidden one) or its drop area; Helm finds where the files go, and fails when the page took nothing. Give absolute paths (read by the local bridge) or inline base64 files.",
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
      'Files. After an action that downloads something, "wait" returns the finished file with its full path (also when it already finished). "save" fetches an address with the user\'s session, "list" shows recent downloads, "cancel" stops one of yours by id.',
    schema: z
      .object({
        action: z.enum(["list", "wait", "save", "cancel"]),
        url: z.string().optional().describe("For save. An address starting with / belongs to the current page."),
        filename: z.string().optional().describe("A name for the saved file, not a full path."),
        id: z.number().int().optional(),
        timeoutMs: z.number().int().min(100).max(MAX_WAIT_MS).optional(),
      })
      .refine(...requiredFor(["save"], "url"))
      .refine(...requiredFor(["cancel"], "id")),
    timeoutMs: MAX_TOOL_TIMEOUT_MS,
  }),
] as const;
