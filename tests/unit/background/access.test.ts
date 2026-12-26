import { TOOLS, type ToolDef } from "@helm/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { loadBackground, tick } from "../../support/background.ts";

const bg = await loadBackground();
const { fake, store, executor, control } = bg;
const { REGISTRY } = await import("../../../packages/extension/src/background/tools/index.ts");
const { changesOf } = await import("../../../packages/extension/src/background/tools/types.ts");
const { decide } = await import("../../../packages/extension/src/background/services/approvals.ts");
const session = { id: "s1", label: "Agent A" };
const exec = (tool: string, args: Record<string, unknown> = {}) => executor.execute(tool, args, { id: crypto.randomUUID(), session });
const HOUR = 3600_000;

beforeEach(() => {
  bg.reset();
  store.hourGrants.clear();
  store.settings.readOnlySites = [];
  fake.respond(async () => ({
    ok: true,
    data: {
      ...{ text: "page text", source: "body", url: "https://shop.test/", title: "Shop", pdf: false },
      ...{ nodes: [], viewport: { width: 800, height: 600 }, scroll: { y: 0, maxY: 0 } },
    },
  }));
});

async function answer(d: "once" | "hour" | "always" | "deny") {
  for (let i = 0; i < 100 && !store.approvals.size; i++) await tick(2);
  const a = [...store.approvals.values()][0];
  if (!a) throw new Error("nobody asked");
  decide(a.id, d);
  return a;
}

describe("read-only sites", () => {
  it("refuses what changes something and lets the agent look", async () => {
    store.settings.readOnlySites = ["shop.test"];
    const t = bg.ownedTab({ url: "https://www.shop.test/cart" });
    for (const [tool, args] of [
      ["browser_click", { label: "Buy" }],
      ["browser_type", { label: "Name", text: "x" }],
      ["browser_press", { key: "Enter" }],
      ["browser_eval", { code: "1" }],
      ["browser_emulate", { permissions: ["geolocation"] }],
      ["browser_dialogs", { policy: "accept" }],
      ["browser_wait_for", { fn: "() => true" }],
      ["browser_storage", { area: "local", action: "clear" }],
    ] as const)
      await expect(exec(tool, { tabId: t.id, ...args }), tool).rejects.toMatchObject({
        code: "DENIED",
        message: expect.stringContaining("www.shop.test is on the user's read-only list"),
      });
    expect((await exec("browser_read", { tabId: t.id })).text).toContain("page text");
    // a batch is judged step by step
    const r = await exec("browser_batch", {
      tabId: t.id,
      steps: [{ tool: "browser_read" }, { tool: "browser_click", args: { label: "Buy" } }],
    }).catch((e) => e);
    expect(`${r.text ?? r.message}`).toMatch(/read-only list/);
    // other sites are not affected
    const other = bg.ownedTab({ url: "https://notshop.test/" });
    const click = await exec("browser_click", { tabId: other.id, label: "Buy" }).catch((e) => e);
    expect(click.code).not.toBe("DENIED");
  });

  it("covers every tool that acts on a page, unless it says it changes nothing", () => {
    const harmless = TOOLS.filter(
      (d: ToolDef) => !d.readOnly && !changesOf((REGISTRY as Record<string, unknown>)[d.name] as never, d, { action: "list" } as never),
    ).map((d) => d.name);
    // a new tool that lands here has to belong here
    expect(harmless.sort()).toEqual(
      [
        "browser_batch",
        "browser_checkpoint",
        "browser_deep_mode",
        "browser_dialogs",
        "browser_emulate",
        "browser_flow",
        "browser_focus",
        "browser_history",
        "browser_hover",
        "browser_memory",
        "browser_navigate",
        "browser_network",
        "browser_pdf",
        "browser_scroll",
        "browser_storage",
        "browser_tab_close",
        "browser_tab_focus",
        "browser_tab_move",
        "browser_tab_update",
        "browser_throttle",
        "browser_wait_for",
        "browser_watch",
      ].sort(),
    );
  });

  it("keeps the site's cookies as they are, also through a parent domain", async () => {
    const { requireWritable } = await import("../../../packages/extension/src/background/services/cookies.ts");
    store.settings.readOnlySites = ["app.shop.test"];
    expect(() => requireWritable([{ domain: "app.shop.test", hostOnly: true }])).toThrow(/read-only/);
    expect(() => requireWritable([{ domain: ".shop.test" }])).toThrow(/read-only/);
    expect(() => requireWritable([{ domain: "shop.test", hostOnly: true }, { domain: ".blog.test" }])).not.toThrow();
  });
});

describe("a site for one hour", () => {
  it("covers the site's tabs, is not a permanent grant, and ends", async () => {
    const t = fake.addTab({ url: "https://mail.test/inbox" });
    const other = fake.addTab({ url: "https://mail.test/sent" });
    const p = exec("browser_tab_claim", { tabId: t.id });
    expect(await answer("hour")).toMatchObject({ kind: "claim" });
    expect((await p).text).toMatch(/^Granted \(this site, for one hour\)/);
    await exec("browser_read", { tabId: other.id });
    expect(store.grants.size).toBe(0);
    expect(store.peek(t.id)?.grantOnce).toBe(false);
    await store.persist();
    const saved = fake.chrome.storage.local.data as { grants: string[]; hourGrants: [string, number][] };
    expect(saved.grants).toEqual([]);
    expect(saved.hourGrants[0]?.[0]).toBe("https://mail.test");

    await control.endHourGrants(Date.now() + HOUR - 60_000);
    expect(store.isSiteGranted("https://mail.test/")).toBe(true);
    // the check itself knows the time, the sweep only tidies up
    store.hourGrants.set("https://mail.test", Date.now() - 1);
    expect(store.grantedSites()).toEqual([]);
    await expect(exec("browser_read", { tabId: t.id })).rejects.toMatchObject({ code: "NEED_GRANT" });
    await control.endHourGrants();
    expect(store.hourGrants.size).toBe(0);
  });

  it("can be taken back before", async () => {
    store.hourGrants.set("https://mail.test", Date.now() + HOUR);
    await control.revokeOrigin("https://mail.test");
    expect(store.isSiteGranted("https://mail.test/")).toBe(false);
  });

  it("is no answer to a question about one action", async () => {
    const { requestApproval } = await import("../../../packages/extension/src/background/services/approvals.ts");
    const t = bg.ownedTab();
    const p = requestApproval("risky", t.id);
    await answer("hour");
    expect(await p).toBe("once");
  });
});

describe("what a call is doing", () => {
  it("is told to the bridge while it runs, without saved secrets", async () => {
    const secrets = await import("../../../packages/extension/src/background/services/secrets.ts");
    await secrets.saveSecret({ name: "pin", value: "s3cret-value", sites: ["shop.test"] });
    const t = bg.ownedTab({ url: "https://shop.test/" });
    const sent: { type: string; id: string; text?: string }[] = [];
    executor.handleCall(
      {
        type: "call",
        id: "c1",
        tool: "browser_batch",
        args: { tabId: t.id, steps: [{ tool: "browser_read" }, { tool: "browser_read" }] },
        timeoutMs: 5000,
        session,
      },
      { send: (f) => void sent.push(f as never) },
    );
    for (let i = 0; i < 200 && !sent.some((f) => f.type === "result"); i++) await tick(5);
    expect(sent[0]).toEqual({ type: "progress", id: "c1", text: "Step 1/2: read" });
    expect(sent.at(-1)?.type).toBe("result");
    expect(JSON.stringify(sent)).not.toContain("s3cret-value");
  });
});

describe("reading a page that shows a saved secret", () => {
  it("never gives a part of it, wherever the text is cut", async () => {
    const secrets = await import("../../../packages/extension/src/background/services/secrets.ts");
    const value = "sk-live-Zq9x7Kp2Lm4";
    await secrets.saveSecret({ name: "Key", value, sites: ["shop.test"] });
    // the value straddles character 100, where the second call cuts
    const whole = `${"-".repeat(91)} key: ${value} end`;
    fake.respond(async () => ({ ok: true, data: { text: whole, source: "body", url: "https://shop.test/", title: "Shop", pdf: false } }));
    const t = bg.ownedTab({ url: "https://shop.test/" });
    for (const args of [{ offset: 105 }, { maxChars: 100 }, { offset: 100, maxChars: 500 }, {}]) {
      const r = await exec("browser_read", { tabId: t.id, ...args });
      expect(r.text).not.toMatch(/sk-live|Zq9x|7Kp2|Lm4/);
    }
    await secrets.deleteSecret("Key");
  });
});
