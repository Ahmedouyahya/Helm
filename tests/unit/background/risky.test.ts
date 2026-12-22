import { isRiskyLabel } from "@helm/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { loadBackground, tick } from "../../support/background.ts";

const bg = await loadBackground();
const { fake, store, executor } = bg;
const cdp = await import("../../../packages/extension/src/background/services/cdp.ts");
const { decide } = await import("../../../packages/extension/src/background/services/approvals.ts");
const exec = (tool: string, args: Record<string, unknown>) =>
  executor.execute(tool, { snapshot: false, ...args }, { id: crypto.randomUUID(), session: { id: "s1", label: "Agent" } });

interface Asked {
  label?: string;
  x?: number;
}
/** What the page did, and what it says is there: by label, under the point, or with the focus. */
let done: string[] = [];
let there: (a: Asked) => string = () => "";
/** Which element that is. */
let which: (a: Asked) => string = () => "e1";
let tabId = 0;

beforeEach(() => {
  bg.reset();
  store.settings.confirmRisky = true;
  tabId = bg.ownedTab({ url: "https://shop.test/" }).id;
  done = [];
  which = () => "e1";
  fake.chrome.debugger.handler = (_tab, method, params) => {
    const type = (params as { type?: string } | undefined)?.type;
    if (/^Input/.test(method) && type !== "mouseMoved") done.push(type ?? method);
    return {};
  };
  fake.respond(async (_tab, m) => {
    const { op, args } = m as unknown as { op: string; args: Asked };
    if (op === "describe")
      return { ok: true, data: { role: "button", name: there(args), names: [there(args)], risky: risky(args), control: which(args) } };
    if (op === "press" || op === "click") done.push(op);
    if (/^(locate|focus|typeFocus)$/.test(op)) return { ok: true, data: { x: 5, y: 5, role: "button", name: args.label } };
    return { ok: true, data: { summary: "done", met: 0, found: true, matches: 1 } };
  });
});

const risky = (a: Asked) => (isRiskyLabel(there(a)) ? [{ name: there(a), ref: which(a) }] : []);

/** Answer the cards that come up while a call runs, and say what they asked. */
async function answering(call: Promise<unknown>, answer: "once" | "deny"): Promise<{ asked: string[]; error?: string }> {
  const asked: string[] = [];
  let over = false;
  const end = call.then(
    () => undefined,
    (e: Error) => e.message,
  );
  void end.then(() => {
    over = true;
  });
  while (!over) {
    for (const c of [...store.approvals.values()]) {
      asked.push(c.reason ?? "");
      decide(c.id, answer);
    }
    await tick(2);
  }
  return { asked, error: await end };
}

describe("ask before risky clicks", () => {
  it("knows a key by what it presses, however it is written", async () => {
    there = () => "Pay now";
    for (const key of ["Enter", "Return", "Spacebar", "space", " Enter ", "Control+Return"]) {
      const r = await answering(exec("browser_press", { tabId, key }), "deny");
      expect(r.asked, key).toHaveLength(1);
      expect(r.error, key).toMatch(/did not allow/);
    }
    expect(done).toEqual([]);
    expect(await answering(exec("browser_press", { tabId, key: "Tab" }), "deny")).toEqual({ asked: [], error: undefined });
  });

  it("asks about what a trusted click or key really reaches", async () => {
    await cdp.attach(tabId);
    // the button that was named is harmless; what lies over it, or has the focus afterwards, is not
    there = (a) => (a.label ? "Next" : "Delete account");
    for (const [tool, args] of [
      ["browser_click", { label: "Next" }],
      ["browser_press", { label: "Next", key: "Enter" }],
    ] as const) {
      const r = await answering(exec(tool, { tabId, ...args }), "deny");
      expect(r.asked.join(), tool).toMatch(/Delete account/);
      expect(r.error, tool).toMatch(/did not allow/);
    }
    const typed = await answering(exec("browser_type", { tabId, label: "Next", text: "x", submit: true }), "deny");
    expect(typed.error).toMatch(/did not allow/);
    expect(done).toEqual(["Input.insertText"]);
  });

  it("looks again before each press of a trusted click, when the pointer is there", async () => {
    await cdp.attach(tabId);
    // the second click of a double click would meet another button
    there = () => (done.includes("mouseReleased") ? "Pay now" : "Next");
    const r = await answering(exec("browser_click", { tabId, x: 5, y: 5, clickCount: 2 }), "deny");
    expect(r.asked).toEqual([expect.stringContaining("Pay now")]);
    expect(done).toEqual(["mousePressed", "mouseReleased"]);
  });

  it("does not take a yes for one button as a yes for another of the same name", async () => {
    await cdp.attach(tabId);
    there = () => "Delete";
    which = (a) => (a.label ? "e1" : "e2");
    const r = await answering(exec("browser_click", { tabId, label: "Delete" }), "once");
    expect(r.asked).toHaveLength(2);
  });

  it("does not take a yes for a name as a yes for what the button is called next, or for another control", async () => {
    let asked = 0;
    for (const change of [() => (there = () => "Delete everything"), () => (which = () => "e2")]) {
      there = () => "Delete draft";
      which = () => "e1";
      const call = exec("browser_click", { tabId, label: "Delete draft" });
      const end = call.catch((e: Error) => e.message);
      while (!store.approvals.size) await tick(2);
      change();
      for (const c of [...store.approvals.values()]) decide(c.id, "once");
      expect(await end).toMatch(/changed while the user was deciding/);
      asked++;
    }
    expect(asked).toBe(2);
    expect(done).toEqual([]);
  });

  it("asks about a script that clicks, and refuses raw input", async () => {
    for (const code of [
      "document.querySelector('#pay').click()",
      "f.requestSubmit()",
      "el['click']()",
      "b.dispatchEvent(new Event('click'))",
    ]) {
      const r = await answering(exec("browser_eval", { tabId, code }), "deny");
      expect(r.asked.join(), code).toMatch(/Run a script that can click/);
      expect(r.error).toMatch(/did not allow this script/);
    }
    expect((await answering(exec("browser_eval", { tabId, code: "return clicks.length + document.title" }), "deny")).asked).toEqual([]);
    await cdp.attach(tabId);
    done = [];
    const raw = { method: "Input.dispatchMouseEvent", params: { type: "mousePressed", x: 1, y: 1 } };
    await expect(exec("browser_cdp", { tabId, ...raw })).rejects.toThrow(/not available while the user is asked/);
    for (const expression of ["b.click()", 'b["click"]()', "b.\nclick()", "b[\n'click']()"]) {
      const evaluate = { method: "Runtime.evaluate", params: { expression } };
      expect((await answering(exec("browser_cdp", { tabId, ...evaluate }), "deny")).asked, expression).toHaveLength(1);
    }
    expect(done).toEqual([]);
  });

  it("shows every click in a long script, and runs it only on the page that was asked about", async () => {
    const code = `${"const a = 1; ".repeat(40)}document.querySelector("#pay").click(); ${"let b; ".repeat(40)} form.requestSubmit()`;
    const { asked } = await answering(exec("browser_eval", { tabId, code }), "deny");
    expect(asked[0]).toContain('document.querySelector("#pay").click()');
    expect(asked[0]).toContain("form.requestSubmit()");
    expect(asked[0]).toMatch(/\d{3} characters in all/);
    for (const [tool, args, to] of [
      ["browser_eval", { code: "b.click()" }, "https://shop.test/other"],
      ["browser_eval", { code: "b.click()" }, "https://shop.test/other#/account/delete"],
      ["browser_click", { label: "Delete" }, "https://shop.test/third"],
    ] as const) {
      there = () => "Delete";
      const end = exec(tool, { tabId, ...args }).catch((e: Error) => e.message);
      while (!store.approvals.size) await tick(2);
      (fake.tabs.get(tabId) as { url: string }).url = to;
      for (const c of [...store.approvals.values()]) decide(c.id, "once");
      expect(await end, tool).toMatch(/changed while the user was deciding/);
    }
    expect(done).toEqual([]);
  });

  it("stops a script that runs again and again when the page is no longer the one it was allowed on", async () => {
    const runs = () => fake.chrome.scripting.injected.length;
    const end = exec("browser_wait_for", { tabId, fn: "(b.click(), false)", timeoutMs: 5000 }).catch((e: Error) => e.message);
    while (!store.approvals.size) await tick(2);
    const before = runs();
    for (const c of [...store.approvals.values()]) decide(c.id, "once");
    while (runs() === before) await tick(5);
    (fake.tabs.get(tabId) as { url: string }).url = "https://shop.test/next";
    expect(await end).toMatch(/page changed, so the script/);
    const after = runs();
    await tick(250);
    expect(runs()).toBe(after);
  });

  it("presses Enter once per call, so that every press is looked at", async () => {
    there = () => "Next";
    await expect(exec("browser_press", { tabId, key: "Enter", repeat: 3 })).rejects.toThrow(/once per call/);
    await exec("browser_press", { tabId, key: "ArrowDown", repeat: 3 });
    store.settings.confirmRisky = false;
    await exec("browser_press", { tabId, key: "Enter", repeat: 3 });
    expect(done).toEqual(["press", "press"]);
  });

  it("asks once when the trusted click reaches what the user said yes to", async () => {
    await cdp.attach(tabId);
    there = () => "Delete draft";
    const r = await answering(exec("browser_click", { tabId, label: "Delete draft" }), "once");
    expect(r).toEqual({ asked: [expect.stringContaining("Delete draft")], error: undefined });
    expect(done).toEqual(["mousePressed", "mouseReleased"]);
  });
});
