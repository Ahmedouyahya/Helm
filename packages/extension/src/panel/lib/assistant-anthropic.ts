// Claude through the official SDK. Loaded on the first message only, so the panel stays light.
import Anthropic from "@anthropic-ai/sdk";
import { type ChatConfig, callTool, DEFAULT_MODEL, MAX_ROUNDS, type TurnHooks, type TurnSetup } from "./assistant.ts";

type Msg = Anthropic.Beta.BetaMessageParam;
type ResultPart = Anthropic.Beta.BetaTextBlockParam | Anthropic.Beta.BetaImageBlockParam;

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export async function anthropicTurn(cfg: ChatConfig, history: unknown[], text: string, setup: TurnSetup, hooks: TurnHooks): Promise<void> {
  const msgs = history as Msg[];
  // the key is the user's own and stays in this browser; requests go straight to the API
  const client = new Anthropic({ apiKey: cfg.key, dangerouslyAllowBrowser: true, ...(cfg.url.trim() ? { baseURL: cfg.url.trim() } : {}) });
  // the tool list and system prompt never change, so they are cached once and reused every round
  const tools: Anthropic.Beta.BetaTool[] = setup.tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.schema as Anthropic.Beta.BetaTool.InputSchema,
    eager_input_streaming: true,
  }));
  msgs.push({ role: "user", content: text });

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const stream = client.beta.messages.stream(
      {
        model: cfg.model.trim() || DEFAULT_MODEL.anthropic,
        max_tokens: 16000,
        system: setup.system,
        tools,
        messages: msgs,
        cache_control: { type: "ephemeral" },
        // eco mode asks for the least thinking that still gets the job done
        output_config: { effort: setup.eco ? "low" : "medium" },
        // a declined request is retried on a fallback model chosen by the API instead of stopping
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      },
      { signal: hooks.signal },
    );
    stream.on("text", (d) => hooks.text(d));
    const msg = await stream.finalMessage();
    // the reply goes back exactly as it came, thinking blocks included; an empty one (a refusal) would
    // make the API turn down every later request of this chat
    if (msg.content.length) msgs.push({ role: "assistant", content: msg.content });

    if (msg.stop_reason === "refusal") {
      hooks.note("The model declined this request.", "warn");
      return;
    }
    if (msg.stop_reason === "pause_turn") continue;
    const uses = msg.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    if (!uses.length) {
      if (msg.stop_reason === "max_tokens") hooks.note("The reply hit its length limit.", "warn");
      return;
    }
    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const u of uses) {
      // a reply cut off mid-call has an incomplete input: refuse it rather than run a guess
      if (msg.stop_reason === "max_tokens") {
        results.push({
          type: "tool_result",
          tool_use_id: u.id,
          is_error: true,
          content: "The call was cut off before its input was complete. Send it again, shorter.",
        });
        continue;
      }
      if (hooks.signal.aborted) {
        results.push({ type: "tool_result", tool_use_id: u.id, is_error: true, content: "Stopped by the user." });
        continue;
      }
      const done = hooks.tool(u.name);
      const r = await callTool(u.name, u.input, hooks.signal);
      done(r);
      const content: ResultPart[] = [{ type: "text", text: r.text || "(no output)" }];
      for (const img of r.images ?? []) {
        if (IMAGE_TYPES.has(img.mimeType))
          content.push({ type: "image", source: { type: "base64", media_type: img.mimeType as "image/png", data: img.data } });
      }
      results.push({ type: "tool_result", tool_use_id: u.id, content, ...(r.ok ? {} : { is_error: true }) });
    }
    // every result of one reply goes back in a single message
    msgs.push({ role: "user", content: results });
    if (hooks.signal.aborted) return;
  }
  hooks.note(`Stopped after ${MAX_ROUNDS} rounds of tool calls. Send a message to go on.`, "warn");
}
