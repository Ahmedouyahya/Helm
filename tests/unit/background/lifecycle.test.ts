import { describe, expect, it } from "vitest";
import { loadBackground } from "../../support/background.ts";

const bg = await loadBackground();
const { fake, store, lifecycle } = bg;

describe("tab lifecycle", () => {
  it("forgets everything about a closed tab", async () => {
    const page = await import("../../../packages/extension/src/background/services/page.ts");
    const tabs = await import("../../../packages/extension/src/background/services/tabs.ts");
    const network = await import("../../../packages/extension/src/background/services/network.ts");
    lifecycle.onTabClosed(tabs.forgetTabState);
    lifecycle.onTabClosed(page.forgetTabPages);
    lifecycle.onTabClosed(network.forgetTab);
    lifecycle.initTabLifecycle();

    const t = bg.ownedTab();
    store.lastSnapshot.set(t.id, { session: "s", text: "snap" });
    page.bumpNav(t.id);
    expect(page.navCount.get(t.id)).toBe(1);

    fake.closeTab(t.id);
    expect(store.tabs.has(t.id)).toBe(false);
    expect(store.lastSnapshot.has(t.id)).toBe(false);
    expect(page.navCount.has(t.id)).toBe(false);
  });

  it("keeps running other hooks when one throws", () => {
    const seen: number[] = [];
    lifecycle.onTabClosed(() => {
      throw new Error("broken hook");
    });
    lifecycle.onTabClosed((id) => seen.push(id));
    lifecycle.tabClosed(42);
    expect(seen).toContain(42);
  });
});
