import { formatBytes, HelmError, quote, shortUrl, truncate } from "@helm/shared";
import type { DownloadView } from "../../common/types.ts";
import { sleep } from "../core/cancellation.ts";
import { DOWNLOAD_GRACE_MS, DOWNLOAD_RECENT_MS, DOWNLOADS_KEPT } from "../core/config.ts";
import { originOf, store } from "../core/store.ts";
import { type Holder, tabsOf } from "./agent-tabs.ts";
import { requestApproval } from "./approvals.ts";

/**
 * Files that come from agent work: saved by address, or by a page because of what the agent did there.
 *
 * The browser does not say which tab a download came from, so a page's download is matched to the agent
 * action it follows, by time and by the site it came from. Downloads that match nothing are the user's
 * and are left alone. The user's rule (allow, ask, never) covers both ways, and the panel lists the files.
 */

type Item = chrome.downloads.DownloadItem;

/** A download shows up this soon after the request it came from, or after a wait for it. */
const AFTER_REQUEST_MS = 2_000;

/** An agent action a download may follow. */
interface Actor extends Holder {
  tabId: number;
  since: number;
  /** open while the call runs, then for a short while after it */
  until: number;
  /** browser_download waits that are open for it */
  waits: { n: number };
  /** sites the file may come from: the page, its frames, and every address the tab goes to meanwhile */
  origins: Set<string>;
}

const actors = new Map<number, Actor>();

/**
 * Requests the action set off that may turn out to be files, by request id. A server can take its time to
 * make one, so an action is not over while one of these is open.
 */
const asked = new Map<string, { tabId: number; at: number }>();
/** When the last of them ended, by tab: a file it became is announced a moment later. */
const answered = new Map<number, number>();
const FILE_REQUESTS = { urls: ["<all_urls>"], types: ["main_frame", "sub_frame", "other"] } as chrome.webRequest.RequestFilter;

function live(a: Actor, now = Date.now()): boolean {
  return a.until >= now || a.waits.n > 0 || [...asked.values()].some((r) => r.tabId === a.tabId && now - r.at < DOWNLOAD_RECENT_MS);
}

function actingOn(tabId: number): Actor | undefined {
  const a = actors.get(tabId);
  return a && live(a) ? a : undefined;
}

/**
 * Chromium lets a page start one download without a real click; from the second on it asks the user in a
 * bubble on a tab they are not looking at, and nothing happens. While an agent acts on a site, Helm allows
 * more there. The setting is Helm's own layer: it is taken away again, and a site the user blocked stays blocked.
 */
const repeats = new Set<string>();
const repeatSetting = (): typeof chrome.contentSettings.automaticDownloads | undefined => chrome.contentSettings?.automaticDownloads;

async function allowRepeats(origins: Iterable<string>): Promise<void> {
  const setting = repeatSetting();
  if (!setting || store.settings.downloads === "never") return;
  for (const o of origins) {
    if (repeats.has(o) || !/^https?:/.test(o)) continue;
    repeats.add(o);
    try {
      if ((await setting.get({ primaryUrl: `${o}/` })).setting !== "block")
        await setting.set({ primaryPattern: `${o}/*`, setting: "allow" } as Parameters<typeof setting.set>[0]);
    } catch {
      /* an address this setting has no pattern for: the browser's own rule applies */
    }
  }
}

/** Take it back from sites no action is running on. Also at start, in case the worker died in between. */
export async function endRepeats(): Promise<void> {
  const acting = new Set([...actors.values()].filter((a) => live(a)).flatMap((a) => [...a.origins]));
  if (!repeats.size || ![...repeats].every((o) => acting.has(o))) {
    repeats.clear();
    await repeatSetting()
      ?.clear({})
      .catch(() => {});
    await allowRepeats(acting);
  }
  endRepeatsLater();
}

let repeatsTimer: ReturnType<typeof setTimeout> | undefined;
function endRepeatsLater(): void {
  if (repeatsTimer || !repeats.size) return;
  repeatsTimer = setTimeout(() => {
    repeatsTimer = undefined;
    void endRepeats();
  }, DOWNLOAD_GRACE_MS + 100);
}

/** An agent action starts on a page. Call the returned function when it is over. */
export async function expectDownloads(tabId: number, by: Holder, ...urls: (string | undefined)[]): Promise<() => void> {
  const before = actors.get(tabId);
  const origins = new Set(urls.map(originOf).filter((o): o is string => o !== null));
  // what the last action set in motion may still be on its way
  if (before && live(before)) for (const o of before.origins) origins.add(o);
  const a: Actor = {
    agent: by.agent,
    session: by.session,
    tabId,
    since: Date.now(),
    until: Number.POSITIVE_INFINITY,
    waits: before?.waits ?? { n: 0 },
    origins,
  };
  actors.set(tabId, a);
  // a frame from another site sends its files in its own name
  for (const f of (await chrome.webNavigation.getAllFrames({ tabId }).catch(() => null)) ?? []) {
    const o = originOf(f.url);
    if (o) origins.add(o);
  }
  await allowRepeats(origins);
  return () => {
    a.until = Date.now() + DOWNLOAD_GRACE_MS;
    endRepeatsLater();
  };
}

/** The action a new download follows, or undefined when it is not the agent's doing. */
function actorOf(item: Item): Actor | undefined {
  // made by an extension: Helm's own are listed where they are started, others are none of its business
  if (item.byExtensionId) return undefined;
  const now = Date.now();
  let best: Actor | undefined;
  for (const [id, a] of actors) {
    if (live(a, now)) {
      if ((!best || a.since > best.since) && comesFrom(item, a)) best = a;
    } else if (now - a.since > DOWNLOAD_RECENT_MS) actors.delete(id);
  }
  return best;
}

function comesFrom(item: Item, a: Actor): boolean {
  const from = originOf(item.referrer);
  if (from) return a.origins.has(from);
  // no referrer: a file the page made itself, a page that hides it, or an address opened directly
  if (item.url.startsWith("data:")) return true;
  return [item.url.replace(/^blob:/, ""), item.finalUrl].some((u) => {
    const o = originOf(u);
    return o !== null && a.origins.has(o);
  });
}

// ───────── the list ─────────

const find = (id: number): DownloadView | undefined => store.downloads.find((d) => d.id === id);
const nameOf = (path: string): string => path.split(/[\\/]/).pop() ?? path;

function nameFrom(url: string): string {
  if (!/^https?:/i.test(url)) return "a file";
  try {
    return decodeURIComponent(nameOf(new URL(url).pathname)) || "a file";
  } catch {
    return "a file";
  }
}

function viewOf(item: { id: number; url: string }, by: Holder = {}, tabId?: number): DownloadView {
  return {
    id: item.id,
    name: nameFrom(item.url),
    from: hostOf(item.url),
    state: "running",
    bytes: 0,
    at: Date.now(),
    agent: by.agent ?? "Agent",
    session: by.session?.id,
    tabId,
  };
}

function add(item: { id: number; url: string }, by: Holder, tabId?: number): DownloadView {
  const known = find(item.id);
  if (known) return known;
  const d = viewOf(item, by, tabId);
  store.downloads = [d, ...store.downloads].slice(0, DOWNLOADS_KEPT);
  store.changed();
  return d;
}

function hostOf(url: string): string {
  try {
    return new URL(url.replace(/^blob:/, "")).host || "this page";
  } catch {
    return "this page";
  }
}

/** Kinds of `danger` that ask nothing of the user. */
const HARMLESS = new Set([undefined, "safe", "accepted", "allowlistedByPolicy", "deepScannedSafe", "asyncScanning"]);

/** Bring an entry up to date with the browser. */
async function refresh(d: DownloadView): Promise<DownloadView> {
  const [item] = await chrome.downloads.search({ id: d.id }).catch(() => [] as Item[]);
  if (!item) {
    if (d.state === "running" || d.state === "held") d.state = "cancelled";
    return d;
  }
  if (item.filename) {
    d.path = item.filename;
    d.name = nameOf(item.filename);
  }
  d.bytes = Math.max(0, item.bytesReceived || 0, item.state === "complete" ? item.fileSize || 0 : 0);
  d.total = item.totalBytes > 0 ? item.totalBytes : undefined;
  if (d.state === "asking" || d.state === "cancelled") return d;
  if (item.state === "complete") d.state = "done";
  else if (item.state === "interrupted") {
    d.state = item.error === "USER_CANCELED" ? "cancelled" : "failed";
    d.error = reason(item.error);
  } else d.state = HARMLESS.has(item.danger) ? "running" : "held";
  return d;
}

/** SERVER_FORBIDDEN → "the server refused it (server forbidden)". */
function reason(code: string | undefined): string {
  if (!code) return "the browser gave no reason";
  const words = code.toLowerCase().replace(/_/g, " ");
  const plain: Record<string, string> = {
    SERVER_UNAUTHORIZED: "the server wants a sign-in",
    SERVER_FORBIDDEN: "the server refused it",
    SERVER_BAD_CONTENT: "the server has no such file",
    FILE_NO_SPACE: "the disk is full",
    FILE_ACCESS_DENIED: "the download folder cannot be written to",
    NETWORK_DISCONNECTED: "the connection was lost",
  };
  return plain[code] ? `${plain[code]} (${words})` : words;
}

/** One line for the agent. File names are chosen by websites, so they are quoted. */
function line(d: DownloadView): string {
  const size = d.total && d.state !== "done" ? `${formatBytes(d.bytes)} of ${formatBytes(d.total)}` : d.bytes ? formatBytes(d.bytes) : "";
  const state = {
    running: "still downloading",
    asking: "waiting for the user to allow it",
    held: "held by the browser as possibly harmful; the user has to keep or discard it there",
    done: "complete",
    failed: `failed: ${d.error}`,
    cancelled: d.error ?? "cancelled",
  }[d.state];
  const what = d.path && d.state === "done" ? d.path : quote(truncate(d.name, 100));
  return `[${d.id}] ${what} · ${state}${size ? ` · ${size}` : ""} · from ${d.from}`;
}

// ───────── downloads a page starts ─────────

let asks = new AbortController();
/** Stop and takeover answer these questions too: no call is waiting for them that could be ended. */
export function dropAsks(): void {
  asks.abort();
  asks = new AbortController();
}

/** What the user's rule says about a file a page just started because of the agent. */
async function applyRule(d: DownloadView, tabId: number): Promise<void> {
  const rule = store.settings.downloads;
  if (rule === "allow") {
    // the user changed the rule while the worker was away: the file is still held for an answer
    if (d.state === "asking") await goOn(d);
    return;
  }
  if (rule === "never") return stop(d, "the user does not allow agent downloads, so Helm cancelled it");
  d.state = "asking";
  store.changed();
  // a small file may be complete already; it is removed again if the answer is no
  await chrome.downloads.pause(d.id).catch(() => {});
  await refresh(d);
  const open = await chrome.tabs.get(tabId).catch(() => null);
  const answer = await requestApproval("download", open ? tabId : -1, {
    agent: d.agent,
    signal: asks.signal,
    url: d.from,
    reason: `Save ${d.name}${d.total ? ` (${formatBytes(d.total)})` : ""} from ${d.from}.`,
  }).catch(() => "deny" as const);
  if (answer === "deny") return stop(d, "the user did not allow it");
  await goOn(d);
}

async function goOn(d: DownloadView): Promise<void> {
  d.state = "running";
  await chrome.downloads.resume(d.id).catch(() => {});
  await refresh(d);
  store.changed();
}

/** End a download and leave no file behind. */
async function stop(d: DownloadView, why: string): Promise<void> {
  d.state = "cancelled";
  d.error = why;
  await chrome.downloads.cancel(d.id).catch(() => {});
  const [item] = await chrome.downloads.search({ id: d.id }).catch(() => [] as Item[]);
  if (item?.state === "complete") await chrome.downloads.removeFile(d.id).catch(() => {});
  store.changed();
}

/** Registered once, at the top level of the worker. */
export function initDownloads(): void {
  chrome.downloads.onCreated.addListener((item) => {
    const a = actorOf(item);
    if (!a) return;
    const d = add(item, a, a.tabId);
    void refresh(d).then(() => applyRule(d, a.tabId));
  });
  chrome.downloads.onChanged.addListener((change) => {
    // the event may be what woke the worker, before the list was read back
    void store.ready.then(async () => {
      const d = find(change.id);
      if (!d) return;
      await refresh(d);
      store.changed();
    });
  });
  chrome.webRequest.onBeforeRequest.addListener((r) => {
    if (actingOn(r.tabId)) asked.set(r.requestId, { tabId: r.tabId, at: Date.now() });
    return undefined;
  }, FILE_REQUESTS);
  const over = (r: { requestId: string; tabId: number }) => {
    if (!asked.delete(r.requestId)) return;
    answered.set(r.tabId, Date.now());
    // Chromium reports the end of the request just before the download it became
    const a = actors.get(r.tabId);
    if (a) a.until = Math.max(a.until, Date.now() + AFTER_REQUEST_MS);
  };
  chrome.webRequest.onCompleted.addListener(over, FILE_REQUESTS);
  chrome.webRequest.onErrorOccurred.addListener(over, FILE_REQUESTS);
  // "your download starts in a moment" pages: the file comes from where the tab, or a frame in it, went
  chrome.webNavigation.onCommitted.addListener((n) => {
    const o = originOf(n.url);
    const a = o ? actingOn(n.tabId) : undefined;
    if (!a || !o || a.origins.has(o)) return;
    a.origins.add(o);
    void allowRepeats([o]).then(endRepeatsLater);
  });
}

/** After a restart of the worker: files that finished meanwhile, and questions nobody can answer any more. */
export async function resumeDownloads(): Promise<void> {
  for (const d of store.downloads) {
    if (d.state === "asking") void refresh(d).then(() => applyRule(d, d.tabId ?? -1));
    else if (d.state === "running") await refresh(d);
  }
  store.changed();
}

let progress: ReturnType<typeof setInterval> | undefined;
/** The browser reports no progress by itself: ask while the panel is open and something is on its way. */
export function followProgress(): void {
  const busy = () => store.panels.size > 0 && store.downloads.some((d) => d.state === "running");
  if (progress || !busy()) return;
  progress = setInterval(() => {
    if (busy()) void Promise.all(store.downloads.filter((d) => d.state === "running").map(refresh)).then(() => store.changed());
    else {
      clearInterval(progress);
      progress = undefined;
    }
  }, 1000);
}

/** How long a call waits to learn whether what it asked for is a file, and for the browser to announce it. */
const ASKED_WAIT_MS = 250;
const ANNOUNCE_MS = 120;

/** Lines about files that started on a tab since `since`; waits a moment for small ones to finish. */
export async function downloadLines(tabId: number, since: number): Promise<string[]> {
  const mine = () => store.downloads.filter((d) => d.tabId === tabId && d.at >= since);
  const known = Date.now() + ASKED_WAIT_MS;
  const open = () =>
    [...asked.values()].some((r) => r.tabId === tabId && r.at >= since) || Date.now() - (answered.get(tabId) ?? 0) < ANNOUNCE_MS;
  while (!mine().length && open() && Date.now() < known) await sleep(20);
  const deadline = Date.now() + 400;
  while (mine().some((d) => d.state === "running") && Date.now() < deadline) {
    await sleep(40);
    await Promise.all(mine().map(refresh));
  }
  return mine()
    .reverse()
    .map((d) => `Download: ${line(d)}${d.state === "running" ? ' (browser_download {action:"wait"} returns when it is done)' : ""}`);
}

// ───────── the folder ─────────

/** Clean a folder name the user typed: relative to the download folder, never out of it. */
export function cleanFolder(v: string): string {
  // dropping the start of a full path would quietly make Downloads/home/me/Downloads/…
  if (/^\s*([\\/~]|[a-z]:)/i.test(v))
    throw new HelmError("INVALID_ARGS", "Give a folder inside your download folder, like Helm or Work/Helm, not a full path.");
  const parts = v
    .trim()
    .split(/[\\/]+/)
    .filter((p) => p && p !== ".");
  if (parts.some((p) => p === ".." || /[<>:"|?*]/.test(p) || [...p].some((c) => c < " ")))
    throw new HelmError("INVALID_ARGS", "Give a folder inside your download folder, like Helm or Work/Helm.");
  return parts.join("/");
}

type Suggest = (s?: { filename: string; conflictAction?: "uniquify" }) => void;
/** Names given to saves that have not started yet: the browser asks with the server's name, whatever the save said. */
const wanted: { url: string; name: string }[] = [];
const hrefOf = (url: string): string => (URL.canParse(url) ? new URL(url).href : url);
function wantedName(url: string): string | undefined {
  const i = wanted.findIndex((w) => w.url === hrefOf(url));
  return i < 0 ? undefined : wanted.splice(i, 1)[0]?.name;
}
const intoFolder = (item: Item, suggest: Suggest): void => {
  const folder = store.settings.downloadFolder;
  const saved = item.byExtensionId === chrome.runtime.id;
  if (!folder || !(saved || find(item.id) || actorOf(item))) return suggest();
  const name = (saved && wantedName(item.url)) || nameOf(item.filename);
  suggest({ filename: `${folder}/${name}`, conflictAction: "uniquify" });
};

/**
 * Only Chromium lets an extension choose where a page's download goes, and only one extension may do it,
 * so Helm listens only while the user has set a folder.
 */
export function syncFolder(): void {
  const ev = (chrome.downloads as { onDeterminingFilename?: chrome.events.Event<(item: Item, suggest: Suggest) => void> })
    .onDeterminingFilename;
  if (!ev) return;
  const on = ev.hasListener(intoFolder);
  if (store.settings.downloadFolder && !on) ev.addListener(intoFolder);
  else if (!store.settings.downloadFolder && on) ev.removeListener(intoFolder);
}

// ───────── browser_download ─────────

/** Save the file at an address. The browser fetches it with the user's own session, like a click would. */
export async function save(url: string, filename: string | undefined, by: Holder, signal: AbortSignal): Promise<DownloadView> {
  const rule = store.settings.downloads;
  if (rule === "never")
    throw new HelmError(
      "DENIED",
      "The user does not allow the agent to download files.",
      "Only the user can change it, in the Helm panel under Settings.",
    );
  if (rule === "ask" || store.isSensitive(url)) {
    const answer = await requestApproval("download", -1, {
      agent: by.agent,
      signal,
      url,
      reason: `Save ${filename ?? nameFrom(url)} from ${hostOf(url)}.`,
    });
    if (answer === "deny") throw new HelmError("DENIED", `The user did not allow saving ${shortUrl(url)}.`);
  }
  const folder = store.settings.downloadFolder;
  // where the browser will not ask Helm for a name later, the address has to do
  const later = "onDeterminingFilename" in chrome.downloads;
  const base = filename ? cleanName(filename) : folder && !later ? nameFrom(url).replace(/^a file$/, "download") : undefined;
  const want = base && folder && later ? { url: hrefOf(url), name: base } : undefined;
  if (want) wanted.push(want);
  const settled = () => {
    const i = want ? wanted.indexOf(want) : -1;
    if (i >= 0) wanted.splice(i, 1);
  };
  const id = await chrome.downloads
    .download({ url, ...(base ? { filename: folder ? `${folder}/${base}` : base } : {}), conflictAction: "uniquify", saveAs: false })
    .catch((e) => {
      settled();
      throw new HelmError("INVALID_ARGS", `The browser would not save ${shortUrl(url)}: ${(e as Error)?.message ?? e}`);
    });
  const d = add({ id, url }, by, tabsOf(by.session?.id)[0]);
  // Stop means stop, for the file too
  const onAbort = () => void stop(d, "stopped");
  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) onAbort();
  void untilOver(d).then(() => {
    signal.removeEventListener("abort", onAbort);
    settled();
  });
  return d;
}

async function untilOver(d: DownloadView): Promise<void> {
  while (d.state === "running") {
    await sleep(500);
    await refresh(d);
  }
}

function cleanName(name: string): string {
  if (/^([\\/~]|[a-z]:)/i.test(name))
    throw new HelmError(
      "INVALID_ARGS",
      `filename must be a name, not a full path: ${name}`,
      "Files go to the browser's download folder. The result gives the full path; move the file from there.",
    );
  return cleanFolder(name);
}

/** Wait for a file: the one named, else the agent's latest that no call has returned yet, else the next to start. */
export async function waitForDownload(
  id: number | undefined,
  timeoutMs: number,
  by: Holder,
  signal: AbortSignal,
  say: (s: string) => void,
): Promise<DownloadView> {
  const started = Date.now();
  const session = by.session?.id;
  const mine = [...actors.values()].filter((a) => a.session?.id === session && started - a.since < DOWNLOAD_RECENT_MS);
  const lastAction = Math.max(0, ...mine.map((a) => a.since));
  /** a file that matched no action (a page that hides where its files come from) still counts, from the last action on */
  const from = lastAction && started - lastAction < DOWNLOAD_RECENT_MS ? lastAction : started - 1000;
  const pick = async (): Promise<DownloadView | undefined> => {
    if (id !== undefined) {
      const d = find(id);
      if (d) return refresh(d);
      const [item] = await chrome.downloads.search({ id });
      if (!item) throw new HelmError("INVALID_ARGS", `There is no download ${id}.`, 'browser_download {action:"list"} shows them.');
      // the user's own: it can be waited for, but does not become the agent's
      return refresh(viewOf(item));
    }
    const next = store.downloads.find((d) => d.session === session && !d.told && started - d.at < DOWNLOAD_RECENT_MS);
    if (next) return refresh(next);
    // a guess is good enough to report a file, not to ask about it or to delete it
    if (store.settings.downloads !== "allow") return undefined;
    const [item] = await chrome.downloads.search({ limit: 1, orderBy: ["-startTime"], startedAfter: new Date(from).toISOString() });
    return item && !item.byExtensionId && !find(item.id) ? refresh(add(item, by)) : undefined;
  };
  // what the agent waits for is still its doing, however long the page takes to make it
  for (const a of mine) a.waits.n++;
  void allowRepeats(mine.flatMap((a) => [...a.origins]));
  try {
    return await untilPicked();
  } finally {
    for (const a of mine) {
      a.waits.n--;
      a.until = Math.max(a.until, Date.now() + AFTER_REQUEST_MS);
    }
    endRepeatsLater();
  }

  async function untilPicked(): Promise<DownloadView> {
    for (;;) {
      const d = await pick();
      if (d && d.state !== "running" && d.state !== "asking") {
        d.told = true;
        store.changed();
        return d;
      }
      if (d) say(d.state === "asking" ? `Waiting for you to allow ${d.name}` : `Downloading ${d.name}${percent(d)}`);
      if (Date.now() - started > timeoutMs)
        throw new HelmError(
          "TIMEOUT",
          d ? `Not finished yet: ${line(d)}` : `No download started within ${Math.round(timeoutMs / 1000)} s.`,
          d
            ? `It goes on by itself. Wait again with browser_download {action:"wait", id:${d.id}}.`
            : 'Click the page\'s download button first, or save a file by its address with browser_download {action:"save", url}.',
        );
      if (d && id === undefined && find(d.id)) id = d.id;
      await sleep(200, signal);
    }
  }
}

const percent = (d: DownloadView): string => (d.total ? ` ${Math.min(100, Math.round((d.bytes / d.total) * 100))}%` : "");

/** The result of a finished wait or save: the file, or why there is none. */
export function outcome(d: DownloadView): string {
  if (d.state === "done") return `Download complete: ${line(d)}`;
  if (d.state === "held")
    throw new HelmError(
      "DENIED",
      `The browser holds this file because it may be harmful: ${line(d)}`,
      "Only the user can keep it, in the browser's download list. Tell them; do not try another way.",
    );
  if (d.state === "cancelled") throw new HelmError("DENIED", `There is no file: ${line(d)}`, "Ask the user before you try it again.");
  throw new HelmError("NAVIGATION_FAILED", `The download failed: ${line(d)}`, "Open the address in a tab to see what the server says.");
}

/** Recent downloads in the browser, the agent's own marked. */
export async function listDownloads(by: Holder): Promise<string> {
  const items = await chrome.downloads.search({ limit: 20, orderBy: ["-startTime"] });
  const lines = await Promise.all(
    items.map(async (i) => {
      const known = find(i.id);
      const d = await refresh(
        known ?? { id: i.id, name: nameFrom(i.url), from: hostOf(i.finalUrl || i.url), state: "running", bytes: 0, at: 0, agent: "" },
      );
      return `${line(d)}${known && known.session === by.session?.id ? " (yours)" : ""}`;
    }),
  );
  return lines.join("\n") || "No downloads yet.";
}

export async function cancelDownload(id: number, by?: Holder): Promise<DownloadView> {
  const d = find(id);
  if (!d || (by && d.session !== by.session?.id))
    throw new HelmError(
      "DENIED",
      `Download ${id} is not one of yours, so it is not yours to cancel.`,
      'browser_download {action:"list"} marks yours.',
    );
  await refresh(d);
  if (d.state === "running" || d.state === "asking" || d.state === "held") await stop(d, by ? "cancelled" : "the user cancelled it");
  // the agent knows; its next wait is for another file
  if (by) d.told = true;
  return d;
}

export { line as downloadLine };
