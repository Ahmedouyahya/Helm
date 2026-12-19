// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { installLayout } from "../../support/jsdom.ts";

installLayout();
const reading = await import("../../../packages/extension/src/content/read.ts");
const { buildSnapshot } = await import("../../../packages/extension/src/content/snapshot.ts");

describe("check and expect agree", () => {
  it("a hidden first match does not hide a visible second one", () => {
    document.body.innerHTML = '<p class="msg" hidden>old</p><p class="msg">new</p>';
    expect(reading.check({ selector: ".msg" }).met).toBe(true);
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
