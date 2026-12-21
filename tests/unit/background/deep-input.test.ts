import { beforeEach, expect, it } from "vitest";
import { loadBackground } from "../../support/background.ts";

const bg = await loadBackground();
const { fake } = bg;
const cdp = await import("../../../packages/extension/src/background/services/cdp.ts");
const { trustedClick, trustedDrag, trustedMove } = await import("../../../packages/extension/src/background/services/deep/input.ts");

/** A tab in the background: moves are answered only once something wakes the page, as in Chromium. */
const sent: string[] = [];
let tabId = 0;
beforeEach(async () => {
  bg.reset();
  tabId = fake.addTab({ url: "https://a.test/" }).id as number;
  await cdp.attach(tabId);
  sent.length = 0;
  let awake = false;
  fake.chrome.debugger.handler = (_tab: number, method: string, params?: unknown): unknown => {
    const p = (params ?? {}) as { type?: string; enabled?: boolean };
    if (method === "Emulation.setFocusEmulationEnabled") {
      awake = Boolean(p.enabled);
      sent.push(awake ? "wake" : "sleep");
    } else sent.push(p.type ?? method);
    return p.type === "mouseMoved" && !awake ? new Promise(() => {}) : {};
  };
});

it("a click does not wait for a move the browser holds back", async () => {
  await trustedClick(tabId, 5, 5);
  expect(sent).toEqual(["mouseMoved", "mousePressed", "mouseReleased"]);
});

it("a click that is looked at first waits until the page has had the move", async () => {
  await trustedClick(tabId, 5, 5, { clickCount: 2, before: async () => void sent.push("look") });
  expect(sent.slice(0, 5)).toEqual(["mouseMoved", "wake", "mouseMoved", "look", "mousePressed"]);
  expect(sent.slice(5)).toEqual(["mouseReleased", "look", "mousePressed", "mouseReleased", "sleep"]);
  sent.length = 0;
  const no = trustedClick(tabId, 5, 5, { before: () => Promise.reject(new Error("no")) });
  await expect(no).rejects.toThrow("no");
  expect(sent).toEqual(["mouseMoved", "wake", "mouseMoved", "sleep"]);
});

it("a hover wakes the page and lets it go again", async () => {
  await trustedMove(tabId, 5, 5);
  expect(sent).toEqual(["mouseMoved", "wake", "mouseMoved", "sleep"]);
});

it("a drag keeps the page awake until the button is up", async () => {
  await trustedDrag(tabId, { x: 0, y: 0 }, { x: 80, y: 0 });
  expect(sent.slice(0, 4)).toEqual(["mouseMoved", "wake", "mouseMoved", "mousePressed"]);
  expect(sent.slice(-2)).toEqual(["mouseReleased", "sleep"]);
});
