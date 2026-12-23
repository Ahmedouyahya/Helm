import { beforeEach, describe, expect, it, vi } from "vitest";
import { installChrome } from "../../support/chrome-fake.ts";

type Front = typeof import("../../../packages/extension/src/background/services/front.ts");

describe("which tab is in front", () => {
  let fake: ReturnType<typeof installChrome>;
  let front: Front;
  let agent: number;
  let other: number;
  let mine: number;
  /** A switch as the browser reports it. */
  const go = async (id: number) => {
    await fake.chrome.tabs.update(id, { active: true });
    front.onShown(id, 1, (t) => t === agent || t === other);
  };
  const tab = (id: number) => ({ ...fake.tabs.get(id) }) as unknown as chrome.tabs.Tab;
  const active = () => [...fake.tabs.values()].find((t) => t.active)?.id;

  beforeEach(async () => {
    vi.resetModules();
    fake = installChrome();
    front = await import("../../../packages/extension/src/background/services/front.ts");
    mine = fake.addTab({ url: "https://mail.test/", active: true }).id;
    agent = fake.addTab({ url: "https://shop.test/", active: false }).id;
    other = fake.addTab({ url: "https://shop.test/2", active: false }).id;
    await front.initFront();
    // an agent is at work, in the background
    await front.onStep(tab(agent), false);
  });

  it("comes forward for the agent until the user goes elsewhere, and again once they are back", async () => {
    await front.onStep(tab(agent), true);
    front.onShown(agent, 1, (t) => t === agent);
    expect(active()).toBe(agent);
    await go(mine);
    for (let i = 0; i < 3; i++) await front.onStep(tab(agent), true);
    // also not to another of the agent's tabs
    await front.onStep(tab(other), true);
    expect(active()).toBe(mine);
    await go(agent);
    await front.onStep(tab(agent), true);
    await front.onStep(tab(other), true);
    expect(active()).toBe(other);
  });

  it("does nothing when the agent is not followed, and forgets after a long quiet time", async () => {
    await front.onStep(tab(agent), false);
    expect(active()).toBe(mine);
    await go(agent);
    await go(mine);
    expect(front.isAway(1)).toBe(true);
    expect(front.isAway(2)).toBe(false);
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 6 * 60_000);
    await front.onStep(tab(agent), true);
    vi.restoreAllMocks();
    expect(active()).toBe(agent);
  });

  it("does not take a switch Helm made for the user's, and starts again when the user asks for it", async () => {
    await go(agent);
    await front.asHelm(() => go(mine));
    expect(front.isAway()).toBe(false);
    await new Promise((r) => setTimeout(r, 200));
    await go(agent);
    await go(mine);
    expect(front.isAway()).toBe(true);
    front.followAgain();
    expect(front.isAway()).toBe(false);
  });

  it("puts the user's tab back after a moment in another, unless they moved on", async () => {
    await front.keepingPlace(1, () => fake.chrome.tabs.update(agent, { active: true }), agent);
    expect(active()).toBe(mine);
    const p = front.keepingPlace(1, () => fake.chrome.tabs.update(agent, { active: true }).then(() => "shot"), agent);
    expect(await p).toBe("shot");
    await expect(front.keepingPlace(1, () => Promise.reject(new Error("no")), agent)).rejects.toThrow("no");
    expect(active()).toBe(mine);
    // while the agent's tab was in front the user went to a third one
    const both = () => fake.chrome.tabs.update(agent, { active: true }).then(() => fake.chrome.tabs.update(other, { active: true }));
    await front.keepingPlace(1, both, agent);
    expect(active()).toBe(other);
  });

  it("goes back from a tab a page opened, except when the user was looking at that page", async () => {
    await go(other);
    await front.returnFrom(tab(other), agent);
    expect(active()).toBe(mine);
    front.onShown(mine, 1, () => false);
    await go(agent);
    await go(other);
    expect(front.isAway(1)).toBe(true);
    await front.returnFrom(tab(other), agent);
    expect(active()).toBe(other);
    // the user did not leave: the page opened it
    expect(front.isAway(1)).toBe(false);
  });

  it("does not swap the tab in front between two agents at work", async () => {
    const at = vi.spyOn(Date, "now");
    const t0 = 1_000_000;
    at.mockReturnValue(t0);
    await front.onStep(tab(agent), true, "s1");
    at.mockReturnValue(t0 + 3000);
    await front.onStep(tab(other), true, "s2");
    expect(active()).toBe(agent);
    // the first one paused
    at.mockReturnValue(t0 + 12_000);
    await front.onStep(tab(other), true, "s2");
    vi.restoreAllMocks();
    expect(active()).toBe(other);
  });
});
