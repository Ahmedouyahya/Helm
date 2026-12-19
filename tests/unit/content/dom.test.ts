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

  it("throws ELEMENT_NOT_FOUND for unknown refs, selectors and labels", () => {
    expect(() => dom.resolve({ ref: "e99999" })).toThrow(/not on the page/);
    expect(() => dom.resolve({ selector: "#nope" })).toThrow(/No element/);
    expect(() => dom.resolve({ label: "Nothing" })).toThrow(/Nothing labelled/);
    expect(() => dom.resolve({})).toThrow(/Give ref/);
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
