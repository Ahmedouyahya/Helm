import { HelmError } from "@helm/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PendingCalls } from "../../../packages/bridge/src/hub/pending.ts";

afterEach(() => vi.useRealTimers());

describe("PendingCalls", () => {
  it("resolves and rejects from result frames", async () => {
    const pc = new PendingCalls();
    const link = {};
    const a = pc.add("a", "browser_tabs", link, 1000, () => {});
    const b = pc.add("b", "browser_click", link, 1000, () => {});
    expect(pc.settle({ type: "result", id: "a", ok: true, data: { text: "ok" } })).toMatchObject({ tool: "browser_tabs" });
    pc.settle({ type: "result", id: "b", ok: false, error: { code: "PAUSED", message: "stop" } });
    await expect(a).resolves.toEqual({ text: "ok" });
    await expect(b).rejects.toMatchObject({ code: "PAUSED", message: "stop" });
    expect(pc.size).toBe(0);
  });

  it("ignores unknown and repeated results", () => {
    const pc = new PendingCalls();
    expect(pc.settle({ type: "result", id: "nope", ok: true, data: { text: "" } })).toBeNull();
  });

  it("times out once and runs the timeout hook", async () => {
    vi.useFakeTimers();
    const pc = new PendingCalls();
    const onTimeout = vi.fn();
    const p = pc.add("a", "browser_wait_for", {}, 1000, onTimeout);
    vi.advanceTimersByTime(1001);
    await expect(p).rejects.toMatchObject({ code: "TIMEOUT" });
    expect(onTimeout).toHaveBeenCalledTimes(1);
    expect(pc.settle({ type: "result", id: "a", ok: true, data: { text: "late" } })).toBeNull();
  });

  it("fails only the calls of the given link", async () => {
    const pc = new PendingCalls();
    const oldLink = {};
    const newLink = {};
    const a = pc.add("a", "t", oldLink, 1000, () => {});
    const b = pc.add("b", "t", newLink, 1000, () => {});
    expect(pc.failAll((tool) => new HelmError("NOT_CONNECTED", `lost ${tool}`), oldLink)).toBe(1);
    await expect(a).rejects.toMatchObject({ message: "lost t" });
    expect(pc.size).toBe(1);
    pc.failAll(() => new HelmError("NOT_CONNECTED", "bye"));
    await expect(b).rejects.toMatchObject({ message: "bye" });
  });
});
