// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { installLayout } from "../../support/jsdom.ts";

installLayout();
const { appear, awaitChange, locateTarget } = await import("../../../packages/extension/src/content/await.ts");
const { pageOutline } = await import("../../../packages/extension/src/content/outline.ts");
const later = (ms: number, fn: () => void) => setTimeout(fn, ms);

beforeEach(() => {
  document.body.innerHTML = '<main><p id="s">Working</p><button disabled>Pay</button></main>';
});

describe("waiting for a change", () => {
  it("answers with the first of several outcomes, soon after it happens", async () => {
    later(60, () => (document.querySelector("#s") as HTMLElement).append(" Order placed"));
    const t0 = Date.now();
    const r = await awaitChange({ any: [{ text: "declined" }, { text: "order placed" }], ms: 3000 });
    expect(r.met).toBe(1);
    expect(r.where?.join()).toContain("Order placed");
    expect(Date.now() - t0).toBeLessThan(600);
  });

  it("waits until a control can be used, not just until it is there", async () => {
    later(80, () => document.querySelector("button")?.removeAttribute("disabled"));
    expect((await awaitChange({ any: [{ label: "Pay" }], ms: 20 })).why).toContain("disabled");
    expect((await awaitChange({ any: [{ label: "Pay" }], ms: 2000 })).met).toBe(0);
  });

  it("ends early when the page reports an error, and reports the same one only once", async () => {
    later(40, () => document.body.insertAdjacentHTML("beforeend", '<div role="alert">Your card was declined</div>'));
    const r = await awaitChange({ any: [{ text: "Order placed" }], ms: 3000 });
    expect(r).toMatchObject({ met: -1, alert: "Your card was declined" });
    expect((await awaitChange({ any: [{ text: "Order placed" }], ms: 60 })).alert).toBeUndefined();
  });

  it("notices any change in one part, and only there", async () => {
    document.body.insertAdjacentHTML("beforeend", '<div id="other">x1</div>');
    later(30, () => (document.querySelector("#other") as HTMLElement).append(" more"));
    later(120, () => (document.querySelector("#s") as HTMLElement).append(" done"));
    const r = await awaitChange({ any: [], change: true, within: "#s", ms: 3000 });
    expect(r.where).toEqual(["+ Working done", "- Working"]);
  });
});

describe("targets that are on their way", () => {
  it("does not make an action wait long for something a quiet page does not have", async () => {
    const t0 = Date.now();
    await expect(locateTarget({ label: "Nope" })).rejects.toMatchObject({ code: "ELEMENT_NOT_FOUND" });
    expect(Date.now() - t0).toBeLessThan(900);
  });

  it("waits for the next step of a flow", async () => {
    later(100, () => document.body.insertAdjacentHTML("beforeend", "<button>Next</button>"));
    expect(await appear({ label: "Next", ms: 2000, enabled: true })).toBe(true);
    expect(await appear({ label: "Never", ms: 50 })).toBe(false);
  });
});

describe("page outline", () => {
  it("keeps names of fields and the menu, never values or the way out", () => {
    document.body.innerHTML = `<nav><a href="/orders">Orders</a><a href="/logout">Log out</a></nav>
      <label>Email <input value="ada@example.com"></label><input type="password" aria-label="Password" value="hunter2">`;
    const o = pageOutline();
    expect(o.menu.map((l) => l.name)).toEqual(["Orders"]);
    expect(o.fields).toEqual(["Email", "Password"]);
    expect(JSON.stringify(o)).not.toMatch(/ada@|hunter2/);
  });
});
