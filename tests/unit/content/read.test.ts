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

describe("one entry per control", () => {
  const names = () => buildSnapshot("interactive").nodes.map((n) => `${n.role} ${n.name}${n.attrs?.level ? ` h${n.attrs.level}` : ""}`);

  it("leaves out a row or heading that only wraps a control of the same name", () => {
    document.body.innerHTML = `
      <div tabindex="0" aria-label="AI News"><div role="treeitem" aria-label="AI News">A</div></div>
      <li tabindex="0"><button aria-label="Voice (category)"></button><h3>Voice</h3></li>
      <h2><a href="/a">First post</a></h2>`;
    expect(names()).toEqual(["treeitem AI News", "button Voice (category) h3", "link First post h2"]);
  });

  it("keeps a row that says more than the button in it", () => {
    document.body.innerHTML = '<div tabindex="0">Mail from Ann <button>Archive</button></div><h2>Title</h2>';
    expect(names()).toEqual(["clickable Mail from Ann Archive", "button Archive", "heading Title h2"]);
  });

  it("reads marks that stand alone on a line with their neighbours", async () => {
    const { joinMarks } = await import("../../../packages/shared/src/text.ts");
    expect(joinMarks("ann\n\u2014\n21:13\nHello\n[\n21:14\n]\nBye")).toBe("ann \u2014 21:13\nHello\n[21:14]\nBye");
    expect(joinMarks("a\n\n-\n\nb")).toBe("a\n\n-\n\nb");
    expect(joinMarks("Total\n-5")).toBe("Total\n-5");
  });
});

describe("reading a long page", () => {
  it("goes on from an offset, and names the part it read as it can be selected", () => {
    document.body.innerHTML = `<div role="main">${"a".repeat(300)}END</div>`;
    const first = reading.read({ maxChars: 100 });
    expect(first.source).toBe("[role=main]");
    expect(first.text).toContain("offset:100");
    expect(reading.read({ offset: 300 }).text).toBe("END");
  });
});
