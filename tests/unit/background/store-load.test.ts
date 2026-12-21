import { describe, expect, it, vi } from "vitest";
import { installChrome } from "../../support/chrome-fake.ts";

describe("store loading", () => {
  it("never writes defaults over settings it failed to read", async () => {
    const fake = installChrome();
    fake.chrome.storage.local.data = { settings: { theme: "light", port: 9000 } };
    // the settings, not whatever else is read at startup
    const get = fake.chrome.storage.local.get.bind(fake.chrome.storage.local);
    vi.spyOn(fake.chrome.storage.local, "get").mockImplementation(async (k) => {
      if (Array.isArray(k) && k.includes("settings")) throw new Error("storage is busy");
      return get(k);
    });
    const { store } = await import("../../../packages/extension/src/background/core/store.ts");
    await store.ready;
    await store.persist();
    expect(fake.chrome.storage.local.data.settings).toEqual({ theme: "light", port: 9000 });
  });

  it("writes settings and pictures only when they changed", async () => {
    vi.resetModules();
    const fake = installChrome();
    const { store } = await import("../../../packages/extension/src/background/core/store.ts");
    await store.ready;
    const local = vi.spyOn(fake.chrome.storage.local, "set");
    const session = vi.spyOn(fake.chrome.storage.session, "set");
    const pictures = () => session.mock.calls.filter(([v]) => "shots" in (v as object)).length;
    await store.persist();
    const writes = local.mock.calls.length;
    store.addShot({ id: "s1", at: 1, tabId: 1, url: "https://a.test/", dataUrl: "data:x" } as never);
    await store.persist();
    expect(pictures()).toBe(1);
    await store.persist();
    expect(local.mock.calls.length).toBe(writes);
    expect(pictures()).toBe(1);
    store.settings = { ...store.settings, port: 9100 };
    await store.persist();
    expect(local.mock.calls.length).toBe(writes + 1);
  });
});
