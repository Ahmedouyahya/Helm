import type { SessionInfo, ToolFile, ToolName } from "@helm/shared";
import { deepSupported } from "../core/firefox.ts";
import { store } from "../core/store.ts";
import { allowed } from "../policy/enforce.ts";
import { base64ToBytes, bytesToBase64 } from "../services/base64.ts";
import { flowHint, observe } from "../services/flows.ts";
import { guardResult } from "../services/guard.ts";
import { withMemory } from "../services/memory.ts";
import { snapshotText } from "../services/page.ts";
import { glance } from "../services/screen.ts";
import { scrubSecrets } from "../services/secrets.ts";
import { takeActedOn } from "../tools/common.ts";
import type { HandlerResult } from "../tools/types.ts";

/**
 * What happens to a tool's result before it goes back, as an explicit order:
 *
 *   ADD stages   may add text (notes, hints, warnings, site memory)
 *   scrub        saved secret values are replaced, in the text, the summary and every text file
 *   SHAPE stages may only shorten or rearrange text that was already scrubbed
 *   picture      the optional picture of the page, masked and allowed by the policy
 *
 * The scrub is not a stage in a list that could be moved: it sits between the two lists by
 * construction, so no stage can add text after it. A new stage that adds text goes in ADD.
 */

export interface ResultInput {
  tool: ToolName;
  args: Record<string, unknown>;
  tabId: number;
  url: string | undefined;
  /** the page the call started on */
  from?: string;
  session?: SessionInfo;
  /** activity id of the batch this call is a step of */
  parent?: string;
  activityId: string;
  agent: string;
  /** what Helm guard said about the call before it ran */
  guardNote: string;
}

type Stage = (text: string, r: HandlerResult, c: ResultInput) => string | Promise<string>;

/** Longest action result in eco mode: the change list of a busy page, not the page itself. */
export const ECO_RESULT_CHARS = 2500;

/** Tools after which "screen view: every step" attaches a picture, and whose results eco mode cuts. */
export const LOOK_AFTER: ReadonlySet<string> = new Set([
  "browser_navigate",
  "browser_history",
  "browser_click",
  "browser_type",
  "browser_fill",
  "browser_press",
  "browser_select",
  "browser_scroll",
  "browser_hover",
  "browser_drag",
  "browser_wait_for",
  "browser_batch",
  "browser_snapshot",
]);

const top = (c: ResultInput) => c.tabId >= 0 && c.parent === undefined;

/** After a takeover, the first result on each tab tells the agent the page may have changed. */
const resumeNote: Stage = async (text, _r, c) => {
  const m = c.tabId >= 0 ? store.peek(c.tabId) : undefined;
  if (!m?.resumeNote) return text;
  m.resumeNote = false;
  if (/^URL: /m.test(text)) return `Note: the user acted manually before this call; refs were refreshed.\n${text}`;
  const snap = await snapshotText(c.tabId).catch(() => "(snapshot unavailable)");
  return `${text}\n\nThe user acted manually before this call. Current page:\n${snap}`;
};

/** The first result on a page the site memory knows starts the agent off with what worked before. */
const memory: Stage = (text, _r, c) => (top(c) ? withMemory(c.tabId, text) : text);

/** Helm guard: mark text aimed at the agent, and remember private values that could leave later. */
const guardMarks: Stage = (text, _r, c) => guardResult(c.tool, text, { tabId: c.tabId, url: c.url, activity: { id: c.activityId } });

/** Flows: learn the step, name the site's saved flows the first time, offer once to save repeated work. */
const flowNotes: Stage = (text, r, c) => {
  const tip = observe(c.tool, c.args, r.safeArgs, {
    tabId: c.tabId,
    url: c.url,
    from: c.from,
    owner: c.session?.id ?? "agent",
    parent: c.parent,
    target: takeActedOn(c.activityId),
    value: r.value,
  });
  const hint = top(c) ? flowHint(c.tabId, c.url) : "";
  return [text, hint, tip].filter(Boolean).join("\n\n");
};

/** A click that changed nothing is where agents get stuck: say what usually lies behind it. */
const stuck: Stage = (text, _r, c) => {
  if (c.tool !== "browser_click" || c.parent !== undefined || !/\nPage unchanged: /.test(text)) return text;
  if (/Opened in a new tab|to the clipboard|file chooser|dialog|[Dd]ownload|\nThen /.test(text)) return text;
  const real = deepSupported() ? ", or the page only takes real input (trusted:true)" : "";
  return `${text}\nIf something should have happened: it may come later (browser_wait_for), another field may be missing${real}. Do not just click again.`;
};

/** What Helm guard said before the call ran goes first. */
const guardNote: Stage = (text, _r, c) => (c.guardNote ? `${c.guardNote}\n\n${text}` : text);

/** Eco mode keeps action results short; the rest is one browser_read away. */
const ecoCut: Stage = (text, _r, c) => {
  if (store.settings.mode !== "eco" || c.parent !== undefined || !LOOK_AFTER.has(c.tool) || text.length <= ECO_RESULT_CHARS) return text;
  return `${text.slice(0, ECO_RESULT_CHARS)}\n… (eco mode: ${text.length - ECO_RESULT_CHARS} more characters; browser_snapshot or browser_read for the rest)`;
};

export const ADD: readonly Stage[] = [resumeNote, stuck, memory, guardMarks, flowNotes, guardNote];
export const SHAPE: readonly Stage[] = [ecoCut];

export async function finishResult(r: HandlerResult, c: ResultInput): Promise<HandlerResult> {
  let text = r.text;
  for (const stage of ADD) text = await stage(text, r, c);
  // values the user stored as secrets never go back to the agent, whatever tool read them off the page
  text = scrubSecrets(text);
  for (const stage of SHAPE) text = await stage(text, r, c);
  const out: HandlerResult = { ...r, text };
  if (r.summary !== undefined) out.summary = scrubSecrets(r.summary);
  if (r.files) out.files = r.files.map(scrubFile);
  // screen view "every step": the agent also sees the page after it acted, when that costs nothing
  if (!out.images?.length && store.settings.vision === "auto" && store.settings.mode !== "eco" && top(c) && LOOK_AFTER.has(c.tool)) {
    if (await allowed({ moment: "before", tabId: c.tabId, caps: ["picture"], agent: c.agent })) {
      const image = await glance(c.tabId);
      if (image) out.images = [image];
    }
  }
  return out;
}

/** A file a tool returns (a HAR, a JSON export) gets the same scrub as text; binary files are left alone. */
export function scrubFile(f: ToolFile): ToolFile {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(base64ToBytes(f.base64));
  } catch {
    return f;
  }
  const clean = scrubSecrets(text);
  return clean === text ? f : { ...f, base64: bytesToBase64(new TextEncoder().encode(clean)) };
}
