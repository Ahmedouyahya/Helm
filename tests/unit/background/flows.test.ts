import { describe, expect, it } from "vitest";
import { loadBackground } from "../../support/background.ts";

const bg = await loadBackground();
const { store } = bg;
const flows = await import("../../../packages/extension/src/background/services/flows.ts");
await flows.flowsReady;

/** A run context that records the calls a replay makes, and fails the ones `fail` names. */
function ctx(tabId: number, fail: (tool: string, args: Record<string, unknown>) => boolean = () => false) {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  return {
    calls,
    c: {
      tabId,
      url: "https://shop.test/cart",
      activityId: `act-${Math.random()}`,
      signal: new AbortController().signal,
      owner: "agent-1",
      run: async (tool: string, args: Record<string, unknown>) => {
        calls.push({ tool, args });
        if (fail(tool, args)) throw new Error("Element not found");
        return { text: "ok" };
      },
      summary: () => {},
    },
  };
}

const observe = (tabId: number, tool: string, args: Record<string, unknown>, extra: Partial<Parameters<typeof flows.observe>[3]> = {}) =>
  flows.observe(tool, args, extra.target ? args : undefined, { tabId, url: "https://shop.test/cart", owner: "agent-1", ...extra });

describe("flows: learning steps", () => {
  it("saves a step by its label, never by a ref, and turns a hidden password into a placeholder", () => {
    expect(flows.toStep("browser_click", { ref: "e12" }, undefined)).toBeNull();
    const click = flows.toStep("browser_click", { ref: "e12", tabId: 3 }, undefined, { role: "button", name: "Checkout" });
    expect(click).toEqual({ tool: "browser_click", args: { label: "Checkout" }, say: 'Click "Checkout"' });
    const pw = flows.toStep("browser_type", { ref: "e4", text: "hunter2" }, { text: "•••" }, { role: "textbox", name: "Password" });
    expect(pw?.args).toEqual({ label: "Password", text: "{{password}}" });
    expect(JSON.stringify(pw)).not.toContain("hunter2");
    expect(flows.toStep("browser_eval", { code: "1" }, undefined)).toBeNull();
  });

  it("offers once to save repeated work as a flow", () => {
    const tips: string[] = [];
    for (let i = 0; i < 8; i++) tips.push(observe(101, "browser_click", { selector: `#b${i}` }));
    expect(tips.filter(Boolean)).toHaveLength(1);
    expect(tips[5]).toMatch(/browser_flow \{action:"save"/);
  });

  it("does not learn the steps of a replay", async () => {
    await flows.saveLast(101, "https://shop.test/cart", "Replay probe", 2);
    const { c } = ctx(102);
    const before = observe(102, "browser_click", { selector: "#x" }, { parent: c.activityId });
    expect(before).toBe("");
  });
});

describe("flows: save, run, hand off, resume", () => {
  it("saves the last steps with a hand-off and names the site's flows once", async () => {
    for (const s of ["#a", "#b", "#c"]) observe(201, "browser_click", { selector: s });
    const f = await flows.saveLast(
      201,
      "https://shop.test/cart",
      "Checkout",
      3,
      [{ after: 2, say: "Solve the captcha" }],
      "Buy what is in the cart",
    );
    expect(f.steps.map((s) => ("hand" in s ? "hand" : s.args.selector))).toEqual(["#a", "#b", "hand", "#c"]);
    expect(f.site).toBe("https://shop.test");
    expect(flows.flowHint(299, "https://shop.test/other")).toMatch(/"Checkout" \(4 steps: Buy what is in the cart\)/);
    expect(flows.flowHint(299, "https://shop.test/other")).toBe("");
  });

  it("describes a select step the way a person would write it", () => {
    const step = flows.toStep("browser_select", { label: "Plan", values: ["pro"] }, undefined);
    expect(step && "say" in step ? step.say : "").toBe('Choose "pro" in "Plan"');
    const two = flows.toStep("browser_select", { label: "Colors", values: ["red", "blue"] }, undefined);
    expect(two && "say" in two ? two.say : "").toBe('Choose "red", "blue" in "Colors"');
  });

  it("replays until the hand-off, pauses for the runner, and finishes on resume", async () => {
    const { c, calls } = ctx(201);
    const first = await flows.runFlow("checkout", c);
    expect(first.done).toBe(false);
    expect(first.text).toMatch(/Your part: Solve the captcha/);
    expect(calls.map((x) => x.args.selector)).toEqual(["#a", "#b"]);
    expect(store.flowPaused).toHaveLength(1);
    // the panel card names the hand-off itself, not the step after it
    expect(store.flowPaused[0]).toMatchObject({ step: 3, of: 4, say: "Solve the captcha" });
    const p = flows.pausedRun(undefined);
    const rest = await flows.resumeFlow(p, c, {});
    expect(rest.done).toBe(true);
    expect(calls.map((x) => x.args.selector)).toEqual(["#a", "#b", "#c"]);
    expect(store.flowPaused).toHaveLength(0);
    expect(flows.listFlows().find((f) => f.name === "Checkout")?.runs).toBe(1);
  });

  it("pauses on a failing step, and a replaced step is saved into the flow", async () => {
    const { c } = ctx(201, (_t, a) => a.selector === "#b");
    await expect(flows.runFlow("Checkout", c)).rejects.toMatchObject({
      message: expect.stringMatching(/✗ Click #b.*paused at step 2 of 4/s),
    });
    const p = flows.pausedRun(undefined);
    expect(p.failed).toMatch(/Element not found/);
    const fixed = ctx(201);
    const out = await flows.resumeFlow(p, fixed.c, { replace: { tool: "browser_click", args: { label: "Continue" } } });
    expect(out.done).toBe(false); // the hand-off comes next
    expect(fixed.calls[0]).toMatchObject({ tool: "browser_click", args: { label: "Continue" } });
    expect(flows.showFlow("Checkout")).toMatch(/2\. Click "Continue"/);
    flows.cancelRun(flows.pausedRun(undefined).run);
  });

  it("refuses to run without the values a flow needs", async () => {
    observe(301, "browser_type", { ref: "e1", text: "x" }, { target: { role: "textbox", name: "Password" } });
    // the executor passes the masked args as safeArgs for a password field
    flows.observe(
      "browser_type",
      { ref: "e1", text: "s3cret" },
      { text: "•••" },
      { tabId: 301, url: "https://bank.test/", owner: "a", target: { role: "textbox", name: "Password" } },
    );
    const f = await flows.saveLast(301, "https://bank.test/", "Sign in", 1);
    expect(f.vars).toEqual(["password"]);
    await expect(flows.runFlow("Sign in", ctx(301).c)).rejects.toMatchObject({
      message: expect.stringMatching(/needs values for \{\{password\}\}/),
    });
    const { c, calls } = ctx(301);
    await flows.runFlow("Sign in", c, { password: "pw" });
    expect(calls[0]?.args.text).toBe("pw");
  });

  it("forgets a closed tab's recording and paused runs", async () => {
    observe(401, "browser_click", { selector: "#go" });
    await flows.saveLast(401, "https://shop.test/", "Hand first", 1, [{ after: 0, say: "Sign in" }]);
    await flows.runFlow("Hand first", ctx(401).c);
    expect(store.flowPaused.some((p) => p.tabId === 401)).toBe(true);
    flows.forgetFlowTab(401);
    expect(store.flowPaused.some((p) => p.tabId === 401)).toBe(false);
    expect(await flows.deleteFlow("Hand first")).toBe(true);
  });
});
