import { HelmError, VERSION } from "@helm/shared";
import { beforeEach, describe, expect, it } from "vitest";
import type { NetEntry } from "../../../packages/extension/src/common/types.ts";
import { loadBackground, tick } from "../../support/background.ts";

const bg = await loadBackground();
const { fake, store } = bg;
const cdp = await import("../../../packages/extension/src/background/services/cdp.ts");
const deep = await import("../../../packages/extension/src/background/services/deep/lifecycle.ts");
const { InterceptRules } = await import("../../../packages/extension/src/background/services/deep/intercept.ts");
const network = await import("../../../packages/extension/src/background/services/network.ts");
const approvals = await import("../../../packages/extension/src/background/services/approvals.ts");
const { compileUrlPattern, matchUrl } = await import("../../../packages/extension/src/background/services/url-pattern.ts");
const { blockedCdpMethod } = await import("../../../packages/extension/src/background/tools/power.ts");
const { browserInfo } = await import("../../../packages/extension/src/background/core/browser-info.ts");
const { shotsWithin } = await import("../../../packages/extension/src/background/core/store.ts");

cdp.initCdpEvents();
deep.initDeep();
network.initWebRequest();
beforeEach(() => bg.reset());

describe("debugger sessions", () => {
  it("shares one attach between concurrent callers", async () => {
    const t = bg.ownedTab();
    await Promise.all([cdp.attach(t.id), cdp.attach(t.id), deep.enableDeep(t.id)]);
    expect(cdp.isAttached(t.id)).toBe(true);
    expect(store.meta(t.id).deep).toBe(true);
  });

  it("our own detach ends the session and its listeners (Chrome sends no onDetach for it)", async () => {
    const t = bg.ownedTab();
    await deep.enableDeep(t.id);
    const seen: string[] = [];
    cdp.onEvent(t.id, (m) => seen.push(m));
    await deep.disableDeep(t.id);
    expect(store.meta(t.id).deep).toBe(false);
    fake.ev.debuggerEvent.dispatch({ tabId: t.id }, "Page.loadEventFired", {});
    expect(seen).toEqual([]);
    expect(() => cdp.onEvent(t.id, () => {})).toThrow(HelmError);
  });

  it("re-enabling deep mode starts clean (domains and capture listener are set up again)", async () => {
    const t = bg.ownedTab();
    const enabled: string[] = [];
    fake.chrome.debugger.handler = (_tab, method) => {
      if (method.endsWith(".enable")) enabled.push(method);
      return {};
    };
    await network.startCapture(t.id);
    await deep.enableDeep(t.id);
    await deep.disableDeep(t.id);
    enabled.length = 0;
    await deep.enableDeep(t.id);
    expect(enabled).toEqual(expect.arrayContaining(["Page.enable", "Network.enable"]));
    network.stopCapture(t.id);
  });

  it("a session the browser lost is forgotten, and the tab no longer claims deep mode", async () => {
    const t = bg.ownedTab();
    await deep.enableDeep(t.id);
    fake.ev.debuggerDetach.dispatch({ tabId: t.id }, "canceled_by_user");
    expect(cdp.isAttached(t.id)).toBe(false);
    expect(store.meta(t.id).deep).toBe(false);
    await expect(cdp.cdp(t.id, "Runtime.evaluate")).rejects.toMatchObject({ code: "DEEP_MODE_REQUIRED" });
  });

  it("answers dialogs only while an agent call holds the tab", async () => {
    const { enterLane, leaveLane } = await import("../../../packages/extension/src/background/core/cancellation.ts");
    const t = bg.ownedTab();
    const handled: unknown[] = [];
    fake.chrome.debugger.handler = (_tab, method, params) => {
      if (method === "Page.handleJavaScriptDialog") handled.push(params);
      return {};
    };
    await deep.enableDeep(t.id);
    fake.ev.debuggerEvent.dispatch({ tabId: t.id }, "Page.javascriptDialogOpening", { type: "confirm" });
    await tick();
    expect(handled).toHaveLength(0);
    const signal = new AbortController().signal;
    enterLane(t.id, signal);
    fake.ev.debuggerEvent.dispatch({ tabId: t.id }, "Page.javascriptDialogOpening", { type: "confirm" });
    await tick();
    leaveLane(t.id, signal);
    expect(handled).toEqual([expect.objectContaining({ accept: true })]);
  });
});

describe("interception rules", () => {
  it("enables Fetch with the first rule and disables it with the last", async () => {
    const t = bg.ownedTab();
    const calls: string[] = [];
    fake.chrome.debugger.handler = (_tab, method) => {
      calls.push(method);
      return {};
    };
    await cdp.attach(t.id);
    const rules = new InterceptRules();
    const r = await rules.add(t.id, { url: "*/api/*", do: "block" });
    expect(rules.match(t.id, "https://x.test/api/users")?.id).toBe(r.id);
    expect(rules.match(t.id, "https://x.test/other")).toBeUndefined();
    expect(await rules.remove(t.id, r.id)).toBe(true);
    expect(calls.filter((c) => c.startsWith("Fetch."))).toEqual(["Fetch.enable", "Fetch.disable"]);
    expect(await rules.remove(t.id, "nope")).toBe(false);
  });

  it("refuses an invalid regex and a redirect without a target", async () => {
    const t = bg.ownedTab();
    await cdp.attach(t.id);
    const rules = new InterceptRules();
    await expect(rules.add(t.id, { url: "/(/", do: "block" })).rejects.toMatchObject({ code: "INVALID_ARGS" });
    await expect(rules.add(t.id, { url: "*", do: "redirect" })).rejects.toMatchObject({ code: "INVALID_ARGS" });
  });

  it("never leaves a paused request paused", async () => {
    const t = bg.ownedTab();
    const calls: { method: string; params: unknown }[] = [];
    fake.chrome.debugger.handler = (_tab, method, params) => {
      calls.push({ method, params });
      if (method === "Fetch.fulfillRequest") throw new Error("boom");
      return {};
    };
    await cdp.attach(t.id);
    const rules = new InterceptRules();
    await rules.add(t.id, { url: "mock.json", do: "mock", body: "{}" });
    await rules.onPaused(t.id, { requestId: "1", request: { url: "https://x.test/mock.json" } });
    await rules.onPaused(t.id, { requestId: "2", request: { url: "https://x.test/other" } });
    const continued = calls.filter((c) => c.method === "Fetch.continueRequest").map((c) => (c.params as { requestId: string }).requestId);
    expect(continued).toEqual(["1", "2"]);
  });
});

describe("network helpers", () => {
  const entry = (over: Partial<NetEntry>): NetEntry => ({
    id: "1",
    tabId: 1,
    url: "https://a.test/api",
    method: "GET",
    type: "fetch",
    started: 0,
    source: "cdp",
    ...over,
  });

  it("filters by type, url pattern, status and method", () => {
    const list = [
      entry({ id: "a", status: 200 }),
      entry({ id: "b", status: 404, url: "https://a.test/x.js", type: "script" }),
      entry({ id: "c", method: "POST", status: 500 }),
    ];
    const ids = (f: Parameters<typeof network.filterEntries>[1]) => network.filterEntries(list, f).map((e) => e.id);
    expect(ids({ type: "xhr" })).toEqual(["a", "c"]);
    expect(ids({ url: "*.js" })).toEqual(["b"]);
    expect(ids({ status: "4xx" })).toEqual(["b"]);
    expect(ids({ status: ">=400" })).toEqual(["b", "c"]);
    expect(ids({ method: "post" })).toEqual(["c"]);
  });

  it("never records credentials in captured headers", () => {
    const h = network.redactHeaders({
      Cookie: "sid=1",
      "set-cookie": "a=b",
      Authorization: "Bearer x",
      "Proxy-Authorization": "y",
      Accept: "*/*",
    });
    expect(h).toEqual({
      Cookie: network.REDACTED,
      "set-cookie": network.REDACTED,
      Authorization: network.REDACTED,
      "Proxy-Authorization": network.REDACTED,
      Accept: "*/*",
    });
  });

  it("redacts credentials arriving through deep-mode capture", async () => {
    const t = bg.ownedTab();
    await network.startCapture(t.id);
    await deep.enableDeep(t.id);
    fake.ev.debuggerEvent.dispatch({ tabId: t.id }, "Network.requestWillBeSent", {
      requestId: "r1",
      type: "Fetch",
      request: { url: "https://third.party/api", method: "GET", headers: { Cookie: "secret=1" } },
    });
    fake.ev.debuggerEvent.dispatch({ tabId: t.id }, "Network.responseReceived", {
      requestId: "r1",
      response: { status: 200, statusText: "OK", mimeType: "text/plain", headers: { "Set-Cookie": "other=2" } },
    });
    const [e] = network.entries(t.id);
    expect(JSON.stringify(e)).not.toMatch(/secret=1|other=2/);
    network.stopCapture(t.id);
  });

  it("writes HAR with the running version", () => {
    const har = network.toHar([entry({ status: 200, ended: 5 })], "Page") as { log: { creator: { version: string }; entries: unknown[] } };
    expect(har.log.creator.version).toBe(VERSION);
    expect(har.log.entries).toHaveLength(1);
  });

  it("does not let long-lived requests keep the page busy", () => {
    const t = 77;
    const before = fake.chrome.webRequest.onBeforeRequest;
    for (const fn of before.listeners)
      (fn as (d: unknown) => void)({
        tabId: t,
        requestId: "sse",
        url: "https://a.test/sse",
        method: "GET",
        type: "xmlhttprequest",
        timeStamp: 0,
      });
    const now = Date.now();
    expect(network.isNetworkIdle(t, 0, now)).toBe(false);
    expect(network.isNetworkIdle(t, 0, now + 11_000)).toBe(true);
    network.forgetTab(t);
  });
});

describe("url patterns", () => {
  it("supports regex, glob and substring", () => {
    expect(compileUrlPattern("/api\\/v\\d/i")("https://x/API/v2")).toBe(true);
    expect(compileUrlPattern("https://*.test/*")("https://a.test/b")).toBe(true);
    expect(compileUrlPattern("https://*.test/*")("https://a.dev/b")).toBe(false);
    expect(compileUrlPattern("users")("https://x/users/1")).toBe(true);
    expect(matchUrl("x", "/(/")).toBe(false);
  });
});

describe("approvals", () => {
  it("withdraws the card when the only waiting call is cancelled", async () => {
    const t = bg.ownedTab();
    const ctrl = new AbortController();
    const p = approvals.requestApproval("deep", t.id, { signal: ctrl.signal });
    await tick();
    expect(store.approvals.size).toBe(1);
    ctrl.abort();
    expect(await p).toBe("deny");
    expect(store.approvals.size).toBe(0);
  });

  it("keeps the card while another call still waits on it, then answers both", async () => {
    const t = bg.ownedTab();
    const a = new AbortController();
    const first = approvals.requestApproval("claim", t.id, { signal: a.signal });
    await tick();
    const second = approvals.requestApproval("claim", t.id, {});
    await tick();
    a.abort();
    expect(await first).toBe("deny");
    expect(store.approvals.size).toBe(1);
    const [card] = store.approvals.values();
    approvals.decide(card?.id ?? "", "once");
    expect(await second).toBe("once");
  });

  it("asks about a page and about the cookies of another host separately", async () => {
    const t = bg.ownedTab();
    const page = approvals.requestApproval("sensitive", t.id, { reason: "bank.test is on your sensitive-sites list." });
    const cookies = approvals.requestApproval("sensitive", t.id, { reason: "Cookies of mail.test (on your sensitive-sites list)." });
    const same = approvals.requestApproval("sensitive", t.id, { reason: "bank.test is on your sensitive-sites list." });
    await tick();
    const cards = [...store.approvals.values()];
    expect(cards).toHaveLength(2);
    approvals.decide(cards.find((c) => c.reason?.startsWith("bank"))?.id ?? "", "once");
    expect(await Promise.all([page, same])).toEqual(["once", "once"]);
    expect(store.approvals.size).toBe(1);
    approvals.decide(cards.find((c) => c.reason?.startsWith("Cookies"))?.id ?? "", "deny");
    expect(await cookies).toBe("deny");
  });
});

describe("browser_cdp blocklist", () => {
  it("refuses cookie, target and browser-wide methods", () => {
    for (const m of [
      "Network.getAllCookies",
      "Network.getCookies",
      "Storage.getCookies",
      "Network.setCookie",
      "Network.clearBrowserCookies",
      "Target.createTarget",
      "Browser.close",
    ])
      expect(blockedCdpMethod(m), m).not.toBeNull();
    for (const m of ["Runtime.evaluate", "Page.navigate", "Performance.getMetrics", "Browser.getVersion"])
      expect(blockedCdpMethod(m), m).toBeNull();
  });

  it("refuses methods that step around Helm's own checks for files, downloads and pictures", () => {
    for (const m of [
      "DOM.setFileInputFiles",
      "Page.setDownloadBehavior",
      "Page.captureScreenshot",
      "Page.printToPDF",
      "Page.startScreencast",
      "DOMSnapshot.captureSnapshot",
    ])
      expect(blockedCdpMethod(m), m).not.toBeNull();
    expect(blockedCdpMethod("Input.dispatchDragEvent", { type: "drop", data: { files: ["/etc/passwd"] } })).not.toBeNull();
    expect(blockedCdpMethod("Input.dispatchDragEvent", { type: "drop", data: { items: [] } })).toBeNull();
    expect(blockedCdpMethod("Page.navigate", { url: "file:///etc/passwd" })).not.toBeNull();
    expect(blockedCdpMethod("Page.navigate", { url: "https://example.com/" })).toBeNull();
  });
});

describe("addresses Helm will open", () => {
  it("opens web pages and refuses browser, extension, file and script addresses", async () => {
    const { normalizeUrl } = await import("../../../packages/extension/src/background/tools/common.ts");
    expect(normalizeUrl("example.com")).toBe("https://example.com");
    expect(normalizeUrl("example.com:8080/x")).toBe("https://example.com:8080/x");
    expect(normalizeUrl("localhost:3000")).toBe("http://localhost:3000");
    expect(normalizeUrl("http://127.0.0.1:9/a")).toBe("http://127.0.0.1:9/a");
    expect(normalizeUrl("about:blank")).toBe("about:blank");
    for (const u of [
      "file:///etc/passwd",
      "chrome://settings",
      "chrome-extension://abc/panel.html",
      "javascript:alert(1)",
      "data:text/html,<b>x</b>",
      "view-source:https://example.com",
      "devtools://devtools/bundled/inspector.html",
    ])
      expect(() => normalizeUrl(u), u).toThrow(/only web pages/);
  });
});

describe("store", () => {
  it("never grants file: or other opaque URLs for a whole 'site'", async () => {
    const { siteOf } = await import("../../../packages/extension/src/background/core/store.ts");
    expect(siteOf("https://a.test/x")).toBe("https://a.test");
    expect(siteOf("file:///home/me/a.html")).toBeNull();
    store.settings.deepSites = ["file://"];
    store.grants.add("file://");
    expect(store.deepAllowed("file:///etc/passwd")).toBe(false);
    expect(store.isSiteGranted("file:///etc/passwd")).toBe(false);
    store.settings.deepSites = [];
  });

  it("allows deep mode per site or everywhere", () => {
    store.settings.autoDeep = false;
    store.settings.deepSites = ["https://a.test"];
    expect(store.deepAllowed("https://a.test/page")).toBe(true);
    expect(store.deepAllowed("https://b.test/")).toBe(false);
    store.settings.autoDeep = true;
    expect(store.deepAllowed("https://b.test/")).toBe(true);
    store.settings.autoDeep = false;
    store.settings.deepSites = [];
  });

  it("persists only the newest screenshots that fit the budget", () => {
    const shot = (id: string, n: number) => ({ id, tabId: 1, url: "", title: "", dataUrl: "x".repeat(n), at: 0, mode: "viewport" });
    expect(shotsWithin([shot("a", 5), shot("b", 5), shot("c", 5)], 11).map((s) => s.id)).toEqual(["b", "c"]);
    expect(shotsWithin([shot("big", 50)], 10)).toEqual([]);
  });

  it("keeps settings and session state apart when one write fails", async () => {
    fake.chrome.storage.session.failNext = "set";
    store.settings.theme = "light";
    await store.persist();
    expect((fake.chrome.storage.local.data.settings as { theme: string }).theme).toBe("light");
  });
});

describe("browser detection", () => {
  it("names the browser from client hints, with fallbacks", () => {
    expect(
      browserInfo({
        userAgent: "",
        userAgentData: {
          brands: [
            { brand: "Chromium", version: "158" },
            { brand: "Microsoft Edge", version: "158" },
          ],
        },
      }),
    ).toEqual({
      label: "Microsoft Edge 158",
      name: "Microsoft",
      version: "158",
    });
    expect(browserInfo({ userAgent: "Mozilla Chrome/141.0", brave: {} }).label).toBe("Brave 141");
    expect(browserInfo({ userAgent: "x" }).label).toBe("Chromium");
    expect(browserInfo({ userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:160.0) Gecko/20100101 Firefox/160.0" })).toEqual({
      label: "Firefox 160",
      name: "Firefox",
      version: "160",
    });
  });
});
