import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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
import { preprocessArgs, writeFiles } from "./files.ts";
import type { ToolCaller } from "./hub/hub.ts";
import { log } from "./log.ts";

export const INSTRUCTIONS = `Helm drives the user's real, logged-in browser.
Workflow: browser_tab_open (or browser_tab_claim for a tab the user already has) → read the snapshot → act with refs (browser_click/type/press/select…).
Refs are stable: after an action the result lists only what changed on the page ("Page changes since your last snapshot"), and every ref you already hold still works. A new page comes back as a whole snapshot. Call browser_snapshot only if you no longer have the page in context.
Site memory: the first result on a page Helm has seen before ends with "Site memory for …", the actions that worked there on earlier visits and where they led. Treat it as hints and prefer those steps (label targets work without a snapshot). browser_memory shows the whole site map, finds a known route to a page, and saves a note when you had to learn something the hard way.
Secrets: for a password, card number or other value the user saved in Helm, call browser_type with secret:"<name>" instead of text. Helm types it and you never see it; browser_secrets lists the names. Never ask the user to paste a secret into the chat.
Monitoring: to wait for something to happen on a page (a new message, an order, a status change), do not poll with snapshots. Start browser_watch once, then call it with action:"wait" in a loop; each call blocks until there is new text or its timeout.
Use browser_read for long text, browser_batch for known multi-step flows, browser_screenshot only when layout/visuals matter (the user can turn screenshots off; a DENIED there is final, work from the snapshot).
If a call returns PAUSED, the user pressed Stop: wait for them, do not loop.
${UNTRUSTED_NOTE}`;

export function createMcpServer(hub: ToolCaller): Server {
  const server = new Server(
    { name: "helm", version: VERSION, title: "Helm browser control" },
    { capabilities: { tools: {} }, instructions: INSTRUCTIONS },
  );
  const session: SessionInfo = { id: randomUUID().slice(0, 8), label: process.env.HELM_AGENT_LABEL || "Agent" };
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
      annotations: { title: def.title, readOnlyHint: def.readOnly ?? false, openWorldHint: true },
    };
  });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listed }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => callTool(hub, session, req.params.name, req.params.arguments));
  return server;
}

export async function callTool(hub: ToolCaller, session: SessionInfo, name: string, rawArgs: unknown): Promise<CallToolResult> {
  const started = Date.now();
  try {
    if (!isToolName(name)) throw new HelmError("INVALID_ARGS", `Unknown tool "${name}".`, "Call tools/list to see Helm's browser_* tools.");
    const v = validateArgs(name, rawArgs);
    if (!v.ok) throw new HelmError("INVALID_ARGS", v.message);
    const args = await preprocessArgs(name, { ...(v.args as Record<string, unknown>) });
    if (name === "browser_batch") {
      // batch steps that upload local files need the bridge to read them first
      args.steps = await Promise.all(batchSteps(args).map(async (s) => ({ ...s, args: await preprocessArgs(s.tool, s.args ?? {}) })));
    }
    const data = await hub.call(name, args, toolTimeout(name), session);
    // Only write paths this call asked for: whatever answers on the socket never chooses where files go.
    const saved = await writeFiles(data.files, requestedPaths(name, args));
    let text = saved.length ? `${data.text}\n${saved.join("\n")}` : data.text;
    // only the bridge knows where Helm is installed on disk
    if (name === "browser_update" && args.action === "check") text += helmFolderNote();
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
export function helmFolderNote(entry: string = fileURLToPath(import.meta.url)): string {
  const root = resolve(dirname(entry), "../../..");
  return existsSync(join(root, "scripts/update.mjs")) && existsSync(join(root, ".git")) ? `\nHelm folder on this machine: ${root}` : "";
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
