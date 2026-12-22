import { randomUUID } from "node:crypto";
import {
  formatError,
  HelmError,
  isToolName,
  type SessionInfo,
  TOOLS,
  type ToolArgs,
  type ToolDef,
  toErrorShape,
  toolJsonSchema,
  toolTimeout,
  UNTRUSTED_NOTE,
  VERSION,
  validateArgs,
} from "@helm/shared";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, type CallToolResult, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { preprocessArgs, uploadBytes, writeFiles } from "./files.ts";
import type { ToolCaller } from "./hub/hub.ts";
import { log } from "./log.ts";
import type { Load } from "./renew.ts";
import { helmFolder } from "./update.ts";

export const INSTRUCTIONS = `Helm drives the user's real, logged-in browser.
Workflow: browser_tab_open (or browser_tab_claim for a tab the user already has) → read the snapshot → act with refs (browser_click/type/press/select…).
Refs are stable: after an action the result lists only what changed on the page ("Page changes since your last snapshot"), and every ref you already hold still works. A new page comes back as a whole snapshot. Call browser_snapshot only if you no longer have the page in context.
No sleeps: every action and every page open already waits until the page has settled. For something slower, pass until:"Order placed" to the action that causes it, or call browser_wait_for: any:[…] takes the first of several outcomes, change:true any change in one part of the page. An error the page shows meanwhile ends the wait.
No ref yet? Act by label with the text as the page shows it, in frames too. When several things share a name, add near with text from the right row or card (snapshots show it as in="…").
Forms: browser_fill sets all fields in one call and can submit.
Site memory: the first result on a page Helm has seen before ends with "Site memory for …", what worked there on earlier visits. Treat it as hints and prefer those steps. browser_memory {action:"go"} opens a remembered page in one call, "find" searches everything remembered, and "note" keeps what you had to learn the hard way.
Repeated work: browser_flow {action:"list"} first; save what you did as a flow, and run it with each:[…] for a list of items. When a later step needs something the page shows (an order number), read it with browser_read {selector, as:"order"}: the flow reads it afresh on every run.
Secrets: for a password, card number or other value the user saved in Helm, call browser_type with secret:"<name>" instead of text. Helm types it and you never see it; browser_secrets lists the names. Never ask the user to paste a secret into the chat.
Monitoring: to wait for something to happen on a page (a new message, an order, a status change), do not poll with snapshots. Start browser_watch once, then call it with action:"wait" in a loop; each call blocks until there is new text or its timeout.
Files: browser_upload takes the page's own upload button; after a click that downloads, browser_download {action:"wait"} returns the file's full path.
When the task is done, call browser_tab_close {all:true}, with keep:[tabId] for a page the user should still see. Tabs you claimed are given back, not closed.
Use browser_read for long text, browser_batch for known multi-step flows, browser_screenshot only when layout/visuals matter (the user can turn screenshots off; a DENIED there is final, work from the snapshot).
If a call returns PAUSED, the user pressed Stop: wait for them, do not loop.
${UNTRUSTED_NOTE}`;

/** While a call runs, clients that count from the last sign of life hear from it at least this often. */
const HEARTBEAT_MS = 5_000;

export const newSession = (): SessionInfo => ({ id: randomUUID().slice(0, 8), label: process.env.HELM_AGENT_LABEL || "Agent" });

export function createMcpServer(hub: ToolCaller, session: SessionInfo = newSession(), load: Load = { active: 0, last: 0 }): Server {
  const server = new Server(
    { name: "helm", version: VERSION, title: "Helm browser control" },
    { capabilities: { tools: { listChanged: true } }, instructions: INSTRUCTIONS },
  );
  server.oninitialized = () => {
    const client = server.getClientVersion();
    if (client?.name && !process.env.HELM_AGENT_LABEL) session.label = prettyClient(client.name);
    log.info("MCP client initialized", { client: client?.name, version: client?.version });
  };

  const listed = TOOLS.map((def: ToolDef) => {
    return {
      name: def.name,
      title: def.title,
      description: def.deep === "required" ? `${def.description} [deep mode]` : def.description,
      inputSchema: toolJsonSchema(def),
      annotations: { readOnlyHint: def.readOnly ?? false },
    };
  });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listed }));
  server.setRequestHandler(CallToolRequestSchema, async (req, { signal, sendNotification }) => {
    const token = req.params._meta?.progressToken;
    const report =
      token === undefined
        ? undefined
        : reporter((progress, message) =>
            sendNotification({ method: "notifications/progress", params: { progressToken: token, progress, message } }),
          );
    load.active++;
    try {
      return await callTool(hub, session, req.params.name, req.params.arguments, signal, report?.say);
    } finally {
      report?.end();
      load.active--;
      load.last = Date.now();
    }
  });
  return server;
}

/** MCP progress for one call: what it is doing when that changes, and a sign of life in between. */
function reporter(send: (progress: number, message: string) => Promise<void>): { say(text: string): void; end(): void } {
  const started = Date.now();
  let step = 0;
  let what = "Working";
  let ended = false;
  const post = (message: string) => {
    // the number only has to grow; how much of a call is left nobody knows
    if (!ended) void send(++step, message).catch(() => {});
  };
  const beat = setInterval(() => post(`${what} (${Math.round((Date.now() - started) / 1000)} s)`), HEARTBEAT_MS);
  beat.unref();
  return {
    say(text) {
      what = text;
      post(text);
      beat.refresh();
    },
    end() {
      ended = true;
      clearInterval(beat);
    },
  };
}

export async function callTool(
  hub: ToolCaller,
  session: SessionInfo,
  name: string,
  rawArgs: unknown,
  signal?: AbortSignal,
  onProgress?: (text: string) => void,
): Promise<CallToolResult> {
  const started = Date.now();
  try {
    if (!isToolName(name)) throw new HelmError("INVALID_ARGS", `Unknown tool "${name}".`, "Call tools/list to see Helm's browser_* tools.");
    const v = validateArgs(name, rawArgs);
    if (!v.ok) throw new HelmError("INVALID_ARGS", v.message);
    const args = await preprocessArgs(name, { ...(v.args as Record<string, unknown>) });
    if (name === "browser_batch") {
      // batch steps that upload local files need the bridge to read them first
      // they all travel in one message, so the limit on uploads is for the whole batch
      const steps: BatchStep[] = [];
      let used = 0;
      for (const s of batchSteps(args)) {
        const ready = await preprocessArgs(s.tool, s.args ?? {}, used);
        if (s.tool === "browser_upload") used += uploadBytes(ready.files);
        steps.push({ ...s, args: ready });
      }
      args.steps = steps;
    }
    const data = await hub.call(name, args, toolTimeout(name), session, signal, onProgress);
    // Only write paths this call asked for: whatever answers on the socket never chooses where files go.
    const saved = await writeFiles(data.files, requestedPaths(name, args));
    let text = saved.length ? `${data.text}\n${saved.join("\n")}` : data.text;
    // only the bridge knows where Helm is installed on disk
    if (name === "browser_update" && args.action !== "reload") text += helmFolderNote();
    log.debug(`${name} → ok (${Date.now() - started}ms)`);
    return {
      content: [
        { type: "text", text },
        ...(data.images ?? []).map((img) => ({ type: "image" as const, data: img.data, mimeType: img.mimeType })),
      ],
    };
  } catch (err) {
    const shape = toErrorShape(err);
    log.debug(`${name} → ${shape.code} (${Date.now() - started}ms)`);
    return { isError: true, content: [{ type: "text", text: formatError(shape) }] };
  }
}

type BatchStep = ToolArgs<"browser_batch">["steps"][number];

function batchSteps(args: Record<string, unknown>): BatchStep[] {
  return Array.isArray(args.steps) ? (args.steps as BatchStep[]) : [];
}

/** Absolute paths this call (or its batch steps) asked the bridge to write. */
export function requestedPaths(name: string, args: Record<string, unknown>): Set<string> {
  const out = new Set<string>();
  if (typeof args.path === "string") out.add(args.path);
  if (name === "browser_batch") for (const s of batchSteps(args)) if (typeof s.args?.path === "string") out.add(s.args.path);
  return out;
}

/** Where this bridge runs from, when that is a cloned copy that `npm run update` can update. */
export function helmFolderNote(entry?: string): string {
  const root = helmFolder(entry);
  return root
    ? `
Helm folder on this machine: ${root}`
    : "";
}

/** Friendly agent name for the panel, from the MCP client's self-reported name. */
export function prettyClient(name: string): string {
  const n = name.toLowerCase();
  if (n.includes("opencode")) return "OpenCode";
  if (n.includes("claude-code")) return "Claude Code";
  if (n.includes("claude")) return "Claude";
  if (n.includes("cursor")) return "Cursor";
  if (n.includes("codex")) return "Codex";
  if (n.includes("antigravity")) return "Antigravity";
  if (n.includes("gemini")) return "Gemini CLI";
  if (n.includes("windsurf") || n.includes("codeium")) return "Windsurf";
  if (n.includes("visual studio code") || n.includes("vscode") || n.includes("copilot")) return "VS Code";
  if (n.includes("zed")) return "Zed";
  if (n.includes("cline")) return "Cline";
  if (n.includes("goose")) return "Goose";
  return name.slice(0, 24);
}
