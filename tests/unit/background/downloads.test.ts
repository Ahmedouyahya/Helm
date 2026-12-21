import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../../../packages/extension/src/common/types.ts";
import { loadBackground, tick } from "../../support/background.ts";

const bg = await loadBackground();
const { fake, store, executor } = bg;
const dl = await import("../../../packages/extension/src/background/services/downloads.ts");
const { decide } = await import("../../../packages/extension/src/background/services/approvals.ts");
dl.initDownloads();

const A = { id: "s1", label: "Agent A" };
const exec = (args: Record<string, unknown>, session = A) =>
  executor.execute("browser_download", args, { id: crypto.randomUUID(), session });
const by = { agent: "Agent A", session: A };
const answer = async (d: "once" | "deny") => {
  for (let i = 0; i < 50 && !store.approvals.size; i++) await tick(2);
  const [a] = store.approvals.values();
  if (!a) throw new Error("nothing was asked");
  decide(a.id, d);
  return a;
};
/** An agent action on a page of shop.test, over by the time this returns. */
const acted = async (tabId = 1) => (await dl.expectDownloads(tabId, by, "https://shop.test/orders"))();

beforeEach(() => {
  bg.reset();
  store.settings = { ...DEFAULT_SETTINGS };
  store.downloads = [];
  Object.assign(fake.chrome.downloads, { items: [], asked: [], removed: [] });
});

describe("whose download it is", () => {
  it("ties a file to the action on the page it came from, and leaves the user's own alone", async () => {
    await acted(3);
    fake.addDownload({ referrer: "https://shop.test/orders", url: "https://cdn.test/a.pdf" });
    fake.addDownload({ referrer: "https://news.test/", url: "https://news.test/b.pdf" });
    fake.addDownload({ url: "blob:https://shop.test/123", filename: "/d/c.csv" });
    fake.addDownload({ url: "https://shop.test/x", byExtensionId: "someoneelse" });
    await tick(5);
    expect(store.downloads.map((d) => d.name)).toEqual(["c.csv", "report.pdf"]);
    expect(store.downloads[0]).toMatchObject({ state: "done", agent: "Agent A", session: "s1", tabId: 3, from: "shop.test" });
  });
});

it("an address that does not load leaves nothing behind that would claim the user's files", async () => {
  bg.ownedTab({ id: 19, url: "https://gone.test/orders" });
  const { update } = fake.chrome.tabs;
  fake.chrome.tabs.update = async () => {
    throw new Error("the browser refused");
  };
  const go = executor.execute("browser_navigate", { url: "https://gone.test/x", tabId: 19 }, { id: "nav", session: A });
  await expect(go).rejects.toThrow();
  fake.chrome.tabs.update = update;
  const now = Date.now;
  Date.now = () => now() + 60_000;
  try {
    fake.addDownload({ referrer: "https://gone.test/orders", url: "https://gone.test/mine.pdf" });
    await tick(5);
  } finally {
    Date.now = now;
  }
  expect(store.downloads).toEqual([]);
});

describe("wait", () => {
  it("returns a file that finished before the call", async () => {
    await acted();
    fake.addDownload({ referrer: "https://shop.test/" });
    await tick(5);
    expect((await exec({ action: "wait", timeoutMs: 300 })).text).toMatch(
      /complete: \[1\] \/home\/u\/Downloads\/report\.pdf · complete · 2\.0 KB/,
    );
    // the next wait is for another file
    await expect(exec({ action: "wait", timeoutMs: 300 })).rejects.toMatchObject({
      code: "TIMEOUT",
      hint: expect.stringContaining("save"),
    });
  });

  it("finds a file from a page that hides where it comes from", async () => {
    await acted();
    fake.addDownload({ url: "https://elsewhere.test/f.zip", filename: "/d/f.zip" });
    expect((await exec({ action: "wait", timeoutMs: 300 })).text).toContain("/d/f.zip");
  });

  it("says how far a slow one is and that it goes on", async () => {
    await acted();
    fake.addDownload({ referrer: "https://shop.test/", state: "in_progress", bytesReceived: 512, totalBytes: 2048 });
    await expect(exec({ action: "wait", timeoutMs: 250 })).rejects.toMatchObject({
      code: "TIMEOUT",
      message: expect.stringContaining("512 B of 2.0 KB"),
      hint: expect.stringContaining("id:1"),
    });
  });

  it("does not wait for a file the browser holds back", async () => {
    await acted();
    fake.addDownload({ referrer: "https://shop.test/", state: "in_progress", danger: "file" });
    await expect(exec({ action: "wait", timeoutMs: 5000 })).rejects.toMatchObject({
      code: "DENIED",
      message: expect.stringContaining("harmful"),
    });
  });

  it("gives the reason of a failure in words", async () => {
    await acted();
    fake.addDownload({ referrer: "https://shop.test/", state: "interrupted", error: "SERVER_FORBIDDEN" });
    await expect(exec({ action: "wait", timeoutMs: 300 })).rejects.toMatchObject({
      message: expect.stringContaining("the server refused it"),
    });
  });
});

describe("the user's rule", () => {
  it("never: a page's file is cancelled and removed, an address is refused", async () => {
    store.settings.downloads = "never";
    await acted();
    fake.addDownload({ referrer: "https://shop.test/" });
    await tick(5);
    expect(store.downloads[0]?.state).toBe("cancelled");
    expect(fake.chrome.downloads.removed).toEqual([1]);
    await expect(exec({ action: "save", url: "https://shop.test/a.pdf" })).rejects.toMatchObject({ code: "DENIED" });
    expect(fake.chrome.downloads.asked).toEqual([]);
  });

  it("ask: the file waits for the answer, and is gone after a no", async () => {
    store.settings.downloads = "ask";
    const t = bg.ownedTab();
    await acted(t.id);
    fake.addDownload({ referrer: "https://shop.test/" });
    expect(await answer("once")).toMatchObject({ kind: "download", tabId: t.id, reason: expect.stringContaining("report.pdf") });
    await tick(5);
    expect(store.downloads[0]?.state).toBe("done");
    fake.addDownload({ referrer: "https://shop.test/" });
    await answer("deny");
    await tick(5);
    expect(fake.chrome.downloads.removed).toEqual([2]);
    await expect(exec({ action: "wait", id: 2, timeoutMs: 300 })).rejects.toMatchObject({ code: "DENIED" });
  });

  it("asks about a sensitive site even when downloads are allowed", async () => {
    store.settings.sensitiveSites = ["bank.test"];
    const p = exec({ action: "save", url: "https://bank.test/statement.pdf" });
    void p.catch(() => {});
    await answer("deny");
    await expect(p).rejects.toMatchObject({ code: "DENIED" });
  });
});

describe("save", () => {
  it("takes a link as a snapshot shows it, and puts the file in the user's folder", async () => {
    store.settings.downloadFolder = "Helm";
    const t = bg.ownedTab({ url: "https://shop.test/orders" });
    store.meta(t.id).lease = { session: A.id, agent: A.label, at: Date.now() };
    await exec({ action: "save", url: "/files/a.pdf", filename: "order.pdf" });
    expect(fake.chrome.downloads.asked).toEqual([
      expect.objectContaining({ url: "https://shop.test/files/a.pdf", filename: "Helm/order.pdf" }),
    ]);
  });

  it("refuses a full path as the name, and addresses that are not files on the web", async () => {
    for (const filename of ["/etc/passwd", "~/x", "../x"])
      await expect(exec({ action: "save", url: "https://shop.test/a", filename })).rejects.toMatchObject({ code: "INVALID_ARGS" });
    await expect(exec({ action: "save", url: "file:///etc/passwd" })).rejects.toMatchObject({ code: "DENIED" });
  });

  it("puts files a page saves into the folder too, and no others", async () => {
    store.settings.downloadFolder = "Helm";
    dl.syncFolder();
    const ask = (d: Parameters<typeof fake.addDownload>[0]) => {
      const item = fake.addDownload(d);
      let got: string | undefined;
      fake.chrome.downloads.onDeterminingFilename.dispatch(item, (s) => {
        got = s?.filename;
      });
      return got;
    };
    await acted();
    expect(ask({ referrer: "https://shop.test/", filename: "a.pdf" })).toBe("Helm/a.pdf");
    // the browser asks with the server's name even when the save gave one
    void exec({ action: "save", url: "https://shop.test/x", filename: "mine/order.pdf" }).catch(() => {});
    await tick(5);
    expect(ask({ url: "https://shop.test/x", filename: "x.pdf", byExtensionId: "testextensionid" })).toBe("Helm/mine/order.pdf");
    expect(ask({ referrer: "https://news.test/", url: "https://news.test/b", filename: "b.pdf" })).toBeUndefined();
    store.settings.downloadFolder = "";
    dl.syncFolder();
    expect(fake.chrome.downloads.onDeterminingFilename.listeners.size).toBe(0);
  });
});

describe("a page's second download (Chromium allows one without a real click)", () => {
  const rules: string[] = [];
  let user = "ask";
  beforeEach(() => {
    rules.length = 0;
    (fake.chrome as Record<string, unknown>).contentSettings = {
      automaticDownloads: {
        get: async () => ({ setting: user }),
        set: async (r: { primaryPattern: string }) => void rules.push(r.primaryPattern),
        clear: async () => void (rules.length = 0),
      },
    };
  });

  it("is allowed on the site the agent acts on, for as long as it acts", async () => {
    const over = await dl.expectDownloads(1, by, "https://one.test/a");
    expect(rules).toContain("https://one.test/*");
    await dl.endRepeats();
    expect(rules).toContain("https://one.test/*");
    over();
    const now = Date.now;
    Date.now = () => now() + 60_000;
    await dl.endRepeats();
    Date.now = now;
    expect(rules).toEqual([]);
  });

  it("stays blocked where the user blocked it, and when the agent may not download", async () => {
    user = "block";
    (await dl.expectDownloads(1, by, "https://two.test/"))();
    user = "ask";
    store.settings.downloads = "never";
    (await dl.expectDownloads(1, by, "https://three.test/"))();
    expect(rules).toEqual([]);
  });
});

it("cancels only the agent's own downloads", async () => {
  await acted();
  fake.addDownload({ referrer: "https://shop.test/", state: "in_progress" });
  await tick(5);
  await expect(exec({ action: "cancel", id: 1 }, { id: "s2", label: "B" })).rejects.toMatchObject({ code: "DENIED" });
  expect((await exec({ action: "cancel", id: 1 })).text).toContain("cancelled");
});

describe("files that take a detour or their time", () => {
  const later = (ms: number) => {
    const now = Date.now;
    Date.now = () => now() + ms;
    return () => {
      Date.now = now;
    };
  };
  const request = { requestId: "r1", tabId: 4 };

  it("from the page the tab went on to, or a frame in it, are still the agent's", async () => {
    await acted(4);
    fake.chrome.webNavigation.onCommitted.dispatch({ tabId: 4, frameId: 0, url: "https://files.test/soon" });
    fake.addDownload({ referrer: "https://files.test/soon" });
    fake.chrome.webNavigation.onCommitted.dispatch({ tabId: 9, frameId: 0, url: "https://news.test/" });
    fake.addDownload({ referrer: "https://news.test/" });
    await tick(5);
    expect(store.downloads.map((d) => d.id)).toEqual([1]);
  });

  it("a slow server does not get a file past the user's rule", async () => {
    store.settings.downloads = "never";
    await acted(4);
    fake.chrome.webRequest.onBeforeRequest.dispatch(request);
    const back = later(60_000);
    try {
      fake.chrome.webRequest.onCompleted.dispatch(request);
      fake.addDownload({ referrer: "https://shop.test/", state: "in_progress" });
      await tick(5);
      expect(store.downloads[0]).toMatchObject({ state: "cancelled" });
    } finally {
      back();
    }
  });

  it("an open wait keeps the action open, and its end closes it", async () => {
    await acted(4);
    let back = later(60_000);
    const waiting = exec({ action: "wait", timeoutMs: 2000 });
    await tick(20);
    fake.addDownload({ url: "blob:https://shop.test/1", filename: "/d/made.pdf" });
    expect((await waiting).text).toContain("/d/made.pdf");
    back();
    back = later(120_000);
    fake.addDownload({ url: "https://shop.test/mine.pdf", filename: "/d/mine.pdf" });
    await tick(5);
    back();
    expect(store.downloads).toHaveLength(1);
  });
});

it("a wait for the user's own file does not make it the agent's to cancel", async () => {
  const d = fake.addDownload({ url: "https://news.test/film.mkv", state: "in_progress" });
  await expect(exec({ action: "wait", id: d.id, timeoutMs: 100 })).rejects.toMatchObject({ code: "TIMEOUT" });
  await expect(exec({ action: "cancel", id: d.id })).rejects.toMatchObject({ code: "DENIED" });
  expect(store.downloads).toEqual([]);
});

it("does not guess whose a file is when the user has a rule for them", async () => {
  store.settings.downloads = "never";
  await acted();
  fake.addDownload({ url: "https://elsewhere.test/f.zip" });
  await expect(exec({ action: "wait", timeoutMs: 250 })).rejects.toMatchObject({ code: "TIMEOUT" });
});

it("two saves of one address keep the two names, and an odd address keeps its name", async () => {
  store.settings.downloadFolder = "Helm";
  const names: string[] = [];
  const ask = (url: string) =>
    fake.chrome.downloads.onDeterminingFilename.dispatch(
      { ...fake.chrome.downloads.items[0], url, filename: "server.txt", byExtensionId: "testextensionid" } as never,
      (s) => names.push(s?.filename ?? ""),
    );
  dl.syncFolder();
  const url = "https://shop.test/f?a b";
  for (const filename of ["one.txt", "two.txt"]) void dl.save(url, filename, by, new AbortController().signal).catch(() => {});
  for (let i = 0; i < 2; i++) ask("https://shop.test/f?a%20b");
  expect(names).toEqual(["Helm/one.txt", "Helm/two.txt"]);
  store.settings.downloadFolder = "";
  dl.syncFolder();
});

describe("questions about a page's file", () => {
  const asking = async () => {
    store.settings.downloads = "ask";
    await acted();
    fake.addDownload({ referrer: "https://shop.test/", state: "in_progress" });
    for (let i = 0; i < 50 && !store.approvals.size; i++) await tick(2);
    expect(store.approvals.size).toBe(1);
  };

  it("end when the user presses Stop, and the file with them", async () => {
    await asking();
    bg.control.setPaused(true);
    await tick(5);
    expect(store.approvals.size).toBe(0);
    expect(store.downloads[0]?.state).toBe("cancelled");
  });

  it("are asked again after the worker was restarted", async () => {
    await asking();
    store.approvals.clear();
    await dl.resumeDownloads();
    await answer("once");
    await tick(5);
    expect(store.downloads[0]?.state).toBe("running");
  });

  it("go on by themselves when the user allowed downloads in the meantime", async () => {
    await asking();
    store.approvals.clear();
    store.settings.downloads = "allow";
    await dl.resumeDownloads();
    await tick(5);
    expect(store.approvals.size).toBe(0);
    expect(store.downloads[0]?.state).toBe("running");
  });
});

it("the folder is a name inside the download folder, never a full path", () => {
  expect(dl.cleanFolder(" Work//Helm/ ")).toBe("Work/Helm");
  expect(dl.cleanFolder("")).toBe("");
  for (const bad of ["/home/me/Downloads", "~/files", "C:\\files", "../up", "a:b"]) expect(() => dl.cleanFolder(bad)).toThrow();
});
