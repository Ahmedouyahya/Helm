// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { installChrome } from "../../support/chrome-fake.ts";

installChrome();
// the hook wraps the fetch that exists when it is installed, so the fake goes in first
let settleFetch: (v: unknown) => void = () => {};
window.fetch = vi.fn(
  () =>
    new Promise((r) => {
      settleFetch = r;
    }),
) as unknown as typeof fetch;
const { installHooks } = await import("../../../packages/extension/src/background/services/page-hooks.ts");

describe("page dialog hook", () => {
  it("answers dialogs per policy only while the agent is acting", () => {
    const native = vi.fn(() => false);
    window.confirm = native;
    window.alert = vi.fn();
    window.prompt = vi.fn(() => null);
    installHooks({ policy: "accept" });

    // the user clicks a button that asks to confirm: the real dialog shows
    expect(window.confirm("Delete?")).toBe(false);
    expect(native).toHaveBeenCalledTimes(1);

    // the agent is acting: the policy answers
    document.dispatchEvent(new CustomEvent("__helm_agent", { detail: Date.now() }));
    expect(window.confirm("Delete?")).toBe(true);
    expect(native).toHaveBeenCalledTimes(1);
  });

  it("reports each dialog with how it was handled", () => {
    const reports: { type: string; handled: string }[] = [];
    document.addEventListener("__helm_dialog", (e) => reports.push(JSON.parse(String((e as CustomEvent).detail))));
    document.dispatchEvent(new CustomEvent("__helm_agent", { detail: Date.now() }));
    window.alert("hi");
    expect(reports.at(-1)).toMatchObject({ type: "alert", handled: "accept" });
  });
});

describe("pending work hook", () => {
  const busy = () => {
    let n = -1;
    const on = (e: Event) => {
      n = String((e as CustomEvent).detail)
        .split(" ")
        .slice(0, 2)
        .reduce((a, b) => a + Number(b), 0);
    };
    document.addEventListener("__helm_busy", on);
    document.dispatchEvent(new CustomEvent("__helm_busy?"));
    document.removeEventListener("__helm_busy", on);
    return n;
  };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it("runs a hidden page's frames and timers on Helm's ticks while an agent acts, once each and in order", async () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const asks: number[] = [];
    const onAsk = (e: Event) => asks.push(Number((e as CustomEvent).detail));
    const tick = () => document.dispatchEvent(new CustomEvent("__helm_tick"));
    document.addEventListener("__helm_tick?", onAsk);
    const ran: string[] = [];
    try {
      setTimeout(() => ran.push("before"), 30);
      expect(asks).toEqual([]); // nobody acts on the page: it is left to the browser
      document.dispatchEvent(new CustomEvent("__helm_live"));
      expect(asks.length).toBe(1);
      setTimeout(() => ran.push("late"), 60);
      const cancelled = setTimeout(() => ran.push("cancelled"), 20);
      const frame = requestAnimationFrame(() => ran.push("cancelled frame"));
      cancelAnimationFrame(frame);
      const end = Date.now() + 70;
      while (Date.now() < end); // no timer of the browser's own can fire in between
      clearTimeout(cancelled);
      tick();
      expect(ran).toEqual(["before", "late"]);
      await wait(40);
      expect(ran).toEqual(["before", "late"]);
      hidden.mockReturnValue(false);
      tick();
      setTimeout(() => ran.push("shown"), 5);
      await wait(20);
      expect(ran.at(-1)).toBe("shown");
    } finally {
      document.removeEventListener("__helm_tick?", onAsk);
      hidden.mockRestore();
    }
  });

  it("tells an action only about work that started since it did", async () => {
    const own = () => {
      let detail = "";
      const on = (e: Event) => {
        detail = String((e as CustomEvent).detail);
      };
      document.addEventListener("__helm_busy", on);
      document.dispatchEvent(new CustomEvent("__helm_busy?", { detail: "own" }));
      document.removeEventListener("__helm_busy", on);
      return Number(detail.split(" ")[0]);
    };
    const before = setTimeout(() => {}, 300);
    await wait(5);
    document.dispatchEvent(new CustomEvent("__helm_agent", { detail: Date.now() }));
    expect([busy(), own()]).toEqual([1, 0]);
    const after = setTimeout(() => {}, 300);
    expect([busy(), own()]).toEqual([2, 1]);
    clearTimeout(before);
    clearTimeout(after);
  });

  it("counts short one-shot timers until they fire or are cleared", async () => {
    expect(busy()).toBe(0);
    const ran = vi.fn();
    window.setTimeout(ran, 20, "a", 1);
    const cleared = window.setTimeout(() => {}, 30);
    window.setTimeout(() => {}, 5000); // long timers are not waited for
    expect(busy()).toBe(2);
    window.clearTimeout(cleared);
    expect(busy()).toBe(1);
    await wait(40);
    expect(ran).toHaveBeenCalledWith("a", 1);
    expect(busy()).toBe(0);
  });

  it("stops counting a timer chain after two links, so polling loops do not hold actions up", async () => {
    let links = 0;
    let next = 0;
    const loop = () => {
      links++;
      next = window.setTimeout(loop, 5);
    };
    next = window.setTimeout(loop, 5);
    await wait(80);
    expect(links).toBeGreaterThan(3);
    expect(busy()).toBe(0);
    window.clearTimeout(next); // or it runs on after the page is gone
  });

  it("forgets a timeout cancelled with clearInterval (they share one id pool)", () => {
    const id = window.setTimeout(() => {}, 50);
    expect(busy()).toBe(1);
    window.clearInterval(id);
    expect(busy()).toBe(0);
  });

  it("stops counting a timer that is long overdue, however it was lost", () => {
    const id = window.setTimeout(() => {}, 50);
    const now = Date.now();
    const spy = vi.spyOn(Date, "now").mockReturnValue(now + 5000);
    expect(busy()).toBe(0);
    spy.mockRestore();
    window.clearTimeout(id);
  });

  it("counts a request until it settles", async () => {
    void window.fetch("/slow");
    expect(busy()).toBe(1);
    settleFetch(null);
    await wait(0);
    expect(busy()).toBe(0);
  });
});

describe("pop-ups and copies during an agent action", () => {
  const heard: string[] = [];
  document.addEventListener("__helm_open", (e) => heard.push(`open ${(e as CustomEvent).detail}`));
  const act = (ago = 0) => document.dispatchEvent(new CustomEvent("__helm_agent", { detail: Date.now() - ago }));

  it("passes on a window the browser refused, only while the agent acts", () => {
    act(60_000);
    window.open("/later");
    expect(heard).toEqual([]);
    act();
    expect(window.open("/report")).toBeFalsy();
    window.open("javascript:1");
    expect(heard).toEqual([`open ${new URL("/report", location.href).href}`, "open "]);
  });

  it("passes on a link clicked without being on the page, but not a download", () => {
    heard.length = 0;
    act();
    const a = document.createElement("a");
    a.href = "https://x.test/doc";
    a.target = "_blank";
    a.click();
    expect(heard).toEqual(["open https://x.test/doc"]);
    a.download = "doc";
    a.click();
    expect(heard).toHaveLength(1);
  });
});
