import { beforeEach, describe, expect, it, vi } from "vitest";
import { installChrome } from "../../support/chrome-fake.ts";

installChrome();
const chrome = globalThis.chrome;
const written: string[] = [];
let refuse = false;
vi.mock("../../../packages/extension/src/background/services/clipboard.ts", () => ({
  writeClipboard: async (t: string) => {
    if (refuse) throw new Error("no clipboard here");
    written.push(t);
  },
}));
const { onBrowserOpened, onPageCopy, onPageOpen, withEffects } = await import(
  "../../../packages/extension/src/background/services/effects.ts"
);
const { store } = await import("../../../packages/extension/src/background/core/store.ts");
await store.ready;

const newTab = async (url = "https://shop.test/"): Promise<number> => (await chrome.tabs.create({ url, active: false })).id as number;
const click = (tabId: number, during: () => unknown, tool = "browser_click") =>
  withEffects({ tool, tabId, agent: "Test" }, async () => {
    await during();
    return { text: "Clicked" };
  });

beforeEach(() => {
  written.length = 0;
  refuse = false;
});

describe("new tabs a page asks for", () => {
  it("opens one in the background, gives it to the agent and names it", async () => {
    const tab = await newTab();
    store.meta(tab).lease = { session: "s1", agent: "Test", at: 1 };
    const r = await click(tab, () => onPageOpen(tab, "https://shop.test/report"));
    const id = Number(/Opened in a new tab: \[(\d+)\] shop\.test\/report/.exec(r.text)?.[1]);
    expect((await chrome.tabs.get(id)).active).toBe(false);
    expect(store.peek(id)).toMatchObject({ owned: true, agent: "Test", lastUsed: 0, lease: { session: "s1" } });
  });

  it("opens one per action, as a real click would", async () => {
    const tab = await newTab();
    const r = await click(tab, () => {
      for (let i = 0; i < 4; i++) onPageOpen(tab, `https://shop.test/${i}`);
    });
    expect(r.text.match(/Opened in a new tab/g)).toHaveLength(1);
    expect(r.text).toContain("3 more new tab(s)");
  });

  it("opens web addresses only", async () => {
    const tab = await newTab();
    const n = (await chrome.tabs.query({})).length;
    for (const url of ["javascript:alert(1)", "file:///etc/passwd", "chrome://settings", "", 7]) {
      const r = await click(tab, () => onPageOpen(tab, url));
      expect(r.text).toContain("without a web address");
    }
    expect(await chrome.tabs.query({})).toHaveLength(n);
  });

  it("does nothing outside an action on that tab, or for a call that only looks", async () => {
    const tab = await newTab();
    const other = await newTab();
    const n = (await chrome.tabs.query({})).length;
    onPageOpen(tab, "https://ads.test/");
    await click(other, () => onPageOpen(tab, "https://ads.test/"));
    await click(tab, () => onPageOpen(tab, "https://ads.test/"), "browser_snapshot");
    expect(await onPageCopy(tab, "x")).toBe(false);
    expect(await chrome.tabs.query({})).toHaveLength(n);
    expect(written).toEqual([]);
  });

  it("adopts a tab the browser opened itself", async () => {
    const tab = await newTab();
    const opened = await newTab("https://pay.test/");
    const r = await click(tab, () => onBrowserOpened(tab, opened, "https://pay.test/"));
    expect(r.text).toContain(`[${opened}] pay.test`);
    expect(store.peek(opened)?.owned).toBe(true);
    // the user opens one later, with no call running: it stays the user's
    const theirs = await newTab("https://user.test/");
    onBrowserOpened(tab, theirs, "https://user.test/");
    expect(store.peek(theirs)?.owned).toBeFalsy();
  });
});

describe("text a page copies", () => {
  it("does not keep the same click from opening a tab", async () => {
    const tab = await newTab();
    const r = await click(tab, () => {
      void onPageCopy(tab, "link");
      onPageOpen(tab, "https://shop.test/both");
    });
    expect(r.text).toMatch(/Opened in a new tab: \[\d+\] shop\.test\/both/);
    expect(r.text).toContain("copied 4 characters");
  });

  it("is written and quoted in the result", async () => {
    const tab = await newTab();
    const r = await click(tab, async () => expect(await onPageCopy(tab, 'A"1\nB')).toBe(true));
    expect(written).toEqual(['A"1\nB']);
    expect(r.text).toContain('copied 5 characters to the clipboard: "A\\"1 B"');
  });

  it("says so when the clipboard refuses, and tells the page", async () => {
    const tab = await newTab();
    refuse = true;
    const r = await click(tab, async () => expect(await onPageCopy(tab, "x")).toBe(false));
    expect(r.text).toContain("the clipboard refused it: no clipboard here");
  });
});
