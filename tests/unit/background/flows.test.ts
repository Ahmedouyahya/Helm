import { describe, expect, it } from "vitest";
import { loadBackground } from "../../support/background.ts";

const bg = await loadBackground();
const { store } = bg;
const flows = await import("../../../packages/extension/src/background/services/flows.ts");
await flows.flowsReady;
for (const id of [201, 202, 301, 401, 501, 601]) bg.fake.addTab({ id, url: id === 301 ? "https://bank.test/" : "https://shop.test/cart" });
// every target is there at once
bg.fake.respond(async () => ({ ok: true, data: true }));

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
    // nothing failed, so there is nothing a corrected step could stand for
    await expect(flows.resumeFlow(p, c, { replace: { tool: "browser_click", args: { label: "x" } } })).rejects.toThrow(/none to replace/);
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
    expect(calls.find((x) => x.tool === "browser_type")?.args.text).toBe("pw");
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

const url = "https://shop.test/cart";
const target = (name: string, more: object = {}) => ({ role: "button", name, ...more });

describe("flows: which element a step means", () => {
  it("keeps the row of a button whose name is shared, and a selector when it has no name", () => {
    const del = flows.toStep("browser_click", { ref: "e3" }, undefined, target("Delete", { label: "Delete", near: "Order 43" }) as never);
    expect(del).toMatchObject({ args: { label: "Delete", near: "Order 43" }, say: 'Click "Delete" near "Order 43"' });
    const icon = flows.toStep("browser_click", { ref: "e3" }, undefined, { role: "button", name: "", selector: "#gear" } as never);
    expect(icon?.args).toEqual({ selector: "#gear" });
  });
});

describe("flows: the user's own recording", () => {
  const record = async (name: string, steps: Parameters<typeof flows.onUserStep>[1][], tab = 501) => {
    await flows.startRecording(tab, "you", "panel");
    for (const s of steps) flows.onUserStep(tab, s);
    return flows.stopRecording("panel", name, undefined, true);
  };
  const field = { role: "textbox", name: "Search", label: "Search" };

  it("makes typing and Enter one step, and keeps a password out", async () => {
    const f = await record("mine", [
      { kind: "type", ...field, value: "shoes" },
      { kind: "press", key: "Enter", ...field },
      { kind: "type", role: "textbox", name: "Password", label: "Password", sensitive: true },
      { kind: "select", role: "listbox", name: "Colors", label: "Colors", values: ["Red", "Blue"] },
    ] as never);
    expect(f?.steps.map((s) => ("tool" in s ? [s.tool, s.args] : s))).toEqual([
      ["browser_type", { label: "Search", text: "shoes", submit: true }],
      ["browser_type", { label: "Password", text: "{{password}}" }],
      ["browser_select", { label: "Colors", values: ["Red", "Blue"] }],
    ]);
    expect(f?.vars).toEqual(["password"]);
  });

  it("keeps the same field of two tabs apart, and counts both tabs as in use", async () => {
    await flows.startRecording(501, "you", "panel");
    flows.onTabOpened(601, 501);
    flows.onUserStep(501, { kind: "type", ...field, value: "one" } as never);
    flows.onUserStep(601, { kind: "type", ...field, value: "two" } as never);
    expect([...store.flowTabs]).toEqual(expect.arrayContaining([501, 601]));
    const f = await flows.stopRecording("panel", "two tabs");
    expect(f?.steps.map((s) => ("tool" in s ? [s.args.text, s.tab ?? 0] : s))).toEqual([
      ["one", 0],
      ["two", 1],
    ]);
  });

  it("undoes the last step, and throws a recording away without saving", async () => {
    await flows.startRecording(501, "you", "panel");
    flows.onUserStep(501, { kind: "click", ...target("One", { label: "One" }) } as never);
    flows.onUserStep(501, { kind: "click", ...target("Two", { label: "Two" }) } as never);
    flows.undoStep("panel");
    expect(store.flowRecording?.says).toEqual(['Click "One"']);
    const before = flows.listFlows().length;
    await flows.stopRecording("panel", undefined, undefined, false);
    expect(flows.listFlows()).toHaveLength(before);
    expect(store.flowRecording).toBeNull();
  });
});

describe("flows: runs", () => {
  it("runs once per set of values, and checks every set before the first", async () => {
    for (const s of ["#q"]) observe(601, "browser_type", { selector: s, text: "x" });
    await flows.saveLast(601, url, "lookup", 1);
    const f = flows.listFlows().find((x) => x.name === "lookup");
    if (!f || !("args" in (f.steps[0] as object))) throw new Error("not saved");
    (f.steps[0] as { args: Record<string, unknown> }).args.text = "{{q}}";
    f.vars = ["q"];
    const { c, calls } = ctx(601);
    const r = await flows.runEach("lookup", c, { sets: [{ q: "a" }, { q: "b" }], done: 0, total: 2 });
    expect(r.text).toContain("done 2 times");
    // each run after the first starts over on the flow's own page
    expect(calls.map((x) => x.args.text ?? x.args.url)).toEqual(["a", url, "b"]);
    const second = ctx(601);
    await expect(flows.runEach("lookup", second.c, { sets: [{ q: "a" }, {} as never], done: 0, total: 2 })).rejects.toThrow("Set 2 of 2");
    expect(second.calls).toEqual([]);
  });

  it("a corrected step keeps its placeholders, so the rest of a list gets its own values", async () => {
    const kept = async (text: string, given: string, safe?: object) => {
      observe(601, "browser_type", { selector: "#old", text: "x" });
      const f = await flows.saveLast(601, url, "list", 1);
      Object.assign(f.steps[0] as object, { args: { selector: "#old", text }, optional: true });
      f.vars = ["who"];
      const sets = [{ who: "ann" }, { who: "bob" }];
      const broken = ctx(601, (_t, a) => a.selector === "#old");
      await expect(flows.runEach("list", broken.c, { sets, done: 0, total: 2 })).rejects.toThrow(/paused/);
      const { c, calls } = ctx(601);
      // the executor reports each step of a run back with the values that were typed
      const run = async (tool: string, args: Record<string, unknown>) => {
        const r = await c.run(tool, args);
        flows.observe(tool, args, safe, { tabId: 601, url, owner: "agent-1", parent: c.activityId });
        return r;
      };
      const replace = { tool: "browser_type", args: { selector: "#new", text: given } };
      await flows.resumeFlow(flows.pausedRun(undefined), { ...c, run }, { replace });
      expect(calls.map((x) => x.args.text).filter(Boolean)).toEqual(["ann", "bob"]);
      const saved = flows.listFlows().find((x) => x.name === "list");
      expect(saved?.steps).toMatchObject([{ args: { selector: "#new", text }, say: `Type ${text} into #new`, optional: true }]);
      expect(saved?.vars).toEqual(["who"]);
    };
    await kept("{{who}}", "{{who}}");
    // the agent wrote out the value of this run, and the field turned out to be a password field
    await kept("{{who}}", "ann");
    await kept("{{who}}", "{{who}}", { text: "•••" });
  });

  it("does not type the name of a value that a corrected step has no value for", async () => {
    observe(601, "browser_type", { selector: "#old", text: "x" });
    await flows.saveLast(601, url, "typo", 1);
    await expect(flows.runFlow("typo", ctx(601, (t) => t === "browser_type").c)).rejects.toThrow(/paused/);
    const { c, calls } = ctx(601);
    const replace = { tool: "browser_type", args: { selector: "#new", text: "{{nmae}}" } };
    await expect(flows.resumeFlow(flows.pausedRun(undefined), c, { replace })).rejects.toThrow(/\{\{nmae\}\}/);
    expect(calls).toEqual([]);
  });

  it("keeps hand-off steps at one place in the order they were given", async () => {
    for (const s of ["#a", "#b"]) observe(202, "browser_click", { selector: s });
    const hands = [1, 1, 7, 9].map((after, i) => ({ after, say: `h${i + 1}` }));
    const f = await flows.saveLast(202, url, "hands", 2, hands);
    expect(f.steps.map((s) => ("hand" in s ? s.hand : s.args.selector))).toEqual(["#a", "h1", "h2", "#b", "h3", "h4"]);
  });

  it("tells the runs of a list apart without printing a password", async () => {
    const { c } = ctx(601);
    const r = await flows.runEach("lookup", c, { sets: [{ q: "ada", password: "hunter2" }], done: 0, total: 1 });
    expect(r.text).toContain("✓ ada");
    expect(r.text).not.toContain("hunter2");
  });

  it("edits a saved flow: name, steps, and what may be missing", async () => {
    for (const s of ["#a", "#b"]) observe(202, "browser_click", { selector: s });
    await flows.saveLast(202, url, "edit me", 2);
    await flows.editFlow("edit me", { rename: "edited", optional: 0 });
    await flows.editFlow("edited", { removeStep: 1 });
    expect(flows.listFlows().find((f) => f.name === "edited")?.steps).toMatchObject([{ args: { selector: "#a" }, optional: true }]);
    await expect(flows.editFlow("edited", { removeStep: 0 })).rejects.toThrow();
    await expect(flows.editFlow("edited", { rename: "lookup" })).rejects.toThrow();
  });
});

describe("flows: values read from the page", () => {
  const read = (tab: number, name: string, value: string, extra: Record<string, unknown> = {}) =>
    flows.observe("browser_read", { selector: "#order", as: name, ...extra }, undefined, {
      tabId: tab,
      url: "https://shop.test/cart",
      owner: "agent-1",
      value: { name, value },
    });
  /** A run whose reads find another value than the recording did. */
  const later = (tab: number, value: string | null) => {
    const r = ctx(tab);
    const run = r.c.run;
    r.c.run = async (tool, args) => {
      const out = await run(tool, args);
      if (tool !== "browser_read") return out;
      if (value === null) throw new Error("Element not found");
      return { ...out, value: { name: String(args.as), value } };
    };
    return r;
  };

  it("uses the new value wherever the recording used the old one", async () => {
    bg.fake.addTab({ id: 701, url: "https://shop.test/cart" });
    observe(701, "browser_click", { label: "Order 77" });
    read(701, "order", "A-1001");
    observe(701, "browser_type", { label: "Search", text: "find A-1001 now" });
    observe(701, "browser_click", { label: "Order A-1001" });
    observe(701, "browser_click", { label: "Order A-10012" });
    const f = await flows.saveLast(701, "https://shop.test/cart", "Look up", 5);
    expect(f.vars).toEqual([]);
    expect(f.steps.slice(1).map((s) => ("hand" in s ? "" : s.say))).toEqual([
      "Read {{order}} from #order",
      'Type "find {{order}} now" into "Search"',
      'Click "Order {{order}}"',
      // another order, whose number only begins the same
      'Click "Order A-10012"',
    ]);
    const { c, calls } = later(701, "B-2");
    const r = await flows.runFlow("Look up", c);
    expect(calls.map((x) => x.args.text ?? x.args.label).slice(2)).toEqual(["find B-2 now", "Order B-2", "Order A-10012"]);
    expect(r.read).toEqual({ order: "B-2" });
    expect(r.text).toContain('2. ✓ Read {{order}} from #order: "B-2"');
  });

  it("does the same while recording, and reports what each run of a list read", async () => {
    bg.fake.addTab({ id: 702, url: "https://shop.test/cart" });
    await flows.startRecording(702, "agent", "agent-1", "Track");
    observe(702, "browser_type", { label: "Email", text: "a@x.com" });
    // reading for the agent itself is no step, and nothing that got lost
    observe(702, "browser_read", { selector: "#help" });
    read(702, "n", "42");
    observe(702, "browser_type", { label: "Count", text: "42" });
    observe(702, "browser_click", { label: "Page 42" });
    expect(flows.lostSteps("agent-1")).toBe("");
    const f = await flows.stopRecording("agent-1");
    // a short value only counts when it is all that was typed
    expect(f?.steps.map((s) => ("hand" in s ? "" : (s.args.text ?? s.args.label)))).toEqual(["a@x.com", undefined, "{{n}}", "Page 42"]);
    const r = await flows.runEach("Track", later(702, "7").c, { sets: [{}, {}], done: 0, total: 2 });
    expect(r.text).toMatch(/Run 1 of 2 ✓ n: "7"\nRun 2 of 2 ✓ n: "7"/);
  });

  it("keeps the value over a pause, and says so when there is none", async () => {
    bg.fake.addTab({ id: 703, url: "https://shop.test/cart" });
    read(703, "code", "XK-9");
    observe(703, "browser_type", { label: "Code", text: "XK-9" });
    await flows.saveLast(703, "https://shop.test/cart", "Confirm", 2, [{ after: 1, say: "Look at the code" }]);
    const { c, calls } = later(703, "ZZ-1");
    expect((await flows.runFlow("Confirm", c)).done).toBe(false);
    await flows.resumeFlow(flows.pausedRun(undefined), c, {});
    expect(calls.at(-1)?.args.text).toBe("ZZ-1");

    const none = later(703, null);
    await expect(flows.runFlow("Confirm", none.c)).rejects.toThrow(/paused at step 1/);
    const p = flows.pausedRun(undefined);
    // the step that reads it is passed over: what comes next has nothing to type
    const held = await flows.resumeFlow(p, none.c, { skip: true });
    await expect(flows.resumeFlow(flows.pausedRun(p.run), none.c, {})).rejects.toThrow(/no value for \{\{code\}\}/);
    expect(held.done).toBe(false);
    expect(none.calls.some((x) => x.tool === "browser_type")).toBe(false);
  });
});
