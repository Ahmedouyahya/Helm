import { compareVersions } from "@helm/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadBackground, tick } from "../../support/background.ts";

const { fake, store, reset, ownedTab } = await loadBackground();
const secrets = await import("../../../packages/extension/src/background/services/secrets.ts");
const watch = await import("../../../packages/extension/src/background/services/watch.ts");
const { sessionsThere, sessionsLost } = await import("../../../packages/extension/src/background/core/sessions.ts");
const update = await import("../../../packages/extension/src/background/services/update.ts");

beforeEach(reset);

describe("secrets", () => {
  beforeEach(async () => {
    for (const s of secrets.listSecrets()) await secrets.deleteSecret(s.name);
    await secrets.saveSecret({ name: "Shop login", value: "hunter2-Zq9", sites: ["https://shop.test/login", "*.pay.test"], note: "shop" });
  });

  it("lists names, notes and sites, never values", () => {
    expect(secrets.listSecrets()).toEqual([{ name: "Shop login", sites: ["shop.test", "*.pay.test"], note: "shop" }]);
    expect(JSON.stringify(secrets.listSecrets())).not.toContain("hunter2");
  });

  it("gives the value only for pages on an allowed site", () => {
    expect(secrets.secretFor("shop login", ["https://shop.test/a"])).toEqual({ value: "hunter2-Zq9", sites: ["shop.test", "*.pay.test"] });
    expect(secrets.secretFor("Shop login", ["https://www.shop.test/a", "https://a.pay.test/frame"]).value).toBe("hunter2-Zq9");
    expect(() => secrets.secretFor("Shop login", ["https://evil.test/"])).toThrow(/may not be typed on evil\.test/);
    // an allowed tab with a field inside someone else's frame is refused too
    expect(() => secrets.secretFor("Shop login", ["https://shop.test/", "https://evil.test/frame"])).toThrow(/evil\.test/);
    expect(() => secrets.secretFor("Shop login", ["https://notshop.test/"])).toThrow(/DENIED|may not/);
    expect(() => secrets.secretFor("Shop login", [undefined])).toThrow(/may not/);
    expect(() => secrets.secretFor("Shop login", ["file:///etc/passwd"])).toThrow(/may not/);
    expect(() => secrets.secretFor("missing", ["https://shop.test/"])).toThrow(/no secret named/);
    // plain http is only accepted on this machine, and a look-alike host is not the site
    expect(() => secrets.secretFor("Shop login", ["http://shop.test/a"])).toThrow(/may not/);
    expect(() => secrets.secretFor("Shop login", ["https://evilshop.test/"])).toThrow(/may not/);
  });

  it("binds only to real sites: no whole endings, and an IP address matches only itself", async () => {
    await expect(secrets.saveSecret({ name: "x", value: "v", sites: ["com"] })).rejects.toThrow(/not a site/);
    await expect(secrets.saveSecret({ name: "x", value: "v", sites: ["*.com"] })).rejects.toThrow(/not a site/);
    await secrets.saveSecret({ name: "Router", value: "admin-pass-1", sites: ["127.0.0.1", "0.1.1"] });
    expect(secrets.secretFor("Router", ["http://127.0.0.1:8080/"]).value).toBe("admin-pass-1");
    expect(() => secrets.secretFor("Router", ["https://10.0.1.1/"])).toThrow(/may not/);
  });

  it("does not tell a right guess at part of a secret from a wrong one", async () => {
    await secrets.saveSecret({ name: "Key", value: "sk-live-Zq9x7Kp2", sites: ["shop.test"] });
    // the agent writes these itself and reads them back, in a search that found nothing for one
    for (const guess of ['No visible text matches "sk-live-Zq9x…".', "sk-l…", "sk-live-Zq9x7Kp…"])
      expect(secrets.scrubSecrets(guess)).toBe(guess);
  });

  it("scrubs a short secret that sits inside a longer one without breaking the longer one", async () => {
    await secrets.saveSecret({ name: "Part", value: "hunter2", sites: ["shop.test"] });
    expect(secrets.scrubSecrets("a hunter2-Zq9 b hunter2 c")).toBe("a [secret:Shop login] b [secret:Part] c");
  });

  it("scrubs the value from results in plain, URL-encoded and JSON-escaped form", async () => {
    await secrets.saveSecret({ name: "Card", value: 'ab "c" d/e', sites: ["shop.test"] });
    expect(secrets.scrubSecrets('value: hunter2-Zq9 and "hunter2-Zq9"')).toBe('value: [secret:Shop login] and "[secret:Shop login]"');
    expect(secrets.scrubSecrets(`?q=${encodeURIComponent('ab "c" d/e')}`)).toBe("?q=[secret:Card]");
    expect(secrets.scrubSecrets(JSON.stringify({ v: 'ab "c" d/e' }))).toBe('{"v":"[secret:Card]"}');
    expect(secrets.scrubSecrets("nothing here")).toBe("nothing here");
  });

  it("scrubs form-encoded, lowercase-hex, fully encoded and HTML-escaped forms too", async () => {
    const v = "p@ss w0rd!(x)";
    await secrets.saveSecret({ name: "Bank", value: v, sites: ["shop.test"] });
    const form = new URLSearchParams({ pw: v }).toString();
    expect(secrets.scrubSecrets(form)).toBe("pw=[secret:Bank]");
    expect(secrets.scrubSecrets(form.replace(/%[0-9A-F]{2}/g, (h) => h.toLowerCase()))).toBe("pw=[secret:Bank]");
    expect(secrets.scrubSecrets(encodeURIComponent(v).toLowerCase())).toBe("[secret:Bank]");
    expect(secrets.scrubSecrets(Array.from(v, (c) => (/[a-z0-9]/i.test(c) ? c : `%${c.charCodeAt(0).toString(16)}`)).join(""))).toBe(
      "[secret:Bank]",
    );
    expect(secrets.scrubSecrets("<b>p@ss w0rd!(x)</b>")).toBe("<b>[secret:Bank]</b>");
  });

  it("hides a saved secret in a captured request body whatever the field is called", async () => {
    const { redactBody } = await import("../../../packages/extension/src/background/services/privacy.ts");
    await secrets.saveSecret({ name: "Bank", value: "p@ss w0rd!(x)", sites: ["shop.test"] });
    const form = redactBody(`user=ada&q=${new URLSearchParams({ x: "p@ss w0rd!(x)" }).toString().slice(2)}`) ?? "";
    expect(form).toMatch(/^user=ada&q=/);
    expect(form).not.toContain("w0rd");
    const json = redactBody(JSON.stringify({ user: "ada", field_7: "p@ss w0rd!(x)" })) ?? "";
    expect(json).toContain('"user":"ada"');
    expect(json).not.toContain("w0rd");
  });

  it("refuses a value too short to be scrubbed, rather than keeping one it cannot hide", async () => {
    await expect(secrets.saveSecret({ name: "Pin", value: "12", sites: ["shop.test"] })).rejects.toThrow(/at least 4 characters/);
    expect(secrets.listSecrets().map((s) => s.name)).not.toContain("Pin");
  });

  it("binds a plain host to itself and www, and never to an ending many sites share", async () => {
    const { secretHostMatches, isSecretSite } = await import("../../../packages/shared/src/text.ts");
    expect(secretHostMatches("shop.test", "shop.test")).toBe(true);
    expect(secretHostMatches("www.shop.test", "shop.test")).toBe(true);
    expect(secretHostMatches("evil.shop.test", "shop.test")).toBe(false);
    expect(secretHostMatches("a.pay.test", "*.pay.test")).toBe(true);
    for (const bad of ["com", "*.com", "co.uk", "*.co.uk", "*.github.io", "github.io", "*.com.au"])
      expect(isSecretSite(bad), bad).toBe(false);
    expect(isSecretSite("me.github.io")).toBe(true);
    expect(secretHostMatches("other.github.io", "me.github.io")).toBe(false);
    await expect(secrets.saveSecret({ name: "X", value: "long-enough", sites: ["*.co.uk"] })).rejects.toThrow(/not a site/);
  });

  it("validates what it is given, keeps the old value on an edit, and survives a restart", async () => {
    await expect(secrets.saveSecret({ name: "x", value: "v", sites: [] })).rejects.toThrow(/at least one site/);
    await expect(secrets.saveSecret({ name: "x", value: "v", sites: ["not a site"] })).rejects.toThrow(/not a site/);
    await expect(secrets.saveSecret({ name: "bad/name", value: "v", sites: ["a.test"] })).rejects.toThrow(/short name/);
    await expect(secrets.saveSecret({ name: "New", sites: ["a.test"] })).rejects.toThrow(/Enter the value/);
    await secrets.saveSecret({ name: "Shop login", sites: ["other.test"] });
    expect(secrets.secretFor("Shop login", ["https://other.test/"]).value).toBe("hunter2-Zq9");
    expect((await chrome.storage.local.get("secrets")).secrets).toHaveLength(1);
    expect(await secrets.deleteSecret("Shop login")).toEqual([]);
  });
});

describe("watches", () => {
  const signal = () => new AbortController().signal;
  const holder = (id: string, label = "Agent") => ({ agent: label, session: { id, label } });
  const me = holder("s1");
  beforeEach(async () => {
    await watch.stopWatches();
    fake.respond(async () => ({ ok: true, data: { found: true, lines: 3 } }));
  });

  it("queues what the page reports and hands it to the next wait, once", async () => {
    const t = ownedTab({ url: "https://chat.test/", title: "Chat" });
    const started = await watch.startWatch(t.id, me, { name: "inbox" });
    const id = /as (w\d+)/.exec(started)?.[1];
    expect(store.watches).toMatchObject([{ id, name: "inbox", tabId: t.id, pending: 0 }]);
    await watch.onWatchEvent(t.id, t.url, id, ["Ada: hello", 7, "Bob: hi"], 2);
    expect(store.watches[0]).toMatchObject({ seen: 1, pending: 1 });
    const text = await watch.waitForWatch(undefined, 50, signal());
    expect(text).toContain("+ Ada: hello");
    expect(text).toContain("+ Bob: hi");
    expect(text).toContain("(and 2 more lines)");
    expect(text).toContain("untrusted");
    expect(await watch.waitForWatch(id, 20, signal())).toMatch(/Nothing new/);
  });

  it("wakes a blocked wait when a change arrives, and ends it when the call is cancelled", async () => {
    const t = ownedTab({ url: "https://chat.test/" });
    const id = /as (w\d+)/.exec(await watch.startWatch(t.id, me, {}))?.[1];
    const waiting = watch.waitForWatch(id, 5000, signal());
    await tick(10);
    await watch.onWatchEvent(t.id, t.url, id, ["new message"], 0);
    expect(await waiting).toContain("+ new message");
    const ctrl = new AbortController();
    const cancelled = watch.waitForWatch(id, 5000, ctrl.signal);
    await tick(5);
    ctrl.abort(new Error("stopped"));
    await expect(cancelled).rejects.toThrow(/stopped/);
  });

  it("ignores reports for unknown watches or other tabs, and drops a watch whose tab lost its grant", async () => {
    const t = ownedTab({ url: "https://chat.test/" });
    const other = ownedTab({ url: "https://other.test/" });
    const id = /as (w\d+)/.exec(await watch.startWatch(t.id, me, {}))?.[1];
    await watch.onWatchEvent(other.id, other.url, id, ["forged"], 0);
    await watch.onWatchEvent(t.id, t.url, "w999", ["forged"], 0);
    expect(store.watches[0]?.pending).toBe(0);
    store.meta(t.id).owned = false;
    await watch.onWatchEvent(t.id, t.url, id, ["after revoke"], 0);
    expect(store.watches).toEqual([]);
  });

  it("does not follow its tab to another site, and collects nothing while the user has stopped the agent", async () => {
    const t = ownedTab({ url: "https://chat.test/" });
    const id = /as (w\d+)/.exec(await watch.startWatch(t.id, me, {}))?.[1];
    store.paused = true;
    await watch.onWatchEvent(t.id, t.url, id, ["typed while paused"], 0);
    store.paused = false;
    expect(store.watches[0]).toMatchObject({ pending: 0, seen: 0 });
    // the same tab, now on a different site
    await watch.onWatchEvent(t.id, "https://bank.test/", id, ["balance 1,000"], 0);
    expect(store.watches).toEqual([]);
    const again = /as (w\d+)/.exec(await watch.startWatch(t.id, me, {}))?.[1];
    expect(again).toBeTruthy();
    (fake.tabs.get(t.id) as { url: string }).url = "https://elsewhere.test/";
    await watch.rearmWatches(t.id);
    expect(store.watches).toEqual([]);
  });

  it("gives each agent its own news, and lets it end only its own watches", async () => {
    const [a, b] = [ownedTab({ url: "https://a.test/" }), ownedTab({ url: "https://b.test/" })];
    const other = holder("s2", "Other");
    const mine = /as (w\d+)/.exec(await watch.startWatch(a.id, me, {}))?.[1];
    const theirs = /as (w\d+)/.exec(await watch.startWatch(b.id, other, {}))?.[1];
    const waiting = watch.waitForWatch(undefined, 60, signal(), me);
    await tick(5);
    await watch.onWatchEvent(b.id, b.url, theirs, ["for the other one"], 0);
    expect(await waiting).toMatch(/Nothing new/);
    expect(await watch.waitForWatch(undefined, 20, signal(), other)).toContain("for the other one");
    expect(await watch.listWatches(me)).toMatch(/started by Other, not yours/);
    expect(await watch.stopWatches(undefined, me)).toBe(1);
    expect(store.watches.map((w) => w.id)).toEqual([theirs]);
    // the same agent after a restart has a new session, and finds what it left
    await watch.stopWatches(theirs);
    await watch.startWatch(a.id, me, {});
    vi.useFakeTimers({ toFake: ["Date"] });
    sessionsThere(["s3"], true);
    vi.advanceTimersByTime(5000);
    expect(await watch.stopWatches(undefined, holder("s3"))).toBe(1);
    vi.useRealTimers();
    sessionsLost();
    expect(mine).toBeTruthy();
  });

  it("keeps a watch from another agent also by its id, and from one of the same name that runs next to it", async () => {
    const t = ownedTab({ url: "https://a.test/" });
    const id = /as (w\d+)/.exec(await watch.startWatch(t.id, me, {}))?.[1];
    await watch.onWatchEvent(t.id, t.url, id, ["private"], 0);
    const other = holder("s9", "Other");
    await expect(watch.waitForWatch(id, 10, signal(), other)).rejects.toThrow(/started by Agent in another session/);
    expect(await watch.stopWatches(id, other)).toBe(0);
    // two sessions of one agent: nobody says that the first is gone, or it is there, or not everybody has said
    const twin = holder("twin");
    expect(await watch.stopWatches(undefined, twin)).toBe(0);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      sessionsThere(["s1", "twin"], true);
      vi.advanceTimersByTime(60_000);
      expect(await watch.stopWatches(id, twin)).toBe(0);
      await expect(watch.waitForWatch(id, 10, signal(), twin)).rejects.toThrow(/another session/);
      sessionsThere(["twin"], false);
      vi.advanceTimersByTime(60_000);
      expect(await watch.stopWatches(id, twin)).toBe(0);
      // the bridge says it left: what it was watching is the next one's, but not another agent's
      sessionsThere(["twin", "s9"], true);
      vi.advanceTimersByTime(60_000);
      await expect(watch.waitForWatch(id, 10, signal(), other)).rejects.toThrow(/another session/);
      expect(await watch.waitForWatch(id, 10, signal(), twin)).toContain("private");
    } finally {
      vi.useRealTimers();
      sessionsLost();
    }
    // the user's button
    expect(await watch.stopWatches(id)).toBe(1);
  });

  it("gives the other bridges a moment to come back before their agents count as gone", async () => {
    const t = ownedTab({ url: "https://a.test/" });
    await watch.startWatch(t.id, me, {});
    // the process that held the port ended; the second agent's bridge is back a little later
    sessionsThere(["twin"], true);
    const stopping = watch.stopWatches(undefined, holder("twin"));
    await tick(50);
    sessionsThere(["s1", "twin"], true);
    expect(await stopping).toBe(0);
    // the built-in assistant is no bridge's business
    await watch.startWatch(t.id, holder("assistant", "Assistant"), {});
    expect(await watch.stopWatches(undefined, holder("twin", "Assistant"))).toBe(0);
    sessionsLost();
  });

  it("tells a page that loads again what it had shown, and another page of the site nothing", async () => {
    const t = ownedTab({ url: "https://shop.test/orders" });
    const asked: { base?: number[] }[] = [];
    fake.respond(async (_tab, m) => {
      const { op, args } = m as unknown as { op: string; args: { base?: number[] } };
      if (op === "watch") asked.push(args);
      return { ok: true, data: { found: true, lines: 2, seen: [1, 2] } };
    });
    const id = /as (w\d+)/.exec(await watch.startWatch(t.id, me, {}))?.[1];
    await watch.onWatchEvent(t.id, t.url, id, ["new"], 0, [3]);
    // what the user does after Stop is not collected, and is not news later either
    store.paused = true;
    await watch.onWatchEvent(t.id, t.url, id, ["private"], 0, [4]);
    store.paused = false;
    await watch.rearmWatches(t.id);
    (fake.tabs.get(t.id) as { url: string }).url = "https://shop.test/settings";
    await watch.rearmWatches(t.id);
    expect(asked.map((a) => a.base)).toEqual([undefined, [1, 2, 3, 4], undefined]);
  });

  it("ends with its tab, and limits how many run at once", async () => {
    const t = ownedTab({ url: "https://chat.test/" });
    for (let i = 0; i < 8; i++) await watch.startWatch(t.id, me, {});
    await expect(watch.startWatch(t.id, me, {})).rejects.toThrow(/Already watching 8/);
    watch.forgetWatchTab(t.id);
    expect(store.watches).toEqual([]);
    await expect(watch.waitForWatch(undefined, 10, signal())).rejects.toThrow(/Nothing is being watched/);
  });
});

describe("update check", () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = (routes: Record<string, [number, unknown]>) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const hit = Object.entries(routes).find(([k]) => url.includes(k));
        const [status, body] = hit?.[1] ?? [404, null];
        return { ok: status < 400, status, json: async () => body };
      }),
    );

  it("orders versions numerically", () => {
    expect(compareVersions("0.10.0", "0.9.9")).toBeGreaterThan(0);
    expect(compareVersions("v1.2", "1.2.0")).toBe(0);
    expect(compareVersions("0.1.0", "0.1.1")).toBeLessThan(0);
  });

  it("reports a newer release and how to install it", async () => {
    answer({ "releases/latest": [200, { tag_name: "v9.0.0", html_url: "https://github.com/x/y/releases/tag/v9.0.0" }] });
    const u = await update.checkUpdate();
    expect(u).toMatchObject({ latest: "9.0.0", newer: true });
    expect(update.updateText(u)).toMatch(/Helm 9\.0\.0 is available[\s\S]*browser_update \{action:"install"\}[\s\S]*npm run update/);
  });

  it("falls back to the main branch before the first release, and says so when up to date", async () => {
    answer({ "releases/latest": [404, null], "package.json": [200, { version: "0.0.1" }] });
    const u = await update.checkUpdate();
    expect(u.newer).toBe(false);
    expect(update.updateText(u)).toMatch(/is the newest version/);
  });

  it("explains a failed check instead of throwing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
    const u = await update.checkUpdate();
    expect(u.error).toMatch(/Could not reach GitHub: offline/);
    answer({});
    expect((await update.checkUpdate()).error).toMatch(/No published version/);
  });
});
