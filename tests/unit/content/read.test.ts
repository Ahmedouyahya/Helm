// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { installLayout } from "../../support/jsdom.ts";

installLayout();
const reading = await import("../../../packages/extension/src/content/read.ts");
const { awaitChange } = await import("../../../packages/extension/src/content/await.ts");
const { buildSnapshot } = await import("../../../packages/extension/src/content/snapshot.ts");

describe("waiting and expect agree", () => {
  it("a hidden first match does not hide a visible second one", async () => {
    document.body.innerHTML = '<p class="msg" hidden>old</p><p class="msg">new</p>';
    expect((await awaitChange({ any: [{ selector: ".msg" }], ms: 0 })).met).toBe(0);
    expect(reading.expect([{ type: "selector", selector: ".msg" }]).results[0]?.ok).toBe(true);
  });
});

describe("expect value", () => {
  it("reads the value of form controls and the text of everything else", () => {
    document.body.innerHTML = '<input id="i" value="42" aria-label="I"><ul><li id="li" value="3">Item text</li></ul>';
    buildSnapshot("full");
    const r = reading.expect([
      { type: "value", selector: "#i", value: "42" },
      { type: "value", selector: "#li", value: "Item text" },
    ]);
    expect(r.results.map((x) => x.ok)).toEqual([true, true]);
  });
});

describe("tables", () => {
  it("keeps every column when headers repeat", () => {
    expect(reading.uniqueHeaders(["Name", "Name", "Age", "Name"])).toEqual(["Name", "Name_2", "Age", "Name_3"]);
  });
});

describe("find", () => {
  it("lists matches in page order, by text and by the name of a control", () => {
    document.body.innerHTML =
      '<input placeholder="Save as"><p>Save early</p><button aria-label="Save now">x</button><a href="/s">Save <b>all</b></a><p>Nothing</p>';
    const r = reading.find({ text: "save" });
    expect(r.count).toBe(4);
    expect([...r.text.matchAll(/Save (as|early|now|all)/g)].map((m) => m[1]).filter((w, i, a) => a.indexOf(w) === i)).toEqual([
      "as",
      "early",
      "now",
      "all",
    ]);
    expect(reading.find({ text: "Save early", exact: true }).count).toBe(1);
  });
});
