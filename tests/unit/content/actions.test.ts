// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { installLayout } from "../../support/jsdom.ts";

installLayout();
const { click, hover, press, select, type, whatIs } = await import("../../../packages/extension/src/content/actions/index.ts");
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

describe("what an action is about to press", () => {
  it("names the control an icon is in, and the button that sends the form", async () => {
    page('<button aria-label="Delete draft"><b id="i">x</b></button><form><input id="q" aria-label="Name"><button>Pay now</button></form>');
    expect((await whatIs({ selector: "#i" })).names).toContain("Delete draft");
    expect((await whatIs({ selector: "#q" })).names).toEqual(["Name", "Name"]);
    expect((await whatIs({ selector: "#q", sends: true })).names).toContain("Pay now");
    document.querySelector("button")?.focus();
    expect((await whatIs({})).names).toContain("Delete draft");
    page('<iframe id="f" title="Shop"></iframe>');
    expect(await whatIs({ selector: "#f" })).toMatchObject({ frame: true });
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

describe("fields with a fixed form", () => {
  it("refuses a value the browser would drop, before touching the field", async () => {
    page('<input id="d" type="date" aria-label="Day" value="2026-01-02">');
    await expect(type({ ref: ref("#d"), text: "21/12/2026", clear: true, submit: false })).rejects.toThrow(/YYYY-MM-DD/);
    expect(input("#d").value).toBe("2026-01-02");
  });

  it("sets pickers and sliders whole and tells the page", async () => {
    page('<input id="c" type="color" aria-label="Tint"><input id="r" type="range" min="0" max="50" aria-label="Volume">');
    const seen: string[] = [];
    for (const t of ["input", "change"]) document.body.addEventListener(t, (e) => seen.push(`${(e.target as Element).id}:${e.type}`));
    await type({ ref: ref("#c"), text: "#FF8800", clear: true, submit: false });
    expect(input("#c").value).toBe("#ff8800");
    expect(seen).toEqual(["c:input", "c:change"]);
    const r = await type({ ref: ref("#r"), text: "70", clear: true, submit: false });
    expect(r.summary).toContain('now holds "50"');
    await expect(type({ ref: ref("#c"), text: "orange", clear: true, submit: false })).rejects.toThrow(/#rrggbb/);
  });

  it("says when the page kept something else than what was typed", async () => {
    page('<input id="q" aria-label="Code">');
    input("#q").addEventListener("input", () => {
      input("#q").value = input("#q").value.replace(/\D/g, "");
    });
    expect((await type({ ref: ref("#q"), text: "a1b2", clear: true, submit: false })).summary).toContain('now holds "12"');
    expect((await type({ ref: ref("#q"), text: "34", clear: true, submit: false })).summary).not.toContain("Note");
  });
});

describe("what the page sees", () => {
  it("gets legacy key codes from the event itself", async () => {
    page('<input id="q" aria-label="Q">');
    const seen: string[] = [];
    for (const t of ["keydown", "keypress"])
      input("#q").addEventListener(t, (e) => seen.push(`${t} ${(e as KeyboardEvent).keyCode} ${(e as KeyboardEvent).charCode}`));
    await press({ ref: ref("#q"), key: "a" });
    expect(seen).toEqual(["keydown 65 0", "keypress 97 97"]);
  });

  it("gets focus events once, even when the window is not in front", async () => {
    page('<input id="a" aria-label="A"><input id="b" aria-label="B">');
    const seen: string[] = [];
    for (const t of ["focus", "blur"]) document.addEventListener(t, (e) => seen.push(`${(e.target as Element).id}:${t}`), true);
    const native = HTMLElement.prototype.focus;
    await click({ ref: ref("#a") });
    // a window in the background: the element becomes active and no event comes
    HTMLElement.prototype.focus = function (this: HTMLElement) {
      const stop = (e: Event) => e.stopImmediatePropagation();
      for (const t of ["focus", "blur"]) window.addEventListener(t, stop, true);
      native.call(this);
      for (const t of ["focus", "blur"]) window.removeEventListener(t, stop, true);
    };
    await click({ ref: ref("#b") });
    HTMLElement.prototype.focus = native;
    expect(seen).toEqual(["a:focus", "a:blur", "b:focus"]);
  });
});
