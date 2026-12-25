// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import type { Looked } from "../../../packages/extension/src/content/actions/risk.ts";
import { installLayout } from "../../support/jsdom.ts";

installLayout();
const { click, hover, press, select, type, whatIs } = await import("../../../packages/extension/src/content/actions/index.ts");
const { covers } = await import("../../../packages/extension/src/common/risk.ts");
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
    expect((await whatIs({ selector: "#q" })).names).toEqual(["Name"]);
    expect((await whatIs({ selector: "#q", sends: true })).names).toContain("Pay now");
    document.querySelector("button")?.focus();
    expect((await whatIs({})).names).toContain("Delete draft");
    page('<iframe id="f" title="Shop"></iframe>');
    expect(await whatIs({ selector: "#f" })).toMatchObject({ frame: true });
  });

  const sent = async (sel: string, types = false) => (await whatIs({ selector: sel, sends: true, types })).names;

  it("finds the button that sends the form the way the browser does", async () => {
    // a button elsewhere that names the form, an image button, and a type that is no type
    for (const html of [
      '<form id="f"><input id="q"></form><button form="f">Pay now</button>',
      '<button form="f">Pay now</button><form id="f"><input id="q"><button>Save</button></form>',
      '<form><input id="q"><input type="image" alt="Pay now"></form>',
      '<form><input id="q"><button type="nonsense">Pay now</button></form>',
      '<form id="o"></form><form><button form="o">Save</button><input id="q"><button>Pay now</button></form>',
      // no button sends it: the page does something of its own on Enter
      '<form><input id="q"><button type="button">Save</button><button type="button">Pay now</button></form>',
    ]) {
      page(html);
      expect(await sent("#q"), html).toContain("Pay now");
    }
    page('<form><input id="q"><button>Search</button><button>Delete all</button></form>');
    expect(await sent("#q")).not.toContain("Delete all");
  });

  it("counts everything around it that reacts to a click, but not what a box around a button talks about", async () => {
    const names = async (html: string) => {
      page(html);
      return (await whatIs({ selector: "#i" })).names.join("|");
    };
    expect(await names('<div onclick="1">Delete <svg id="i"></svg></div>')).toContain("Delete");
    expect(await names('<div tabindex="0">Delete <svg id="i"></svg></div>')).toContain("Delete");
    expect(await names('<div style="cursor: pointer">Delete <svg id="i"></svg></div>')).toContain("Delete");
    expect(await names('<div role="menuitemradio">Delete <svg id="i"></svg></div>')).toContain("Delete");
    expect(await names('<a href="/pay">Pay now <button id="i">?</button></a>')).toContain("Pay now");
    expect(await names('<div role="dialog" tabindex="0">Delete it? <button id="i">Cancel</button><button>Delete</button></div>')).toBe(
      "Cancel",
    );
    expect(await names('<a href="/post">Post <button id="i">Like</button> <button>Delete</button></a>')).toBe("Like|Post");
  });

  it("tells two buttons of the same name apart, and one button from inside and outside alike", async () => {
    page('<button id="a">Delete <b id="i">it</b></button><button id="b"><span id="j">Delete it</span></button>');
    const [a, i, b, j] = (await Promise.all(["#a", "#i", "#b", "#j"].map((selector) => whatIs({ selector })))) as [
      Looked,
      Looked,
      Looked,
      Looked,
    ];
    expect(a.risky).toHaveLength(1);
    expect(covers(a, i)).toBe(true);
    expect(covers(b, j)).toBe(true);
    expect(covers(a, b)).toBe(false);
    expect(covers(undefined, a)).toBe(false);
  });

  it("keeps a risky name whose letters are part of a harmless one around it", async () => {
    page('<button aria-label="PayPal"><b id="i">Pay</b></button>');
    expect((await whatIs({ selector: "#i" })).risky.map((r) => r.name)).toEqual(["Pay"]);
  });

  it("does not take what somebody wrote in an editor for the name of a button", async () => {
    page('<div id="e" contenteditable="true" aria-label="Message"><p id="p">I will pay and delete it</p></div>');
    expect((await whatIs({ selector: "#e", sends: true })).risky).toEqual([]);
    expect((await whatIs({ selector: "#p", sends: true })).risky).toEqual([]);
  });

  const none = { control: "", risky: [] };

  it("looks once more right before each press, also when it was the agent's own action that changed things", async () => {
    page('<button id="b">Next</button>');
    let clicks = 0;
    const b = input("#b");
    b.addEventListener("click", () => {
      clicks++;
      b.textContent = "Pay now";
    });
    const twice = await click({ selector: "#b", clickCount: 2, allowed: none });
    expect(twice.summary).toMatch(/^Clicked[\s\S]*clicked once only/);
    await expect(click({ selector: "#b", allowed: none })).rejects.toThrow(/changed after it was looked at/);
    await expect(press({ selector: "#b", key: "Enter", allowed: none })).rejects.toThrow(/changed after it was looked at/);
    expect(clicks).toBe(1);
    // the user said yes to exactly this
    await click({ selector: "#b", allowed: await whatIs({ selector: "#b" }) });
    expect(clicks).toBe(2);
    // a label with another name inside the same button
    b.innerHTML = '<span role="img" aria-label="Bin"><i id="i">x</i></span>';
    b.setAttribute("aria-label", "Delete all");
    await expect(click({ selector: "#i", allowed: none })).rejects.toThrow(/changed/);
  });

  it("does not send a form whose button the typing changed", async () => {
    page('<form><input id="q" aria-label="Amount"><button>Next</button></form>');
    let sent = 0;
    document.querySelector("form")?.addEventListener("submit", (e) => {
      e.preventDefault();
      sent++;
    });
    input("#q").addEventListener("input", () => {
      (document.querySelector("button") as Element).textContent = "Pay 5";
    });
    const r = await type({ selector: "#q", text: "5", clear: true, submit: true, allowed: none });
    expect(r.summary).toMatch(/Not submitted/);
    expect([sent, input("#q").value]).toEqual([0, "5"]);
  });

  it("does not open or pick something risky as if it were a choice", async () => {
    page(
      '<div role="combobox" id="c" tabindex="0">Action</div><ul role="listbox"><li role="option">Keep</li><li role="option">Delete</li></ul>',
    );
    let picked = "";
    for (const o of document.querySelectorAll("li")) o.addEventListener("click", () => (picked = o.textContent ?? ""));
    await expect(select({ selector: "#c", values: ["Delete"], asks: true })).rejects.toThrow(/asked before a click on "Delete"/);
    expect(picked).toBe("");
    await select({ selector: "#c", values: ["Keep"], asks: true });
    expect(picked).toBe("Keep");
  });

  it("sends a form with the button it named", async () => {
    page('<form id="f"><input id="q"></form><button form="f" name="go" value="pay">Pay now</button>');
    let by: string | null | undefined;
    document.querySelector("form")?.addEventListener("submit", (e) => {
      e.preventDefault();
      by = e.submitter?.textContent;
    });
    await type({ selector: "#q", text: "x", clear: true, submit: true });
    expect(by).toBe("Pay now");
  });

  it("looks at the field the text goes to, and at what has the focus inside the target of a key", async () => {
    page('<div id="w"><form><input id="q" aria-label="Card"><button>Pay now</button></form></div>');
    expect(await sent("#w")).not.toContain("Card");
    expect(await sent("#w", true)).toEqual(expect.arrayContaining(["Card", "Pay now"]));
    page('<div id="w" aria-label="Box"><button id="b">Pay now</button></div>');
    document.getElementById("b")?.focus();
    expect(await sent("#w")).toContain("Pay now");
  });

  it("names the button around an icon with a role, a label's button, and a component", async () => {
    page('<button aria-label="Delete draft"><span role="img" id="i" aria-label="Bin">x</span></button>');
    expect((await whatIs({ selector: "#i" })).names).toEqual(["Delete draft", "Bin"]);
    page('<label for="b" id="l">Go on</label><input type="submit" id="b" value="Pay now">');
    expect((await whatIs({ selector: "#l" })).names).toContain("Pay now");
    page('<button aria-label="Delete draft"><x-icon id="x"></x-icon></button><x-button aria-label="Pay now"><b id="s">x</b></x-button>');
    const icon = document.getElementById("x")?.attachShadow({ mode: "open" }) as ShadowRoot;
    icon.innerHTML = '<i tabindex="0">x</i>';
    (icon.querySelector("i") as HTMLElement).focus();
    expect((await whatIs({})).names).toContain("Delete draft");
    (document.querySelector("x-button") as Element).attachShadow({ mode: "open" }).innerHTML = "<button><slot></slot></button>";
    expect((await whatIs({ selector: "#s" })).names).toContain("Pay now");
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

describe("Helm's own overlay", () => {
  it("is not reported as covering what is clicked, anything else still is", async () => {
    page('<button id="b">Send</button><helm-overlay></helm-overlay><div id="m">Cookie banner</div>');
    const host = document.querySelector("helm-overlay") as HTMLElement;
    const button = document.getElementById("b") as HTMLElement;
    let under: Element = button;
    document.elementFromPoint = () => (host.style.display === "none" ? under : host);
    expect((await click({ ref: ref("#b") })).summary).not.toContain("covered");
    under = document.getElementById("m") as HTMLElement;
    expect((await click({ ref: ref("#b") })).summary).toContain("covered");
    expect(host.style.display).not.toBe("none");
  });
});
