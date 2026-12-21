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
let tabId = 0;

beforeEach(() => {
  bg.reset();
  store.settings.confirmRisky = true;
  tabId = bg.ownedTab({ url: "https://shop.test/" }).id;
  done = [];
  fake.chrome.debugger.handler = (_tab, method, params) => {
    const type = (params as { type?: string } | undefined)?.type;
    if (/^Input/.test(method) && type !== "mouseMoved") done.push(type ?? method);
    return {};
  };
  fake.respond(async (_tab, m) => {
    const { op, args } = m as unknown as { op: string; args: Asked };
    if (op === "describe") return { ok: true, data: { role: "button", name: there(args), names: [there(args)] } };
    if (op === "press" || op === "click") done.push(op);
    if (/^(locate|focus|typeFocus)$/.test(op)) return { ok: true, data: { x: 5, y: 5, role: "button", name: args.label } };
    return { ok: true, data: { summary: "done", met: 0, found: true, matches: 1 } };
  });
});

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

  it("asks once when the trusted click reaches what the user said yes to", async () => {
    await cdp.attach(tabId);
    there = () => "Delete draft";
    const r = await answering(exec("browser_click", { tabId, label: "Delete draft" }), "once");
    expect(r).toEqual({ asked: [expect.stringContaining("Delete draft")], error: undefined });
    expect(done).toEqual(["mousePressed", "mouseReleased"]);
  });
});
