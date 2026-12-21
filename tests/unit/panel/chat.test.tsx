// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TurnHooks } from "../../../packages/extension/src/panel/lib/assistant.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const area = () => {
  const data: Record<string, unknown> = {};
  return {
    data,
    get: async (k: string) => (k in data ? { [k]: data[k] } : {}),
    set: async (o: object) => void Object.assign(data, o),
    remove: async (k: string | string[]) => {
      for (const x of [k].flat()) delete data[x];
    },
  };
};
const local = area();
const session = area();
vi.stubGlobal("chrome", { storage: { local, session }, runtime: { getURL: (p: string) => p }, i18n: { getUILanguage: () => "en" } });
vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
vi.mock("../../../packages/extension/src/panel/components/Sea.tsx", () => ({ Sea: () => null }));

/** The turn that is running: the test says what the model answers and when it is done. */
let turn: { hooks: TurnHooks; end: () => void };
vi.mock("../../../packages/extension/src/panel/lib/assistant.ts", async (real) => ({
  ...(await real<object>()),
  runTurn: (_c: unknown, _h: unknown[], _t: string, _e: boolean, hooks: TurnHooks) =>
    new Promise<void>((resolve, reject) => {
      turn = { hooks, end: resolve };
      hooks.signal.addEventListener("abort", () => reject(new DOMException("x", "AbortError")));
    }),
}));
const { ChatView } = await import("../../../packages/extension/src/panel/components/Chat.tsx");

let root: Root;
let box: HTMLElement;
const button = (name: string) =>
  [...box.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === name || b.textContent?.trim() === name) as
    | HTMLButtonElement
    | undefined;
const press = (name: string) =>
  act(async () => {
    const b = button(name);
    if (!b) throw new Error(`no button "${name}" in: ${box.textContent}`);
    b.click();
  });

beforeEach(async () => {
  local.data.assistant = { provider: "anthropic", model: "m", url: "", key: "sk-test" };
  delete session.data.assistantChat;
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
  await act(async () => root.render(<ChatView />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
});

describe("the built-in chat", () => {
  const ask = () => act(async () => (box.querySelector("ol, .flex-col button.truncate") as HTMLButtonElement).click());

  it("a new chat during a reply stays empty", async () => {
    await ask();
    await act(async () => turn.hooks.text("Half an answer"));
    expect(box.textContent).toContain("Half an answer");
    await press("New chat");
    await act(async () => turn.hooks.text(" and more"));
    expect(box.textContent).not.toMatch(/Half an answer|and more|Stopped/);
    expect(session.data.assistantChat).toBeUndefined();
    // and it takes a message again
    await ask();
    await act(async () => turn.hooks.text("Second answer"));
    await act(async () => turn.end());
    expect(box.textContent).toContain("Second answer");
    expect(box.textContent).not.toContain("Half an answer");
  });

  it("a forgotten key is gone at once, with no way back to it", async () => {
    await press("Assistant settings");
    expect(button("Cancel")).toBeDefined();
    await press("Forget key");
    expect(local.data.assistant).toBeUndefined();
    expect(button("Cancel")).toBeUndefined();
    expect((box.querySelector("input[type=password]") as HTMLInputElement).value).toBe("");
  });
});
