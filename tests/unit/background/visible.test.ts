import { beforeEach, describe, expect, it, vi } from "vitest";
import { installChrome } from "../../support/chrome-fake.ts";

describe("a picture shows the agent's tab or there is none", () => {
  let fake: ReturnType<typeof installChrome>;
  let visible: typeof import("../../../packages/extension/src/background/services/visible.ts");
  let mine: number;
  let agent: number;
  let other: number;
  const o = { format: "png" as const };
  const active = () => [...fake.tabs.values()].find((t) => t.active)?.id;
  const go = async (id: number) => {
    await fake.chrome.tabs.update(id, { active: true });
    fake.chrome.tabs.onActivated.dispatch({ tabId: id, windowId: 1 });
  };
  /** The browser pictures what is in front, after `first` happened. */
  const capture = (first: () => Promise<void> = async () => {}) =>
    vi.spyOn(fake.chrome.tabs, "captureVisibleTab").mockImplementation(async () => {
      await first();
      return `picture of ${active()}`;
    });

  beforeEach(async () => {
    vi.resetModules();
    fake = installChrome();
    visible = await import("../../../packages/extension/src/background/services/visible.ts");
    mine = fake.addTab({ url: "https://mail.test/", active: true }).id;
    agent = fake.addTab({ url: "https://shop.test/", active: false }).id;
    other = fake.addTab({ url: "https://shop.test/2", active: false }).id;
  });

  it("throws the picture away when the user switched meanwhile, and leaves them there", async () => {
    capture(() => go(other));
    await expect(visible.pictureOf(agent, o, true)).rejects.toThrow("thrown away");
    expect(active()).toBe(other);
  });

  it("notices a switch there and back, also for the tab that was in front already", async () => {
    await go(agent);
    capture(async () => {
      await go(mine);
      await go(agent);
    });
    await expect(visible.pictureOf(agent, o, false)).rejects.toThrow("thrown away");
  });

  it("does not picture another tab when the user left while it waited for its rate limit", async () => {
    await go(agent);
    const spy = vi.spyOn(fake.chrome.tabs, "captureVisibleTab").mockImplementation(async () => {
      await go(mine);
      throw new Error("MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND");
    });
    await expect(visible.pictureOf(agent, o, false)).rejects.toThrow("thrown away");
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("takes pictures of one window in turn, each of its own tab, and puts the user's back", async () => {
    capture(() => new Promise((r) => setTimeout(r, 20)));
    const shots = await Promise.all([
      visible.pictureOf(agent, o, true),
      visible.pictureOf(other, o, true),
      visible.pictureOf(agent, o, false),
    ]);
    expect(shots).toEqual([{ url: `picture of ${agent}`, activated: true }, { url: `picture of ${other}`, activated: true }, null]);
    expect(active()).toBe(mine);
  });

  it("does not bring a tab forward for a call that was stopped while it waited its turn", async () => {
    const spy = capture(() => new Promise((r) => setTimeout(r, 20)));
    const stop = new AbortController();
    const first = visible.pictureOf(agent, o, true);
    const second = visible.pictureOf(other, o, true, stop.signal);
    stop.abort();
    await expect(second).rejects.toThrow("cancelled");
    await first;
    expect(spy).toHaveBeenCalledTimes(1);
    expect(active()).toBe(mine);
  });
});
