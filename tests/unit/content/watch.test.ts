// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const sent: { id: string; lines: string[]; more: number }[] = [];
vi.stubGlobal("chrome", {
  runtime: {
    sendMessage: (m: { helmWatch?: number; id: string; lines: string[]; more: number }) => {
      if (m.helmWatch === 1) sent.push({ id: m.id, lines: m.lines, more: m.more });
      return Promise.resolve();
    },
  },
});
const { watchStart, watchStop } = await import("../../../packages/extension/src/content/watch.ts");
const settle = () => new Promise((r) => setTimeout(r, 480));

beforeEach(() => {
  watchStop({});
  sent.length = 0;
  document.body.innerHTML = `<ul id="chats"><li>Ada: hello</li></ul><div id="other">noise</div>`;
});

describe("page watcher", () => {
  it("takes what is on the page as the baseline and reports only new lines, once each", async () => {
    expect(watchStart({ id: "w1", selector: "#chats" })).toMatchObject({ found: true, lines: 1 });
    document.querySelector("#chats")?.insertAdjacentHTML("beforeend", "<li>Bob: are you there?</li>");
    document.querySelector("#other")?.append("more noise");
    await settle();
    expect(sent).toEqual([{ id: "w1", lines: ["Bob: are you there?"], more: 0 }]);
    // re-rendering the same text is not news
    const list = document.querySelector("#chats") as HTMLElement;
    const same = list.innerHTML;
    list.innerHTML = "";
    list.innerHTML = same;
    await settle();
    expect(sent).toHaveLength(1);
  });

  it("reports what a page that loaded again has more than before", async () => {
    const { seen } = watchStart({ id: "w5", selector: "#chats" });
    watchStop({});
    document.querySelector("#chats")?.insertAdjacentHTML("beforeend", "<li>Bob: came with the reload</li>");
    watchStart({ id: "w5", selector: "#chats", base: seen });
    await settle();
    expect(sent.map((s) => s.lines)).toEqual([["Bob: came with the reload"]]);
  });

  it("reports a repeated line as news, and reads a page that never goes quiet", async () => {
    watchStart({ id: "w4", selector: "#chats" });
    const list = document.querySelector("#chats") as HTMLElement;
    list.insertAdjacentHTML("beforeend", "<li>ok</li>");
    await settle();
    list.insertAdjacentHTML("beforeend", "<li>ok</li>");
    await settle();
    expect(sent.map((s) => s.lines)).toEqual([["ok"], ["ok"]]);
    sent.length = 0;
    // something changes every 100 ms for 3 s: the watcher still reports within about 2 s
    list.insertAdjacentHTML("beforeend", "<li>urgent</li>");
    const ticker = setInterval(() => document.querySelector("#other")?.setAttribute("data-t", String(Date.now())), 100);
    const noisy = setInterval(() => document.querySelector("#other")?.append("."), 100);
    await new Promise((r) => setTimeout(r, 2600));
    clearInterval(ticker);
    clearInterval(noisy);
    expect(sent.flatMap((s) => s.lines)).toContain("urgent");
  });

  it("keeps only lines with the wanted text, and caps what one report carries", async () => {
    watchStart({ id: "w2", contains: "ORDER" });
    document.body.insertAdjacentHTML("beforeend", `<p>hello</p>${Array.from({ length: 30 }, (_, i) => `<p>New order ${i}</p>`).join("")}`);
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.lines).toHaveLength(20);
    expect(sent[0]?.more).toBe(10);
    expect(sent[0]?.lines.every((l) => l.startsWith("New order"))).toBe(true);
  });

  it("picks up a region that appears later, and stops when told", async () => {
    expect(watchStart({ id: "w3", selector: "#later" }).found).toBe(false);
    document.body.insertAdjacentHTML("beforeend", `<div id="later">It is here now</div>`);
    await settle();
    expect(sent[0]?.lines).toEqual(["It is here now"]);
    expect(watchStop({ id: "w3" })).toBe(1);
    document.querySelector("#later")?.append(" and more");
    await settle();
    expect(sent).toHaveLength(1);
  });
});
