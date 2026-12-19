import { HelmError } from "@helm/shared";
import { describe, expect, it } from "vitest";
import { asHelmError, raceSignal, sleep } from "../../../packages/extension/src/background/core/cancellation.ts";

describe("cancellation helpers", () => {
  it("sleep resolves, or rejects with the abort reason", async () => {
    await expect(sleep(1)).resolves.toBeUndefined();
    const ctrl = new AbortController();
    const p = sleep(10_000, ctrl.signal);
    ctrl.abort(new HelmError("PAUSED", "stop"));
    await expect(p).rejects.toMatchObject({ code: "PAUSED" });
    await expect(sleep(1, ctrl.signal)).rejects.toMatchObject({ code: "PAUSED" });
  });

  it("sleep leaves no listener behind once it resolved", async () => {
    const ctrl = new AbortController();
    let added = 0;
    let removed = 0;
    const add = ctrl.signal.addEventListener.bind(ctrl.signal);
    const rm = ctrl.signal.removeEventListener.bind(ctrl.signal);
    ctrl.signal.addEventListener = ((...a: Parameters<typeof add>) => {
      added++;
      add(...a);
    }) as typeof add;
    ctrl.signal.removeEventListener = ((...a: Parameters<typeof rm>) => {
      removed++;
      rm(...a);
    }) as typeof rm;
    for (let i = 0; i < 5; i++) await sleep(1, ctrl.signal);
    expect(added).toBe(5);
    expect(removed).toBe(5);
  });

  it("raceSignal follows the promise unless the signal aborts first", async () => {
    const ctrl = new AbortController();
    await expect(raceSignal(Promise.resolve(3), ctrl.signal)).resolves.toBe(3);
    const never = new Promise(() => {});
    const p = raceSignal(never, ctrl.signal);
    ctrl.abort(new HelmError("TIMEOUT", "late"));
    await expect(p).rejects.toMatchObject({ code: "TIMEOUT" });
    await expect(raceSignal(Promise.reject(new Error("x")), ctrl.signal)).rejects.toMatchObject({ code: "TIMEOUT" });
  });

  it("maps unknown abort reasons to PAUSED", () => {
    expect(asHelmError("why").code).toBe("PAUSED");
  });
});
