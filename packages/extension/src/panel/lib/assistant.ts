// The built-in assistant: lets Helm work without a coding agent. It runs in the side panel and loads
// its model client only when a message is sent. Every tool call goes through the same executor as an
// agent's, so it lands in Activity, the guard and approvals apply, and Stop ends it.
import { getTool, toolJsonSchema, UNTRUSTED_NOTE } from "@helm/shared";
import type { ChatCallResult } from "../../common/types.ts";
import { req } from "./rpc.ts";

export type Provider = "anthropic" | "openai";

export interface ChatConfig {
  provider: Provider;
  model: string;
  /** base URL; empty means the provider's own */
  url: string;
  key: string;
}

export const DEFAULT_MODEL: Record<Provider, string> = { anthropic: "claude-opus-5-5", openai: "" };
export const DEFAULT_URL: Record<Provider, string> = { anthropic: "", openai: "http://127.0.0.1:11434/v1" };

/** What the assistant may call: enough to browse, read and act, few enough to stay cheap. */
export const CHAT_TOOLS = [
  "browser_tabs",
  "browser_tab_open",
  "browser_tab_focus",
  "browser_navigate",
  "browser_history",
  "browser_snapshot",
  "browser_read",
  "browser_find",
  "browser_extract",
  "browser_click",
  "browser_type",
  "browser_fill",
  "browser_select",
  "browser_press",
  "browser_scroll",
  "browser_hover",
  "browser_wait_for",
  "browser_expect",
  "browser_screenshot",
  "browser_flow",
  "browser_memory",
  "browser_secrets",
] as const;

/** Most tool rounds in one reply: a runaway loop stops here and says so. */
export const MAX_ROUNDS = 40;

const SYSTEM = `You are the assistant built into Helm, a browser extension. You act in the user's own browser through the browser_* tools. Every call shows in the Helm side panel, and the user can stop you at any time.

- Work in the tab the user is looking at unless they say otherwise. browser_tabs lists tabs.
- Read a page with browser_snapshot and act on elements by their ref. Use browser_read for long text.
- For work that repeats, check browser_flow (action "list") first: a saved flow runs without you.
- Passwords and keys live in browser_secrets: type them by name, never ask the user to paste one.
- If a step needs the user (a sign-in, a captcha, a payment, a choice only they can make), stop and say what you need.
- Keep replies short and plain. Say what you did and what you found.

${UNTRUSTED_NOTE}`;

export interface ToolSpec {
  name: string;
  description: string;
  schema: Record<string, unknown>;
}

let specs: ToolSpec[] | null = null;
export function chatTools(): ToolSpec[] {
  specs ??= CHAT_TOOLS.flatMap((n) => {
    const def = getTool(n);
    return def ? [{ name: def.name, description: def.description, schema: toolJsonSchema(def) as Record<string, unknown> }] : [];
  });
  return specs;
}

/** What the panel shows while a turn runs. */
export interface TurnHooks {
  signal: AbortSignal;
  text(delta: string): void;
  /** a tool call starts; the returned function finishes it */
  tool(name: string): (r: ChatCallResult) => void;
  note(text: string, tone?: "warn" | "error"): void;
}

/** One tool call, through the executor. Stopping the turn cancels it. */
export async function callTool(name: string, args: unknown, signal: AbortSignal): Promise<ChatCallResult> {
  if (!(CHAT_TOOLS as readonly string[]).includes(name)) return { ok: false, text: `${name} is not available to the assistant.` };
  const id = crypto.randomUUID();
  const stop = () => void req({ cmd: "chatCancel", id }).catch(() => {});
  signal.addEventListener("abort", stop, { once: true });
  try {
    const a = args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
    return await req({ cmd: "chatCall", id, tool: name, args: a });
  } catch (e) {
    return { ok: false, text: e instanceof Error ? e.message : String(e) };
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/**
 * Run one user message to the end: the model answers, calls tools, reads their results, and repeats
 * until it has nothing left to do. `history` is the provider's own message list and grows in place;
 * nothing in it is ever rewritten, so the cached prefix stays valid from turn to turn.
 */
export async function runTurn(cfg: ChatConfig, history: unknown[], text: string, eco: boolean, hooks: TurnHooks): Promise<void> {
  const run =
    cfg.provider === "anthropic"
      ? (await import("./assistant-anthropic.ts")).anthropicTurn
      : (await import("./assistant-openai.ts")).openaiTurn;
  await run(cfg, history, text, { system: SYSTEM, tools: chatTools(), eco }, hooks);
}

export interface TurnSetup {
  system: string;
  tools: ToolSpec[];
  eco: boolean;
}

/** A plain reason for a failed request, without the provider's stack of details. */
export function reason(e: unknown): string {
  if (e instanceof DOMException && e.name === "AbortError") return "Stopped.";
  const m = e instanceof Error ? e.message : String(e);
  if (/401|invalid.*key|authentication/i.test(m)) return "The key was refused. Check it in the assistant settings.";
  if (/credit balance/i.test(m)) return "The account has no credits left for this key.";
  if (/429|rate.?limit/i.test(m)) return "Too many requests right now. Wait a moment and send again.";
  if (/Failed to fetch|NetworkError|ECONNREFUSED/i.test(m))
    return "Could not reach the model. Check the address and that the server is running.";
  return m.length > 300 ? `${m.slice(0, 300)}…` : m;
}
