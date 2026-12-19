// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { installLayout } from "../../support/jsdom.ts";

installLayout();
const { click, hover, press, select, type } = await import("../../../packages/extension/src/content/actions/index.ts");
const { clipToViewport } = await import("../../../packages/extension/src/content/actions/pointer.ts");
const { buttonsMask, moveFocus } = await import("../../../packages/extension/src/content/input.ts");
const { buildSnapshot } = await import("../../../packages/extension/src/content/snapshot.ts");

/** Render html and return a ref for the element matching `sel` (via a snapshot, as the agent would). */
function page(html: string): void {
  document.body.innerHTML = html;
  buildSnapshot("interactive");
}
const ref = (sel: string) => document.querySelector(sel)?.getAttribute("data-helm-ref") ?? "";
const input = (sel: string) => document.querySelector(sel) as HTMLInputElement;

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("mouse buttons", () => {
  it("uses the DOM buttons bitmask (right 2, middle 4)", () => {
    expect([0, 1, 2].map(buttonsMask)).toEqual([1, 4, 2]);
  });

  it("reports the right buttons value for a right click", async () => {
    page('<button id="b">Menu</button>');
    const seen: number[] = [];
    document.getElementById("b")?.addEventListener("mousedown", (e) => seen.push(e.buttons));
    await click({ ref: ref("#b"), button: "right" });
    expect(seen).toEqual([2]);
  });
});

describe("typing", () => {
  it("types text ending in whitespace (the fast path used to throw)", async () => {
    page('<input id="q" aria-label="Q">');
    for (const text of ["hello ", "line\n", "tab\t"]) {
      await type({ ref: ref("#q"), text, clear: true, submit: false });
      expect(input("#q").value).toBe(text.replace("\n", ""));
    }
  });

  it("respects maxlength and says so", async () => {
    page('<input id="q" aria-label="Q" maxlength="3">');
    const r = await type({ ref: ref("#q"), text: "abcdef", clear: true, submit: false });
    expect(input("#q").value).toBe("abc");
    expect(r.summary).toContain("only 3 of 6");
  });

  it("leaves the field alone when the page cancels beforeinput", async () => {
    page('<input id="q" aria-label="Q" value="keep">');
    input("#q").addEventListener("beforeinput", (e) => e.preventDefault());
    const r = await type({ ref: ref("#q"), text: "x", clear: false, submit: false });
    expect(input("#q").value).toBe("keep");
    expect(r.summary).toContain("blocked");
  });

  it("appends without clear, and types at the caret when the field already had focus", async () => {
    page('<input id="q" aria-label="Q" value="ac">');
    await type({ ref: ref("#q"), text: "d", clear: false, submit: false });
    expect(input("#q").value).toBe("acd");
    input("#q").focus();
    input("#q").setSelectionRange(1, 1);
    await type({ ref: ref("#q"), text: "b", clear: false, submit: false });
    expect(input("#q").value).toBe("abcd");
  });
});

describe("keys", () => {
  it("Enter in a field does not submit an invalid form", async () => {
    page('<form id="f"><input id="q" aria-label="Q" required><button>Go</button></form>');
    let submitted = 0;
    document.getElementById("f")?.addEventListener("submit", (e) => {
      e.preventDefault();
      submitted++;
    });
    await press({ key: "Enter", ref: ref("#q") });
    expect(submitted).toBe(0);
    input("#q").value = "x";
    await press({ key: "Enter", ref: ref("#q") });
    expect(submitted).toBe(1);
  });

  it("Space checks a radio button", async () => {
    page('<input type="radio" id="r" aria-label="R">');
    await press({ key: "Space", ref: ref("#r") });
    expect(input("#r").checked).toBe(true);
  });

  it("sends keys to a ref that cannot take focus, not to <body>", async () => {
    page('<div id="canvas" role="button" aria-label="Game">x</div>');
    const el = document.getElementById("canvas") as HTMLElement;
    el.removeAttribute("tabindex");
    const got: string[] = [];
    el.addEventListener("keydown", (e) => got.push(e.key));
    await press({ key: "ArrowUp", ref: ref("#canvas") });
    expect(got).toEqual(["ArrowUp"]);
  });

  it("Tab follows positive tabindex first, then document order", () => {
    document.body.innerHTML = '<input id="a"><input id="b" tabindex="2"><input id="c" tabindex="1">';
    moveFocus(null, false);
    expect(document.activeElement?.id).toBe("c");
    moveFocus(document.activeElement, false);
    expect(document.activeElement?.id).toBe("b");
    moveFocus(document.activeElement, false);
    expect(document.activeElement?.id).toBe("a");
  });
});

describe("select", () => {
  it("never picks a disabled option", async () => {
    page('<select id="s" aria-label="S"><option value="a">A</option><option value="b" disabled>B</option></select>');
    await expect(select({ ref: ref("#s"), values: ["B"] })).rejects.toMatchObject({ code: "INVALID_ARGS" });
  });

  it("picks custom options inside the popup the control points to, not a look-alike nav item", async () => {
    page(
      '<nav><ul><li id="nav">Red</li></ul></nav><div id="c" role="combobox" aria-label="Color" aria-controls="lb" tabindex="0">pick</div><ul id="lb" role="listbox"><li role="option" id="opt">  Red </li></ul>',
    );
    const clicked: string[] = [];
    for (const id of ["nav", "opt"]) document.getElementById(id)?.addEventListener("click", () => clicked.push(id));
    await select({ ref: ref("#c"), values: ["red"] });
    expect(clicked).toEqual(["opt"]);
  });
});

describe("hover", () => {
  it("leaves the previous element before entering the next", async () => {
    page('<button id="a">A</button><button id="b">B</button>');
    const log: string[] = [];
    for (const id of ["a", "b"]) {
      const el = document.getElementById(id) as HTMLElement;
      for (const t of ["mouseenter", "mouseleave"]) el.addEventListener(t, () => log.push(`${t}:${id}`));
    }
    await hover({ ref: ref("#a") });
    await hover({ ref: ref("#b") });
    expect(log).toEqual(["mouseenter:a", "mouseleave:a", "mouseenter:b"]);
  });
});

describe("locate", () => {
  it("clips a box to the viewport instead of shifting it", () => {
    const r = clipToViewport({ left: -50, top: 10, right: 50, bottom: 30 });
    expect(r).toEqual({ x: 0, y: 10, width: 50, height: 20 });
  });
});
