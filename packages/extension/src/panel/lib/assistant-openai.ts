// Any server that speaks the OpenAI chat completions format: a local model (Ollama, LM Studio,
// llama.cpp) or a hosted one. Plain fetch, no client library.
import { type ChatConfig, callTool, DEFAULT_URL, MAX_ROUNDS, type TurnHooks, type TurnSetup } from "./assistant.ts";

interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}
type Msg =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export function completionsUrl(base: string): string {
  const b = (base.trim() || DEFAULT_URL.openai).replace(/\/+$/, "");
  return /\/chat\/completions$/.test(b) ? b : `${b}/chat/completions`;
}

export async function openaiTurn(cfg: ChatConfig, history: unknown[], text: string, setup: TurnSetup, hooks: TurnHooks): Promise<void> {
  const msgs = history as Msg[];
  if (!cfg.model.trim()) throw new Error("Set a model name in the assistant settings.");
  const tools = setup.tools.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.schema },
  }));
  msgs.push({ role: "user", content: text });

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const res = await fetch(completionsUrl(cfg.url), {
      method: "POST",
      signal: hooks.signal,
      headers: { "content-type": "application/json", ...(cfg.key.trim() ? { authorization: `Bearer ${cfg.key.trim()}` } : {}) },
      body: JSON.stringify({ model: cfg.model.trim(), messages: [{ role: "system", content: setup.system }, ...msgs], tools }),
    });
    if (!res.ok) throw new Error(`${res.status} ${(await res.text().catch(() => "")).slice(0, 300)}`);
    const body = (await res.json()) as {
      choices?: { message?: { content?: string | null; tool_calls?: ToolCall[] }; finish_reason?: string }[];
    };
    const choice = body.choices?.[0];
    const m = choice?.message;
    if (!m) throw new Error("The server sent no reply.");
    msgs.push({ role: "assistant", content: m.content ?? null, ...(m.tool_calls?.length ? { tool_calls: m.tool_calls } : {}) });
    if (m.content) hooks.text(m.content);
    if (!m.tool_calls?.length) {
      if (choice?.finish_reason === "length") hooks.note("The reply hit its length limit.", "warn");
      return;
    }
    for (const call of m.tool_calls) {
      let args: unknown;
      try {
        args = call.function.arguments ? JSON.parse(call.function.arguments) : {};
      } catch {
        msgs.push({ role: "tool", tool_call_id: call.id, content: "The arguments were not valid JSON. Send the call again." });
        continue;
      }
      if (hooks.signal.aborted) {
        msgs.push({ role: "tool", tool_call_id: call.id, content: "Stopped by the user." });
        continue;
      }
      const done = hooks.tool(call.function.name);
      const r = await callTool(call.function.name, args, hooks.signal);
      done(r);
      // pictures do not travel in this format: the model gets the text, the user sees the picture in Activity
      const note = r.images?.length ? "\n(A picture was taken; it is shown to the user in Helm.)" : "";
      msgs.push({ role: "tool", tool_call_id: call.id, content: (r.ok ? "" : "Error: ") + (r.text || "(no output)") + note });
    }
    if (hooks.signal.aborted) return;
  }
  hooks.note(`Stopped after ${MAX_ROUNDS} rounds of tool calls. Send a message to go on.`, "warn");
}
