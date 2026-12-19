// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

const { CardGuard } = await import("../../../packages/extension/src/content/overlay.ts");

afterEach(() => vi.useRealTimers());

describe("approval card guard", () => {
  it("arms only after the card has been visible for a moment", () => {
    vi.useFakeTimers();
    const g = new CardGuard(document.createElement("div"));
    g.start();
    expect(g.armed).toBe(false);
    vi.advanceTimersByTime(600);
    expect(g.armed).toBe(true);
    g.stop();
  });

  it("disarms while the browser reports the card as covered", () => {
    vi.useFakeTimers();
    let report: ((e: unknown[]) => void) | undefined;
    const IO = class {
      constructor(cb: (e: unknown[]) => void) {
        report = cb;
      }
      observe() {}
      disconnect() {}
    };
    vi.stubGlobal("IntersectionObserver", IO);
    const g = new CardGuard(document.createElement("div"));
    g.start();
    report?.([{ isIntersecting: true, isVisible: true }]);
    vi.advanceTimersByTime(600);
    expect(g.armed).toBe(true);
    report?.([{ isIntersecting: true, isVisible: false }]);
    expect(g.armed).toBe(false);
    vi.unstubAllGlobals();
  });
});
