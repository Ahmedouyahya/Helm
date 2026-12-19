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
const { installHooks } = await import("../../../packages/extension/src/background/services/tabs.ts");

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
        .reduce((a, b) => a + Number(b), 0);
    };
    document.addEventListener("__helm_busy", on);
    document.dispatchEvent(new CustomEvent("__helm_busy?"));
    document.removeEventListener("__helm_busy", on);
    return n;
  };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
    const loop = () => {
      links++;
      window.setTimeout(loop, 5);
    };
    window.setTimeout(loop, 5);
    await wait(80);
    expect(links).toBeGreaterThan(3);
    expect(busy()).toBe(0);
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
