import { HelmError } from "@helm/shared";
import { describe, expect, it } from "vitest";
import { laneSignal } from "../../../packages/extension/src/background/core/cancellation.ts";
import { TabQueue } from "../../../packages/extension/src/background/executor/tab-queue.ts";

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

describe("TabQueue", () => {
  it("runs calls on one tab one at a time, and tabs in parallel", async () => {
    const q = new TabQueue();
    const order: string[] = [];
    const gate = deferred();
    const a = q.run(1, new AbortController().signal, async () => {
      order.push("a start");
      await gate.promise;
      order.push("a end");
    });
    const b = q.run(1, new AbortController().signal, async () => void order.push("b"));
    const c = q.run(2, new AbortController().signal, async () => void order.push("c"));
    await c;
    expect(order).toEqual(["a start", "c"]);
    gate.resolve();
    await Promise.all([a, b]);
    expect(order).toEqual(["a start", "c", "a end", "b"]);
    expect(q.busyTabs).toBe(0);
  });

  it("skips a call cancelled while it waited", async () => {
    const q = new TabQueue();
    const gate = deferred();
    const first = q.run(1, new AbortController().signal, () => gate.promise);
    const ctrl = new AbortController();
    let ran = false;
    const second = q.run(1, ctrl.signal, async () => {
      ran = true;
    });
    ctrl.abort(new HelmError("PAUSED", "stop"));
    gate.resolve();
    await first;
    await expect(second).rejects.toMatchObject({ code: "PAUSED" });
    expect(ran).toBe(false);
  });

  it("frees the tab shortly after a cancel even if the handler ignores it", async () => {
    const q = new TabQueue(30);
    const ctrl = new AbortController();
    void q.run(1, ctrl.signal, () => new Promise<void>(() => {})).catch(() => {});
    let ran = false;
    const next = q.run(1, new AbortController().signal, async () => {
      ran = true;
    });
    ctrl.abort(new HelmError("PAUSED", "stop"));
    await next;
    expect(ran).toBe(true);
  });

  it("exposes the running call's signal as the tab's lane", async () => {
    const q = new TabQueue();
    const ctrl = new AbortController();
    let seen: AbortSignal | undefined;
    await q.run(7, ctrl.signal, async () => {
      seen = laneSignal(7);
    });
    expect(seen).toBe(ctrl.signal);
    await tick();
    expect(laneSignal(7)).toBeUndefined();
  });

  it("releases the tab when the handler throws synchronously", async () => {
    const q = new TabQueue();
    await expect(
      q.run(1, new AbortController().signal, () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    await expect(q.run(1, new AbortController().signal, async () => 5)).resolves.toBe(5);
  });
});
