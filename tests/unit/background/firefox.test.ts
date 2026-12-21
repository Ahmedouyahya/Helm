import type { HelmError } from "@helm/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadBackground } from "../../support/background.ts";

/** What differs in Firefox: no debugger, its own words for a lost page, and answers that never come. */
const bg = await loadBackground();
const { fake, store } = bg;
const page = await import("../../../packages/extension/src/background/services/page.ts");
const firefox = await import("../../../packages/extension/src/background/core/firefox.ts");
const { sendStable, send, NavLost, bumpNav, untilReplaced } = page;

type Chrome = Record<string, unknown>;
const chromeApi = globalThis.chrome as unknown as Chrome;
const NO_RECEIVER = "Could not establish connection. Receiving end does not exist.";

beforeEach(() => bg.reset());
afterEach(() => vi.unstubAllGlobals());

describe("without a debugger API", () => {
  const debuggerApi = chromeApi.debugger;
  beforeEach(() => {
    chromeApi.debugger = undefined;
  });
  afterEach(() => {
    chromeApi.debugger = debuggerApi;
  });

  it("says deep mode is not there, instead of how to turn it on", () => {
    expect(firefox.deepSupported()).toBe(false);
    const e = firefox.deepNeeded("Response bodies need deep mode.", "Call browser_deep_mode") as HelmError;
    expect(e.code).toBe("UNSUPPORTED");
    expect(e.hint).not.toContain("browser_deep_mode");
    chromeApi.debugger = debuggerApi;
    expect(firefox.deepNeeded("x", "Call browser_deep_mode")).toMatchObject({ code: "DEEP_MODE_REQUIRED", hint: "Call browser_deep_mode" });
  });
});

describe("a page that goes away while it works", () => {
  it("is lost once it is replaced, even when the browser never answers", async () => {
    const t = bg.ownedTab();
    fake.respond(() => new Promise(() => {}));
    const p = send(t.id, 0, "click", { ref: "e1" } as never);
    const lost = expect(p).rejects.toBeInstanceOf(NavLost);
    await new Promise((r) => setTimeout(r, 5));
    bumpNav(t.id);
    await lost;
  });

  it("still takes an answer that was on its way", async () => {
    const answer = new Promise<string>((r) => setTimeout(() => r("done"), 20));
    const p = untilReplaced(7, answer);
    bumpNav(7);
    expect(await p).toBe("done");
  });

  it("never runs an action twice when Firefox reports a lost page as a missing one", async () => {
    vi.stubGlobal("location", { protocol: "moz-extension:" });
    const t = bg.ownedTab();
    const ops: string[] = [];
    fake.respond((_tab: number, m: unknown) => {
      const { op } = m as { op: string };
      ops.push(op);
      if (op === "ping") return { ok: true, data: {} };
      throw new Error(NO_RECEIVER);
    });
    await expect(send(t.id, 0, "click", { ref: "e1" } as never)).rejects.toBeInstanceOf(NavLost);
    expect(ops).toEqual(["ping", "click"]);
  });

  it("injects the content script when Firefox says nobody is listening", async () => {
    vi.stubGlobal("location", { protocol: "moz-extension:" });
    const t = bg.ownedTab();
    const ops: string[] = [];
    fake.respond((_tab: number, m: unknown) => {
      const { op } = m as { op: string };
      ops.push(op);
      if (ops.length === 1) throw new Error(NO_RECEIVER);
      return { ok: true, data: { clicked: true } };
    });
    expect(await sendStable(t.id, 0, "click", { ref: "e1" } as never)).toEqual({ clicked: true });
    expect(ops).toEqual(["ping", "click"]);
    expect(store.isGranted(t.id, t.url)).toBe(true);
  });
});

describe("files Firefox shows in viewers of its own", () => {
  const answer = (type: string, body: string) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body, { headers: { "content-type": type } })),
    );

  it("reads JSON from its address, with the user's cookies and from the cache", async () => {
    vi.stubGlobal("location", { protocol: "moz-extension:" });
    const { filePreview, viewerFile } = await import("../../../packages/extension/src/background/services/viewer-file.ts");
    const t = bg.ownedTab();
    answer("application/json; charset=utf-8", `{"n":"${"x".repeat(9000)}"}`);
    const file = await viewerFile(t.id);
    expect(file).toMatchObject({ kind: "json" });
    expect(fetch).toHaveBeenCalledWith(t.url, expect.objectContaining({ credentials: "include", cache: "force-cache" }));
    if (file) expect(filePreview(file)).toMatch(/A JSON file of 9008 characters[\s\S]*more characters: use browser_read$/);
    answer("application/pdf", "%PDF");
    expect(await viewerFile(t.id)).toEqual({ kind: "pdf" });
    answer("text/html", "<p>");
    expect(await viewerFile(t.id)).toBeNull();
  });

  it("asks for nothing in Chromium, whose pages can be read", async () => {
    const { viewerFile } = await import("../../../packages/extension/src/background/services/viewer-file.ts");
    answer("application/json", "{}");
    expect(await viewerFile(bg.ownedTab().id)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("eval on a page whose policy forbids it", () => {
  const scripting = chromeApi.scripting as { executeScript: unknown };
  const native = scripting.executeScript;
  const debuggerApi = chromeApi.debugger;
  beforeEach(() => {
    vi.stubGlobal("location", { protocol: "moz-extension:" });
    chromeApi.debugger = undefined;
    scripting.executeScript = async () => [{ result: JSON.stringify({ ok: false, csp: true, error: "blocked by CSP" }) }];
  });
  afterEach(() => {
    scripting.executeScript = native;
    chromeApi.debugger = debuggerApi;
    chromeApi.userScripts = undefined;
  });
  const run = async (code: string) => {
    const { evalInTab } = await import("../../../packages/extension/src/background/services/eval.ts");
    return evalInTab(bg.ownedTab().id, code);
  };

  it("tells the agent what the user can allow", async () => {
    await expect(run("1")).rejects.toMatchObject({ code: "EVAL_FAILED", hint: expect.stringContaining("Scripts on strict pages") });
  });

  it("runs code once: only what did not compile is tried as statements", async () => {
    const tried: string[] = [];
    const results: unknown[] = [{ error: { message: "SyntaxError: unexpected token" } }, { result: '{"ok":true,"value":"7"}' }];
    chromeApi.userScripts = {
      execute: async (i: { js: { code: string }[] }) => {
        tried.push(i.js[0]?.code ?? "");
        return [results.shift()];
      },
    };
    expect(await run("return 7")).toBe(7);
    expect(tried).toHaveLength(2);
    results.push({ result: '{"ok":false,"error":"Error: unexpected token"}' });
    await expect(run("boom()")).rejects.toMatchObject({ code: "EVAL_FAILED", message: "Error: unexpected token" });
    expect(tried).toHaveLength(3);
  });
});
