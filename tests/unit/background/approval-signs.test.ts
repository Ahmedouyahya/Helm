import { beforeEach, describe, expect, it, vi } from "vitest";
import { installChrome } from "../../support/chrome-fake.ts";

describe("a waiting question shows from any tab, without moving the user", () => {
  let fake: ReturnType<typeof installChrome>;
  let approvals: typeof import("../../../packages/extension/src/background/services/approvals.ts");
  let control: typeof import("../../../packages/extension/src/background/control.ts");
  let store: typeof import("../../../packages/extension/src/background/core/store.ts")["store"];
  let mine: number;
  let agent: number;

  beforeEach(async () => {
    vi.resetModules();
    fake = installChrome();
    ({ store } = await import("../../../packages/extension/src/background/core/store.ts"));
    approvals = await import("../../../packages/extension/src/background/services/approvals.ts");
    control = await import("../../../packages/extension/src/background/control.ts");
    mine = fake.addTab({ url: "https://mail.test/", active: true }).id;
    agent = fake.addTab({ url: "https://shop.test/", active: false }).id;
    store.onChange(control.updateBadge);
  });

  const ask = (tabId: number) => approvals.requestApproval("risky", tabId, {});
  const answer = () => approvals.decide([...store.approvals.keys()][0]!, "deny");

  it("marks the icon and notifies, also with the panel open, and leaves the user's tab in front", async () => {
    store.panels.add({} as never);
    const asked = ask(agent);
    await vi.waitFor(() => expect(fake.chrome.notifications.created).toHaveLength(1));
    await vi.waitFor(() => expect(fake.chrome.action.badge.text).toBe("!"));
    expect(fake.tabs.get(mine)?.active).toBe(true);
    answer();
    await asked;
    await vi.waitFor(() => expect(fake.chrome.action.badge.text).toBe(""));
  });

  it("sends no notification to someone looking at the card", async () => {
    const asked = ask(mine);
    await vi.waitFor(() => expect(fake.chrome.action.badge.text).toBe("!"));
    expect(fake.chrome.notifications.created).toEqual([]);
    answer();
    await asked;
  });

  it("leaves no notification behind for a question withdrawn at once", async () => {
    const shown = new Set<string>();
    fake.chrome.notifications.create = async (id: string) => {
      shown.add(id);
      return id;
    };
    fake.chrome.notifications.clear = (async (id: string) => shown.delete(id)) as never;
    await approvals.requestApproval("risky", agent, { signal: AbortSignal.abort() });
    await new Promise((r) => setTimeout(r, 20));
    expect([...shown]).toEqual([]);
  });
});
