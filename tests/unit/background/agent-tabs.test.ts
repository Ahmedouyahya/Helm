import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../../../packages/extension/src/common/types.ts";
import { loadBackground, tick } from "../../support/background.ts";

const bg = await loadBackground();
const { fake, store, executor, control } = bg;
const tabs = await import("../../../packages/extension/src/background/services/agent-tabs.ts");
const { decide } = await import("../../../packages/extension/src/background/services/approvals.ts");
const { forgetTabState } = await import("../../../packages/extension/src/background/services/tabs.ts");
const { panelRequest } = await import("../../../packages/extension/src/background/panel-rpc.ts");

const A = { id: "s1", label: "Agent A" };
const B = { id: "s2", label: "Agent B" };
const exec = (tool: string, args: Record<string, unknown> = {}, session = A) =>
  executor.execute(tool, args, { id: crypto.randomUUID(), session });
const by = (session = A) => ({ agent: session.label, session });
const open = async (url: string, session = A) => (await tabs.openTab({ url, active: false, ...by(session) }))?.id as number;
const MIN = 60_000;
/** Answer the next approval card. */
const answer = async (d: "once" | "deny") => {
  for (let i = 0; i < 50 && !store.approvals.size; i++) await tick(2);
  const [a] = store.approvals.values();
  if (!a) throw new Error("nothing was asked");
  decide(a.id, d);
  return a;
};
const group = (id: number) => fake.groups.get(fake.tabs.get(id)?.groupId ?? -1)?.title;

beforeEach(() => {
  bg.reset();
  fake.groups.clear();
  fake.chrome.windows.focused = 1;
  store.closedTabs = [];
  store.settings = { ...DEFAULT_SETTINGS };
});

describe("which tab a call means", () => {
  it("is the session's own latest tab, never one another agent is working in", async () => {
    const a = await open("https://a.test/");
    await open("https://b.test/", B);
    expect(tabs.currentTab(by(A))).toBe(a);
    expect(tabs.currentTab({ agent: "Agent C", session: { id: "s3", label: "Agent C" } })).toBeUndefined();
  });

  it("goes on in the same agent's tab after a restart, once the old session is quiet", async () => {
    const a = await open("https://a.test/");
    const again = { agent: "Agent A", session: { id: "s9", label: "Agent A" } };
    expect(tabs.currentTab(again)).toBeUndefined();
    const m = store.meta(a);
    if (m.lease) m.lease.at -= 5 * MIN;
    expect(tabs.currentTab(again)).toBe(a);
  });

  it("takes a tab the user allowed in the panel, whichever agent asks", async () => {
    const t = fake.addTab();
    await panelRequest({ cmd: "grantTab", tabId: t.id, grant: true });
    expect(tabs.currentTab(by(B))).toBe(t.id);
  });
});

describe("where a new tab goes", () => {
  it("stays in the window the agent's tabs are in", async () => {
    const first = await open("https://a.test/");
    Object.assign(fake.tabs.get(first) as object, { windowId: 7 });
    expect(fake.tabs.get(await open("https://a.test/2"))?.windowId).toBe(7);
  });

  it("opens one window for agents, even for tabs opened at the same moment", async () => {
    store.settings.agentWindow = "own";
    fake.addTab();
    const ids = await Promise.all([open("https://a.test/1"), open("https://a.test/2"), open("https://b.test/", B)]);
    const windows = new Set(ids.map((id) => fake.tabs.get(id)?.windowId));
    expect(windows.size).toBe(1);
    expect(windows.has(1)).toBe(false);
  });
});

describe("groups", () => {
  it("gives each agent one group, even for tabs opened at the same moment", async () => {
    const [x, y, z] = await Promise.all([open("https://a.test/1"), open("https://a.test/2"), open("https://b.test/", B)]);
    await tick(10);
    expect([x, y, z].map((id) => group(id as number))).toEqual(["Agent A", "Agent A", "Agent B"]);
    expect(fake.groups.size).toBe(2);
  });

  it("follows a group the agent renamed", async () => {
    const x = await open("https://a.test/1");
    await tick(5);
    const g = fake.groups.get(fake.tabs.get(x)?.groupId ?? -1);
    if (g) g.title = "Flights";
    const y = await open("https://a.test/2");
    await tick(5);
    expect(group(y)).toBe("Flights");
  });

  it("leaves a group of the user's alone, whatever it is called", async () => {
    const mine = fake.addTab();
    fake.groups.set(50, { id: 50, title: "Agent A", windowId: 1 });
    mine.groupId = 50;
    const x = await open("https://a.test/1");
    await tick(5);
    expect(fake.tabs.get(x)?.groupId).not.toBe(50);
  });

  it("makes none, or a single one, when the user says so", async () => {
    store.settings.tabGroups = "off";
    const x = await open("https://a.test/");
    await tick(5);
    expect(fake.tabs.get(x)?.groupId).toBe(-1);
    store.settings.tabGroups = "one";
    const [y, z] = [await open("https://a.test/2"), await open("https://b.test/", B)];
    await tick(5);
    expect([group(y), group(z)]).toEqual(["Helm", "Helm"]);
  });
});

describe("browser_tab_close", () => {
  it("closes the agent's tabs, gives the user's back and leaves the result open", async () => {
    const mine = fake.addTab({ url: "https://user.test/" });
    store.meta(mine.id).grantOnce = true;
    store.meta(mine.id).lease = { session: A.id, agent: A.label, at: Date.now() };
    const [x, y, result] = [await open("https://a.test/1"), await open("https://a.test/2"), await open("https://a.test/result")];
    const other = await open("https://b.test/", B);
    const r = await exec("browser_tab_close", { all: true, keep: [result] });
    expect(r.text).toMatch(/Closed 2 tabs[\s\S]*Gave 1 tab back[\s\S]*Left open/);
    expect([x, y, result, other, mine.id].map((id) => fake.tabs.has(id))).toEqual([false, false, true, true, true]);
    expect(store.isGranted(result, "https://a.test/result")).toBe(false);
    expect(store.isGranted(mine.id, mine.url)).toBe(false);
  });

  it("closes the rest when a tab to keep was already given back, or is gone", async () => {
    const [x, result] = [await open("https://a.test/1"), await open("https://a.test/result")];
    await exec("browser_tab_close", { keep: [result] });
    const r = await exec("browser_tab_close", { all: true, keep: [result, 9999] });
    expect(fake.tabs.has(x)).toBe(false);
    expect(fake.tabs.has(result)).toBe(true);
    expect(r.text).toMatch(/Closed tab/);
  });

  it("shows nothing secret in the address of a tab that is not the agent's", async () => {
    fake.addTab({ url: "https://pay.test/c/pay/cs_live_a1B2c3D4e5F6g7H8i9J0?session=abc123secret#tok" });
    await open("https://a.test/?q=shoes");
    const r = await exec("browser_tabs", {});
    expect(r.text).not.toMatch(/abc123secret|cs_live_a1B2|#tok/);
    expect(r.text).toContain("q=shoes");
  });

  it("keeps only the plain parts of the path of a tab that is not the agent's", async () => {
    fake.addTab({ url: "https://id.test/reset/eyJhbGci.eyJzdWIi.c2lnbmF0/a%3Db/QmFzZTY0K2tleQ==/user/42/index.html" });
    const r = await exec("browser_tabs", {});
    expect(r.text).not.toMatch(/eyJ|c2ln|%3D|QmFz/);
    expect(r.text).toContain("id.test/reset/.../.../.../user/42/index.html");
  });

  it("asks before it closes a tab the user opened", async () => {
    const mine = fake.addTab({ title: "My notes" });
    store.meta(mine.id).grantOnce = true;
    fake.addTab();
    const no = exec("browser_tab_close", { tabId: mine.id });
    void no.catch(() => {});
    expect(await answer("deny")).toMatchObject({ kind: "close", tabId: mine.id });
    await expect(no).rejects.toMatchObject({ code: "DENIED", hint: expect.stringContaining("keep") });
    expect(fake.tabs.has(mine.id)).toBe(true);
    const yes = exec("browser_tab_close", { tabId: mine.id });
    await answer("once");
    await yes;
    expect(fake.tabs.has(mine.id)).toBe(false);
  });

  it("does not ask when the user settled it", async () => {
    const mine = fake.addTab();
    fake.addTab();
    store.meta(mine.id).grantOnce = true;
    store.settings.closeMyTabs = "never";
    await expect(exec("browser_tab_close", { tabId: mine.id })).rejects.toMatchObject({ code: "DENIED" });
    store.settings.closeMyTabs = "allow";
    await exec("browser_tab_close", { tabId: mine.id });
    expect(fake.tabs.has(mine.id)).toBe(false);
  });

  it("never closes the last tab of the browser, which would quit it", async () => {
    const x = await open("https://a.test/");
    await exec("browser_tab_close", { tabId: x });
    expect(fake.tabs.has(x)).toBe(false);
    expect(fake.tabs.size).toBe(1);
  });

  it("tells a later call where the tab went, and lets the user have it back", async () => {
    fake.addTab();
    const x = await open("https://a.test/form");
    await exec("browser_tab_close", { tabId: x });
    await expect(exec("browser_tab_focus", { tabId: x })).rejects.toMatchObject({ message: expect.stringContaining("a.test/form") });
    const [c] = store.closedTabs;
    await panelRequest({ cmd: "reopenTab", id: c?.id ?? "" });
    expect([...fake.tabs.values()].some((t) => t.url === "https://a.test/form")).toBe(true);
    expect(store.closedTabs).toHaveLength(0);
  });
});

describe("tidying up", () => {
  const old = (id: number, minutes = 31) => {
    const m = store.meta(id);
    m.lastUsed -= minutes * MIN;
    if (m.since) m.since -= minutes * MIN;
  };

  it("closes what the agent left and gives back what it was lent", async () => {
    fake.addTab({ active: true });
    const [stale, fresh] = [await open("https://a.test/1"), await open("https://a.test/2")];
    const mine = fake.addTab();
    Object.assign(store.meta(mine.id), { grantOnce: true, lastUsed: Date.now() });
    old(stale);
    old(mine.id);
    const r = await tabs.tidyTabs();
    expect(r.closed.map((c) => c.tabId)).toEqual([stale]);
    expect(r.returned).toEqual([mine.id]);
    expect([stale, fresh, mine.id].map((id) => fake.tabs.has(id))).toEqual([false, true, true]);
    expect(store.activity.at(-1)).toMatchObject({
      agent: "Helm",
      summary: "Closed 1 tab the agent no longer used, gave 1 tab back to you",
    });
  });

  it("does not take a tab a click just opened for an old one", async () => {
    fake.addTab({ active: true });
    const t = fake.addTab();
    tabs.own(t.id, by(), false);
    expect((await tabs.tidyTabs()).closed).toEqual([]);
  });

  it("leaves alone what is in use", async () => {
    const ids: number[] = [];
    for (let i = 0; i < 7; i++) ids.push(await open(`https://a.test/${i}`));
    for (const id of ids) old(id);
    const [front, pinned, playing, kept, watched, running, loading] = ids as [number, number, number, number, number, number, number];
    fake.addTab();
    Object.assign(fake.tabs.get(front) as object, { active: true });
    Object.assign(fake.tabs.get(pinned) as object, { pinned: true });
    Object.assign(fake.tabs.get(playing) as object, { audible: true });
    await panelRequest({ cmd: "keepTab", tabId: kept, keep: true });
    store.watches = [{ id: "w", tabId: watched, name: "w", what: "w", agent: "A", since: 0, seen: 0, pending: 0 }];
    store.setRunning("r", { tool: "browser_read", summary: "Reading", started: Date.now(), tabId: running });
    store.downloads = [{ id: 1, name: "x", from: "a.test", state: "running", bytes: 0, at: 0, agent: "A", tabId: loading }];
    expect((await tabs.tidyTabs()).closed).toEqual([]);
    store.watches = [];
    store.downloads = [];
  });

  it("counts from when the user last looked at the tab", async () => {
    const x = await open("https://a.test/");
    fake.addTab();
    old(x);
    const t = fake.tabs.get(x) as { active: boolean };
    t.active = true;
    await tabs.tidyTabs();
    t.active = false;
    expect((await tabs.tidyTabs()).closed).toEqual([]);
    expect((await tabs.tidyTabs(Date.now() + 31 * MIN)).closed).toHaveLength(1);
  });

  it("closes a window of the agent's own although one of its tabs is always in front", async () => {
    store.settings.agentWindow = "own";
    fake.addTab({ active: true });
    const x = await open("https://a.test/");
    old(x);
    expect((await tabs.tidyTabs()).closed).toHaveLength(1);
  });

  it("does nothing while the user has stopped Helm, or turned it off", async () => {
    fake.addTab({ active: true });
    old(await open("https://a.test/"));
    control.setPaused(true);
    expect((await tabs.tidyTabs()).closed).toEqual([]);
    control.setPaused(false);
    store.settings.tabIdleMin = 0;
    expect((await tabs.tidyTabs(Date.now() + 1e9)).closed).toEqual([]);
  });
});

describe("taking over a tab of the user's", () => {
  it("follows the setting, and always asks on a sensitive site", async () => {
    const t = fake.addTab({ url: "https://docs.test/" });
    fake.respond(async () => ({ ok: true, data: null }));
    store.settings.claimTabs = "never";
    await expect(exec("browser_tab_claim", { tabId: t.id })).rejects.toMatchObject({ code: "DENIED" });
    store.settings.claimTabs = "allow";
    store.settings.sensitiveSites = ["bank.test"];
    const bank = fake.addTab({ url: "https://bank.test/" });
    const p = exec("browser_tab_claim", { tabId: bank.id });
    void p.catch(() => {});
    expect(await answer("deny")).toMatchObject({ kind: "claim", tabId: bank.id });
    await expect(p).rejects.toMatchObject({ code: "NEED_GRANT" });
    void exec("browser_tab_claim", { tabId: t.id }).catch(() => {});
    for (let i = 0; i < 50 && !store.peek(t.id)?.grantOnce; i++) await tick(2);
    expect(store.peek(t.id)).toMatchObject({ grantOnce: true, lease: { session: A.id } });
    expect(store.approvals.size).toBe(0);
  });
});

describe("the tab limit", () => {
  it("makes the agent close one first, and names them", async () => {
    store.settings.tabLimit = 2;
    const x = await open("https://a.test/1");
    await open("https://a.test/2");
    await expect(exec("browser_tab_open", { url: "https://a.test/3" })).rejects.toMatchObject({
      code: "DENIED",
      hint: expect.stringContaining(`[${x}]`),
    });
    expect(fake.tabs.size).toBe(2);
  });
});

describe("settings", () => {
  it("refuses values that mean nothing and folders outside the download folder", async () => {
    const set = (patch: object) => panelRequest({ cmd: "settings", patch });
    await expect(set({ uploads: "maybe" })).rejects.toMatchObject({ code: "INVALID_ARGS" });
    await expect(set({ tabIdleMin: -1 })).rejects.toMatchObject({ code: "INVALID_ARGS" });
    for (const f of ["../secret", "a/../../b", "/etc", "C:\\Users"])
      await expect(set({ downloadFolder: f })).rejects.toMatchObject({ code: "INVALID_ARGS" });
    await set({ downloadFolder: " Work//Helm/ " });
    expect(store.settings.downloadFolder).toBe("Work/Helm");
  });
});

describe("two agents at once", () => {
  const rejects = (p: Promise<unknown>, code: string) => expect(p).rejects.toMatchObject({ code });

  it("never take, close or give away each other's tabs, not even quiet ones", async () => {
    const a = await open("https://a.test/");
    await rejects(exec("browser_tab_claim", { tabId: a }, B), "TAB_BUSY");
    await rejects(exec("browser_tab_close", { keep: [a] }, B), "NEED_GRANT");
    const m = store.meta(a);
    if (m.lease) m.lease.at -= 5 * MIN;
    await rejects(exec("browser_tab_close", { tabId: a }, B), "NEED_GRANT");
    await rejects(exec("browser_tab_close", { keep: [a] }, B), "NEED_GRANT");
    expect(store.peek(a)).toMatchObject({ owned: true, lease: { session: "s1" } });
  });

  it("let a restarted agent close what it left behind", async () => {
    const a = await open("https://a.test/");
    const m = store.meta(a);
    if (m.lease) m.lease.at -= 5 * MIN;
    await exec("browser_tab_close", { tabId: a }, { id: "s9", label: "Agent A" });
    expect(fake.tabs.has(a)).toBe(false);
  });
});

describe("the user's wishes", () => {
  it("a tab pinned in the panel survives the agent's clean-up and is asked about", async () => {
    fake.addTab();
    const a = await open("https://a.test/");
    const b = await open("https://a.test/2");
    await panelRequest({ cmd: "keepTab", tabId: a, keep: true });
    const [, card] = await Promise.all([
      expect(exec("browser_tab_close", { tabId: a })).rejects.toMatchObject({ code: "DENIED" }),
      answer("deny"),
    ]);
    expect(card).toMatchObject({ kind: "close", reason: expect.stringContaining("chose to keep it open") });
    await exec("browser_tab_close", { all: true });
    expect([fake.tabs.has(a), fake.tabs.has(b)]).toEqual([true, false]);
    expect(store.peek(a)?.owned).toBe(false);
  });

  it("the tab limit holds for calls sent together, windows and copies", async () => {
    store.settings.tabLimit = 2;
    const made = await Promise.allSettled([1, 2, 3, 4].map(() => exec("browser_window_open", {})));
    expect(made.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    const [id] = tabs.tabsOf("s1");
    await expect(exec("browser_tab_update", { tabId: id, duplicate: true })).rejects.toMatchObject({ code: "DENIED" });
  });

  it("a tab taken back leaves the agent's group, and the debugger lets go of it", async () => {
    const a = await open("https://a.test/");
    const b = await open("https://a.test/2");
    await tick(5);
    expect(group(a)).toBe("Agent A");
    await panelRequest({ cmd: "setDeep", tabId: a, enable: true });
    await panelRequest({ cmd: "grantTab", tabId: a, grant: false });
    expect(group(a)).toBeUndefined();
    expect(fake.attached.has(a)).toBe(false);
    expect(group(b)).toBe("Agent A");
  });

  it("claiming a tab it has already does not get round the question for a sensitive page", async () => {
    store.settings.sensitiveSites = ["bank.test"];
    const a = await open("https://bank.test/");
    const [, card] = await Promise.all([
      expect(exec("browser_tab_claim", { tabId: a })).rejects.toMatchObject({ code: "DENIED" }),
      answer("deny"),
    ]);
    expect(card.kind).toBe("sensitive");
  });
});

it("a new tab does not go into a pop-up window", async () => {
  const pop = await open("https://a.test/pop");
  Object.assign(fake.tabs.get(pop) as object, { windowId: 5 });
  fake.chrome.windows.popups.add(5);
  expect(fake.tabs.get(await open("https://a.test/next"))?.windowId).toBe(1);
  fake.chrome.windows.popups.clear();
});

it("a closed tab leaves nothing behind in Helm's list", async () => {
  fake.addTab();
  const a = await open("https://a.test/");
  fake.ev.tabsRemoved.addListener(forgetTabState);
  await exec("browser_tab_close", { tabId: a });
  expect(store.tabs.has(a)).toBe(false);
});

describe("an address the agent already has open", () => {
  const url = "https://a.test/list";
  it("is that tab, not a second one", async () => {
    const first = await open(url);
    const r = await exec("browser_tab_open", { url, snapshot: false });
    expect(r.text).toMatch(new RegExp(`^Tab ${first} already shows`));
    expect([...fake.tabs.values()].filter((t) => t.url === url)).toHaveLength(1);
    await exec("browser_tab_open", { url, new: true, snapshot: false }).catch(() => {});
    expect([...fake.tabs.values()].filter((t) => t.url === url)).toHaveLength(2);
  });

  it("is left alone when it is another agent's, the user's or kept for them", async () => {
    const theirs = await open(url, B);
    const mine = fake.addTab({ url });
    const kept = await open(url);
    store.meta(kept).keep = true;
    const r = await exec("browser_tab_open", { url, snapshot: false }).catch((e) => e);
    expect(String(r.text ?? r.message)).not.toMatch(/^Tab \d+ already/);
    expect([theirs, mine.id, kept].every((id) => fake.tabs.has(id))).toBe(true);
  });
});
