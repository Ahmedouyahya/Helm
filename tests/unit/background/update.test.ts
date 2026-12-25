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
        if (String(u).includes("releases")) github(u);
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

  const HOUR = 3600_000;

  it("takes a version pushed to main that has no release of its own", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: string) => ({
        ok: true,
        status: 200,
        json: async () => (u.endsWith("build.json") ? { build } : u.includes("releases") ? { tag_name: "v0.0.1" } : { version: "9.1.0" }),
      })),
    );
    expect(await update.checkUpdate()).toMatchObject({ latest: "9.1.0", newer: true });
  });

  it("asks GitHub every few hours, and never when the user turned that off", async () => {
    store.settings.updates = "off";
    await update.updateTick();
    expect(github).not.toHaveBeenCalled();
    store.settings.updates = "notify";
    const now = Date.now();
    await update.updateTick(now);
    await update.updateTick(now + 5 * HOUR);
    expect(github).toHaveBeenCalledTimes(1);
    expect(store.update.latest).toBe("9.0.0");
    await update.updateTick(now + 7 * HOUR);
    expect(github).toHaveBeenCalledTimes(2);
  });

  it("is automatic unless the user chose something else, also where the old default was saved", async () => {
    const { migrateSettings } = await import(`${SRC}/core/store.ts`);
    expect(store.settings.updates).toBe("auto");
    expect(migrateSettings({ updates: "off", port: 9000 })).toMatchObject({ updates: "auto", port: 9000 });
    expect(migrateSettings({ updates: "notify" }).updates).toBe("notify");
    // turned off after that, it stays off
    expect(migrateSettings({ updates: "off", rev: 1 }).updates).toBe("off");
  });

  it("asks again soon when a new version could not be installed yet", async () => {
    const now = Date.now();
    // no bridge is connected here
    await update.updateTick(now);
    expect(store.update).toMatchObject({ latest: "9.0.0" });
    expect(store.update.installing).toBeFalsy();
    await update.updateTick(now + 5 * 60_000);
    expect(github).toHaveBeenCalledTimes(1);
    await update.updateTick(now + 16 * 60_000);
    expect(github).toHaveBeenCalledTimes(2);
  });

  describe("a new build on disk", () => {
    const reload = vi.fn();
    const port = {} as chrome.runtime.Port;
    /** Did a tick at this time reload the extension? */
    const loads = async (now = Date.now()) => {
      reload.mockClear();
      (chrome.runtime as unknown as { reload(): void }).reload = reload;
      await update.updateTick(now);
      await new Promise((r) => setTimeout(r, 450));
      return reload.mock.calls.length > 0;
    };
    beforeEach(() => {
      build = `next-${Math.random()}`;
    });

    it("is loaded by itself when nobody uses Helm, once", async () => {
      expect(await loads()).toBe(true);
      // it did not become the running one: not over and over
      expect(await loads()).toBe(false);
      build = "yet another";
      expect(await loads()).toBe(true);
    });

    it("waits for the panel and the assistant's chat, but not forever", async () => {
      const now = Date.now();
      store.panels.add(port);
      store.panelAt = now;
      expect(await loads(now + 60_000)).toBe(false);
      await chrome.storage.session.set({ assistantChat: { items: [{}], at: now } });
      expect(await loads(now + 11 * 60_000)).toBe(false);
      expect(await loads(now + 9 * HOUR)).toBe(true);
    });

    it("waits for a running call, and stays a button when updates are not automatic", async () => {
      store.setRunning("r", { tool: "browser_read", summary: "Reading", started: Date.now() });
      expect(await loads()).toBe(false);
      store.clearRunning("r");
      store.settings.updates = "notify";
      expect(await loads()).toBe(false);
      expect(store.update.ready).toBe(true);
    });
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
