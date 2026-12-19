import { describe, expect, it } from "vitest";
import { installChrome } from "../../support/chrome-fake.ts";

describe("store loading", () => {
  it("never writes defaults over settings it failed to read", async () => {
    const fake = installChrome();
    fake.chrome.storage.local.data = { settings: { theme: "light", port: 9000 } };
    fake.chrome.storage.local.failNext = "get";
    const { store } = await import("../../../packages/extension/src/background/core/store.ts");
    await store.ready;
    await store.persist();
    expect(fake.chrome.storage.local.data.settings).toEqual({ theme: "light", port: 9000 });
  });
});
