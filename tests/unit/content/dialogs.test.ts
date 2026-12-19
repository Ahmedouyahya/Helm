// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

const { listenForDialogs, withDialogs } = await import("../../../packages/extension/src/content/dialogs.ts");
listenForDialogs();
const fire = (type: string, message: string) =>
  document.dispatchEvent(new CustomEvent("__helm_dialog", { detail: JSON.stringify({ type, message, handled: "accept" }) }));

describe("dialog reports", () => {
  it("still reports dialogs after more than 50 have been seen", async () => {
    for (let i = 0; i < 60; i++) fire("alert", `old ${i}`);
    const act = withDialogs(async () => {
      fire("confirm", "fresh");
      return { summary: "clicked" };
    });
    const r = await act(undefined);
    expect(r.dialogs).toEqual([{ type: "confirm", message: "fresh", handled: "accept" }]);
  });

  it("ignores malformed reports and caps message length", async () => {
    const act = withDialogs(async () => {
      document.dispatchEvent(new CustomEvent("__helm_dialog", { detail: "not json" }));
      document.dispatchEvent(new CustomEvent("__helm_dialog", { detail: JSON.stringify({ message: "no type" }) }));
      fire("alert", "x".repeat(1000));
      return {};
    });
    const r = await act(undefined);
    expect(r.dialogs).toHaveLength(1);
    expect(r.dialogs?.[0]?.message.length).toBe(300);
  });
});
