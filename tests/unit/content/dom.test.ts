// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { installLayout } from "../../support/jsdom.ts";

installLayout();

const dom = await import("../../../packages/extension/src/content/dom.ts");
const { buildSnapshot } = await import("../../../packages/extension/src/content/snapshot.ts");
const { formatSnapshot } = await import("@helm/shared");
const { waitIdle } = await import("../../../packages/extension/src/content/wait.ts");

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("roles and accessible names", () => {
  it("names controls from labels, aria and text", () => {
    document.body.innerHTML = `
      <label for="e">Email</label><input id="e" type="email">
      <label>Plan <select id="p"><option>Free</option><option>Pro</option></select></label>
      <button aria-label="Close dialog">×</button>
      <span id="lb">Search the site</span><input id="s" aria-labelledby="lb">
      <a href="/x">Read <b>more</b></a>
      <input id="ph" placeholder="Your name">
      <div role="button" tabindex="0">Custom</div>
      <h2>Section</h2>`;
    const $ = (s: string) => document.querySelector(s) as Element;
    expect([dom.roleOf($("#e")), dom.accName($("#e"))]).toEqual(["textbox", "Email"]);
    expect([dom.roleOf($("#p")), dom.accName($("#p"))]).toEqual(["combobox", "Plan"]);
    expect(dom.accName($("button"))).toBe("Close dialog");
    expect(dom.accName($("#s"))).toBe("Search the site");
    expect([dom.roleOf($("a")), dom.accName($("a"))]).toEqual(["link", "Read more"]);
    expect(dom.accName($("#ph"))).toBe("Your name");
    expect(dom.roleOf($("[role=button]"))).toBe("button");
    expect(dom.headingLevel($("h2"))).toBe(2);
  });

  it("detects sensitive fields", () => {
    document.body.innerHTML = `<input id="a" type="password"><input id="b" autocomplete="cc-number"><input id="c" name="q">`;
    expect(dom.isSensitiveField(document.getElementById("a") as Element)).toBe(true);
    expect(dom.isSensitiveField(document.getElementById("b") as Element)).toBe(true);
    expect(dom.isSensitiveField(document.getElementById("c") as Element)).toBe(false);
  });
});

describe("refs", () => {
  it("assigns stable refs and resolves them", () => {
    document.body.innerHTML = `<button>One</button><button>Two</button>`;
    const [a, b] = Array.from(document.querySelectorAll("button"));
    const ra = dom.refFor(a as Element);
    const rb = dom.refFor(b as Element);
    expect(ra).not.toBe(rb);
    expect(dom.refFor(a as Element)).toBe(ra);
    expect(dom.resolve({ ref: ra }).el).toBe(a);
    expect(a?.getAttribute(dom.REF_ATTR)).toBe(ra);
  });

  it("self-heals a re-rendered element by role + name", () => {
    document.body.innerHTML = `<button>Save</button>`;
    const old = document.querySelector("button") as Element;
    const ref = dom.refFor(old, "button", "Save");
    document.body.innerHTML = `<div><button>Save</button></div>`;
    const r = dom.resolve({ ref });
    expect(r.el.textContent).toBe("Save");
    expect(r.healed).toContain("re-rendered");
  });

  it("finds a re-rendered element among others of its name by its row, or not at all", () => {
    const rows = (names: string[]) =>
      `<table>${names.map((n) => `<tr><td>${n}</td><td><button>Delete</button></td></tr>`).join("")}</table>`;
    document.body.innerHTML = rows(["Ada", "Grace", "Linus"]);
    const ref = dom.refFor(document.querySelectorAll("button")[1] as Element, "button", "Delete");
    document.body.innerHTML = rows(["Ada", "Grace", "Linus"]);
    expect(() => dom.resolve({ ref })).toThrow(/3 elements are now called "Delete"/);
    dom.placeRef(ref, "Grace");
    expect(dom.resolve({ ref }).el.closest("tr")?.textContent).toContain("Grace");
    document.body.innerHTML = rows(["Ada", "Linus"]);
    expect(() => dom.resolve({ ref })).toThrow(/not on the page/);
  });

  it("throws ELEMENT_NOT_FOUND for unknown refs, selectors and labels", () => {
    expect(() => dom.resolve({ ref: "e99999" })).toThrow(/not on the page/);
    expect(() => dom.resolve({ selector: "#nope" })).toThrow(/No element/);
    expect(() => dom.resolve({ label: "Nothing" })).toThrow(/Nothing labelled/);
    expect(() => dom.resolve({})).toThrow(/Give ref/);
  });

  it("takes the label that answers best, not the first that contains it", () => {
    document.body.innerHTML = `<a href="/1">report issues here</a><a href="/2">issues</a><a href="/3">Issues 330 (330)</a>
      <a href="/4">video tutorials</a><a href="/5">Try the Tutorial first</a><a href="/6">Inbox (4)</a><a href="/7">Room 12</a>`;
    const href = (l: string) => dom.findByLabel(l)?.getAttribute("href");
    expect(href("Issues")).toBe("/3");
    expect(href("issues")).toBe("/2");
    expect(href("Tutorial")).toBe("/5");
    expect(href("inbox")).toBe("/6");
    expect(href("Room 12")).toBe("/7");
    expect(href("tutor")).toBe("/4");
  });
  it("says so when several elements have the label", () => {
    document.body.innerHTML = `<button>Delete</button><button>Delete</button><button>Save</button><div tabindex="0"><button>Open</button></div>`;
    expect(dom.resolve({ label: "Delete" }).healed).toContain('2 elements answer to "Delete"');
    expect(dom.resolve({ label: "Save" }).healed).toBeUndefined();
    expect(dom.resolve({ label: "Open" }).healed).toBeUndefined();
  });

  it("finds by label, exact before partial", () => {
    document.body.innerHTML = `<button>Sign in with Google</button><button>Sign in</button>`;
    expect(dom.findByLabel("sign in")?.textContent).toBe("Sign in");
    expect(dom.findByLabel("google")?.textContent).toBe("Sign in with Google");
  });
});

describe("shadow DOM traversal", () => {
  it("walks open shadow roots and slotted content", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const sr = host.attachShadow({ mode: "open" });
    sr.innerHTML = `<button>Inside</button><slot></slot>`;
    host.innerHTML = `<a href="/l">Slotted</a>`;
    const names = Array.from(dom.walk(document)).map((e) => e.localName);
    expect(names).toContain("button");
    expect(names).toContain("a");
    expect(dom.deepQuery("button")?.textContent).toBe("Inside");
  });

  it("skips the Helm overlay", () => {
    document.body.innerHTML = `<helm-overlay><button>Stop</button></helm-overlay><button>Real</button>`;
    const buttons = Array.from(dom.walk(document)).filter((e) => e.localName === "button");
    expect(buttons.map((b) => b.textContent)).toEqual(["Real"]);
  });
});

describe("snapshot", () => {
  it("lists visible interactive elements, masks passwords, skips hidden ones", () => {
    document.title = "Fixture";
    document.body.innerHTML = `
      <h1>Sign in</h1>
      <label>Email <input type="email" value="a@b.c"></label>
      <label>Password <input type="password" value="hunter2"></label>
      <button hidden>Ghost</button>
      <div style="display:none"><button>Also hidden</button></div>
      <button disabled>Later</button>
      <a href="https://example.com/x">Docs</a>`;
    const snap = buildSnapshot("interactive");
    const text = formatSnapshot(snap);
    expect(text).toMatch(/\[e\d+\] heading "Sign in" level=1/);
    expect(text).toMatch(/\[e\d+\] textbox "Email" type=email value="a@b.c"/);
    expect(text).toContain('value="***"');
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("Ghost");
    expect(text).not.toContain("Also hidden");
    expect(text).toMatch(/button "Later" disabled/);
    expect(text).toMatch(/link "Docs"/);
  });

  it("caps very large pages", () => {
    document.body.innerHTML = Array.from({ length: 600 }, (_, i) => `<button>b${i}</button>`).join("");
    const snap = buildSnapshot("interactive");
    expect(snap.nodes.length).toBeLessThanOrEqual(400);
    expect(snap.truncated).toBeGreaterThan(0);
  });
});

describe("waitIdle", () => {
  it("resolves after the DOM is quiet", async () => {
    const t0 = Date.now();
    const p = waitIdle(80, 2000);
    const timer = setInterval(() => document.body.append(document.createElement("i")), 20);
    setTimeout(() => clearInterval(timer), 200);
    const r = await p;
    expect(r.quiet).toBe(true);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(250);
  });
  it("gives up at the cap on a page that never settles", async () => {
    const timer = setInterval(() => document.body.append(document.createElement("i")), 10);
    const r = await waitIdle(100, 300);
    clearInterval(timer);
    expect(r.quiet).toBe(false);
    expect(r.ms).toBeGreaterThanOrEqual(290);
  });
});

describe("waitIdle with pending page work", () => {
  // stands in for the page hook: answers the busy query with "timers requests"
  const answer = (detail: string) => {
    const on = () => document.dispatchEvent(new CustomEvent("__helm_busy", { detail }));
    document.addEventListener("__helm_busy?", on);
    return () => document.removeEventListener("__helm_busy?", on);
  };
  it("does not let a page that always has a timer pending cost the whole cap", async () => {
    const off = answer("1 0");
    const r = await waitIdle(50, 4000);
    off();
    expect(r.quiet).toBe(true);
    expect(r.ms).toBeGreaterThanOrEqual(1000);
    expect(r.ms).toBeLessThan(2000);
  });
  it("returns soon when nothing is pending and nothing can be missing from the counts", async () => {
    for (const [detail, least, most] of [
      ["0 0 0 2", 55, 130],
      ["0 0 0 1", 115, 190],
      ["0 0 0 0", 195, 290],
    ] as const) {
      const off = answer(detail);
      const r = await waitIdle();
      off();
      expect(r.quiet).toBe(true);
      expect(r.ms).toBeGreaterThanOrEqual(least);
      expect(r.ms).toBeLessThan(most);
    }
  });
  it("gives what a request brings a moment to reach the page", async () => {
    let off = answer("0 1 0 2");
    setTimeout(() => {
      off();
      off = answer("0 0 0 2");
    }, 150);
    const r = await waitIdle();
    off();
    expect(r.ms).toBeGreaterThanOrEqual(200);
    expect(r.ms).toBeLessThan(330);
  });
  it("does not wait the whole cap for a page that never rests", async () => {
    const off = answer("0 0 0 2");
    const ticker = setInterval(() => document.body.setAttribute("data-tick", String(Math.random())), 15);
    const r = await waitIdle();
    clearInterval(ticker);
    off();
    expect(r.quiet).toBe(false);
    expect(r.ms).toBeGreaterThanOrEqual(1200);
    expect(r.ms).toBeLessThan(1500);
  });
  it("gives a page that took over a link a moment to begin going there", async () => {
    const off = answer("0 0 0 2");
    const here = location.href;
    setTimeout(() => history.pushState({}, "", "/elsewhere"), 250);
    const r = await waitIdle(undefined, undefined, true, true);
    expect(location.pathname).toBe("/elsewhere");
    expect(r.ms).toBeLessThan(450);
    const still = await waitIdle(undefined, undefined, true, true);
    history.replaceState({}, "", here);
    off();
    expect(still.ms).toBeGreaterThanOrEqual(600);
    expect(still.ms).toBeLessThan(800);
  });
  it("waits for a request in flight up to the cap", async () => {
    const off = answer("0 1");
    const r = await waitIdle(50, 400);
    off();
    expect(r.quiet).toBe(false);
  });
});

describe("what site memory is told about a target", () => {
  it("never names an editor after its content", () => {
    document.body.innerHTML = `<div id="a" contenteditable="true">my secret draft</div>
      <div id="b" contenteditable="true" aria-label="Message">hello there</div>
      <label>Email <input id="c" value="typed@example.com"></label><button id="d">Send</button>`;
    const t = (id: string) => dom.targetOf(document.getElementById(id) as Element);
    expect(t("a").name).toBe("");
    expect(t("b").name).toBe("Message");
    expect(t("c").name).toBe("Email");
    expect(t("d")).toEqual({ role: "button", name: "Send" });
  });
});

describe("label misses", () => {
  it("suggests the closest labels on the page", () => {
    document.body.innerHTML = `<button>Sign in</button><button>Sign up</button><a href="/c">Contact sales</a><button>Cancel</button>`;
    expect(dom.similarLabels("Signin now")).toEqual(["Sign in", "Sign up"]);
    expect(dom.similarLabels("zzz")).toEqual([]);
    expect(() => dom.resolve({ label: "Log in to sign" })).toThrow(/Nothing labelled/);
    try {
      dom.resolve({ label: "sign on" });
    } catch (e) {
      expect((e as { hint?: string }).hint).toContain('Closest labels here: "Sign in", "Sign up"');
    }
  });
});

describe("finding controls without walking the page", () => {
  const html = `<main><h1>Title</h1><p>Intro <a href="/a">First</a></p><div role="status">Saved</div>
    <ul><li><button>Edit one</button></li><li><button aria-label="Edit two">x</button></li></ul><input placeholder="Edit three"></main>`;
  const controlsOf = (els: ArrayLike<Element>) => Array.from(els).filter((e) => dom.isCandidate(e) || dom.headingLevel(e));

  it("gives the same controls in the same order as the walk", () => {
    document.body.innerHTML = html;
    expect(controlsOf(dom.controls())).toEqual(controlsOf(dom.walk(document)));
    expect(Array.isArray(dom.controls())).toBe(false);
  });

  it("walks a page that has shadow roots, and does not count Helm's overlay as one", () => {
    document.body.innerHTML = html;
    const overlay = document.createElement(dom.OVERLAY_TAG);
    overlay.attachShadow({ mode: "open" }).innerHTML = "<button>Stop</button>";
    document.documentElement.append(overlay);
    expect(dom.shadowRootsIn(document)).toHaveLength(0);
    const card = document.createElement("user-card");
    card.attachShadow({ mode: "open" }).innerHTML = "<div><button>Inside</button></div>";
    document.querySelector("main")?.append(card);
    const nested = document.createElement("div");
    nested.attachShadow({ mode: "open" }).innerHTML = "<button>Deeper</button>";
    card.shadowRoot?.append(nested);
    expect(dom.shadowRootsIn(document)).toHaveLength(2);
    const names = controlsOf(dom.controls()).map(dom.accName);
    expect(names.slice(-2)).toEqual(["Inside", "Deeper"]);
    expect(names).not.toContain("Stop");
    overlay.remove();
  });

  it("passes over parts of the page without the text", () => {
    document.body.innerHTML = html;
    expect(dom.withText("first").map((e) => e.localName)).toEqual(["main", "p", "a"]);
    expect(dom.withText("nowhere")).toEqual([]);
  });

  it("slotted content comes where its slot is, once", () => {
    document.body.innerHTML = "<div id=host><b slot=x>B</b><i>I</i></div><p>after</p>";
    const host = document.querySelector("#host") as Element;
    host.attachShadow({ mode: "open" }).innerHTML = "<slot></slot><u></u><slot name=x></slot>";
    expect(dom.walk(document.body).map((e) => e.localName)).toEqual(["div", "slot", "i", "u", "slot", "b", "p"]);
  });

  it("counts what is past the cap without reading it", () => {
    document.body.innerHTML = Array.from({ length: 450 }, (_, i) => `<button>B${i}</button>`).join("");
    const snap = buildSnapshot("interactive");
    expect([snap.nodes.length, snap.truncated]).toEqual([400, 50]);
  });
});
