import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installChrome } from "../../support/chrome-fake.ts";

const SRC = "../../../packages/extension/src/background";

describe("state across a reload of the extension", () => {
  beforeEach(() => void vi.resetModules());

  it("hands the tabs and watches over, and leaves nothing on disk", async () => {
    const fake = installChrome();
    const session = { tabs: [[7, { owned: true }]], watches: [{ id: "w1" }], activity: [{ result: "page text" }], chat: "private" };
    fake.chrome.storage.session.data = { ...session };
    const { carryOver } = await import(`${SRC}/core/carry.ts`);
    await carryOver();
    const kept = fake.chrome.storage.local.data.carried;
    expect(JSON.stringify(kept)).not.toMatch(/page text|private/);
    // the browser empties session storage, then starts the new worker
    fake.chrome.storage.session.data = {};
    vi.resetModules();
    const { sessionReady } = await import(`${SRC}/core/carry.ts`);
    await sessionReady;
    expect(fake.chrome.storage.session.data).toEqual({ tabs: session.tabs, watches: session.watches });
    expect(fake.chrome.storage.local.data.carried).toBeUndefined();
  });

  it("does not bring back what an old reload left behind", async () => {
    const fake = installChrome();
    fake.chrome.storage.local.data = { carried: { at: Date.now() - 3600_000, session: { tabs: [[1, {}]] } } };
    const { sessionReady } = await import(`${SRC}/core/carry.ts`);
    await sessionReady;
    expect(fake.chrome.storage.session.data).toEqual({});
    expect(fake.chrome.storage.local.data.carried).toBeUndefined();
  });
});

describe("looking for updates", () => {
  const github = vi.fn();
  let build = "running";
  let store: Awaited<ReturnType<typeof load>>["store"];
  let update: Awaited<ReturnType<typeof load>>["update"];
  async function load() {
    vi.resetModules();
    const fake = installChrome();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: string) => {
        if (String(u).endsWith("build.json")) return { ok: true, status: 200, json: async () => ({ build }) };
        github(u);
        return { ok: true, status: 200, json: async () => ({ tag_name: "v9.0.0" }) };
      }),
    );
    const store = (await import(`${SRC}/core/store.ts`))
      .store as typeof import("../../../packages/extension/src/background/core/store.ts").store;
    const update = (await import(
      `${SRC}/services/update.ts`
    )) as typeof import("../../../packages/extension/src/background/services/update.ts");
    await store.ready;
    return { fake, store, update };
  }
  beforeEach(async () => {
    github.mockClear();
    build = __HELM_BUILD__;
    ({ store, update } = await load());
  });
  afterEach(() => void vi.unstubAllGlobals());

  it("asks GitHub on its own only when the user turned that on, and then once a day", async () => {
    await update.updateTick();
    expect(github).not.toHaveBeenCalled();
    store.settings.updates = "notify";
    const now = Date.now();
    await update.updateTick(now);
    await update.updateTick(now + 3600_000);
    expect(github).toHaveBeenCalledTimes(1);
    expect(store.update.latest).toBe("9.0.0");
    await update.updateTick(now + 25 * 3600_000);
    expect(github).toHaveBeenCalledTimes(2);
  });

  it("notices a newer build in its own folder without asking anybody", async () => {
    build = "another";
    await update.updateTick();
    expect(store.update.ready).toBe(true);
    expect(github).not.toHaveBeenCalled();
  });

  it("does not offer an update as installed when no bridge can do it", async () => {
    await expect(update.installUpdate()).rejects.toMatchObject({ code: "NOT_CONNECTED" });
    expect(store.update).toMatchObject({ installing: false });
  });
});
