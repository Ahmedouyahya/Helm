import { beforeEach, expect, it, vi } from "vitest";
import type { ChatConfig, TurnSetup } from "../../../packages/extension/src/panel/lib/assistant.ts";

let replies: { content: unknown[]; stop_reason: string }[] = [];
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    beta = { messages: { stream: () => ({ on() {}, finalMessage: async () => replies.shift() }) } };
  },
}));
const { anthropicTurn } = await import("../../../packages/extension/src/panel/lib/assistant-anthropic.ts");
const cfg: ChatConfig = { provider: "anthropic", model: "m", url: "", key: "k" };
const setup: TurnSetup = { system: "", tools: [], eco: false };
const notes: string[] = [];
const hooks = { signal: new AbortController().signal, text() {}, tool: () => () => {}, note: (t: string) => void notes.push(t) };

beforeEach(() => {
  notes.length = 0;
});

it("a declined, empty reply does not spoil the chat for later messages", async () => {
  const history: { role: string; content: string | unknown[] }[] = [];
  replies = [
    { content: [], stop_reason: "refusal" },
    { content: [{ type: "text", text: "Hi" }], stop_reason: "end_turn" },
  ];
  await anthropicTurn(cfg, history, "one", setup, hooks);
  expect(notes).toEqual(["The model declined this request."]);
  await anthropicTurn(cfg, history, "two", setup, hooks);
  // the API refuses a request with an empty message in it
  expect(history.every((m) => m.content.length > 0)).toBe(true);
  expect(history.map((m) => m.role)).toEqual(["user", "user", "assistant"]);
});
