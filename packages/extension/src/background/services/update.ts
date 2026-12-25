import { compareVersions, HelmError, REPO, VERSION } from "@helm/shared";
import { CHAT_KEY, type UpdateInfo } from "../../common/types.ts";
import { askBridge, isConnected } from "../core/bridge-link.ts";
import { carryOver } from "../core/carry.ts";
import { store } from "../core/store.ts";

/**
 * Newer versions of Helm: is one published, install it through the bridge, and notice a newer build in
 * the extension's own folder. The extension never fetches or runs new code: the bridge runs
 * `npm run update` in the cloned folder (git pull, install, build), and the browser loads the result.
 */

const CHECK_TIMEOUT_MS = 8000;
const CHECK_EVERY_MS = 6 * 3600_000;
/** There is something new and it was no moment to install it: ask again this soon. */
const AGAIN_MS = 15 * 60_000;
const CHECKED_KEY = "updateCheckedAt";
/** the build an automatic reload was made for: one that does not load is not tried over and over */
const LOADED_KEY = "updateLoaded";
/** The bridge says at once that it started; an older one does not know the request. */
const ANSWER_MS = 8000;
const INSTALL_MS = 15 * 60_000;
/** Nothing done for this long: a reload disturbs nobody. */
const IDLE_MS = 60_000;
/** The same for an open panel, which a reload closes. */
const PANEL_IDLE_MS = 10 * 60_000;
/** An assistant chat used within this time is not thrown away by a reload. */
const CHAT_MS = 8 * 3600_000;

async function getJson(url: string): Promise<{ status: number; body: unknown }> {
  const r = await fetch(url, { signal: AbortSignal.timeout(CHECK_TIMEOUT_MS), cache: "no-store", credentials: "omit" });
  return { status: r.status, body: r.ok ? await r.json() : null };
}

/**
 * Is a newer Helm published? The newer of the project's latest release and the version on the main
 * branch. Asked when the user or the agent wants to know, and every few hours unless
 * the user turned that off. Nothing about this browser is sent.
 */
export async function checkUpdate(): Promise<UpdateInfo> {
  const info = await ask();
  if (!info.error) setUpdate({ latest: info.newer ? info.latest : undefined, url: info.url });
  return { ...info, ready: await newBuild() };
}

async function ask(): Promise<UpdateInfo> {
  const page = `https://github.com/${REPO}/releases`;
  try {
    // both are asked: a fix pushed to main must arrive also when nobody made a release of it
    const [rel, pkg] = await Promise.all([
      getJson(`https://api.github.com/repos/${REPO}/releases/latest`),
      getJson(`https://raw.githubusercontent.com/${REPO}/main/package.json`),
    ]);
    const bare = (v: string | undefined) => v?.replace(/^v/i, "");
    const tagged = bare((rel.body as { tag_name?: string } | null)?.tag_name);
    const onMain = bare((pkg.body as { version?: string } | null)?.version);
    const ahead = onMain !== undefined && (tagged === undefined || compareVersions(onMain, tagged) > 0);
    const latest = ahead ? onMain : tagged;
    if (!latest) return { current: VERSION, newer: false, error: `No published version found (GitHub answered ${pkg.status}).`, url: page };
    const url = ahead ? `https://github.com/${REPO}` : ((rel.body as { html_url?: string }).html_url ?? page);
    return { current: VERSION, latest, newer: compareVersions(latest, VERSION) > 0, url };
  } catch (e) {
    return { current: VERSION, newer: false, error: `Could not reach GitHub: ${String((e as Error).message ?? e)}`, url: page };
  }
}

export function updateText(u: UpdateInfo): string {
  const lines: string[] = [];
  if (u.error) lines.push(`Helm ${u.current}. ${u.error}`);
  else if (!u.newer) lines.push(`Helm ${u.current} is the newest version.`);
  else
    lines.push(
      `Helm ${u.latest} is available (this is ${u.current}). ${u.url}`,
      'In a cloned copy, browser_update {action:"install"} does it all: it pulls, installs, rebuilds and reloads the extension (the same as `npm run update` in the Helm folder). With automatic updates on, Helm does this by itself when it is idle. If something fails, the old version stays.',
      "For a release download: get the new extension zip and bridge file from the link, replace the old ones, and reload the extension.",
    );
  if (u.ready) lines.push('A newer build is already in the extension\'s folder: browser_update {action:"reload"} loads it.');
  return lines.join("\n");
}

function setUpdate(patch: Partial<typeof store.update>): void {
  Object.assign(store.update, patch);
  store.changed();
}

/** The build in the extension's folder, when it is not the one that runs. */
let waiting = "";

/** Is the build in the extension's folder another one than the build that runs? */
async function newBuild(): Promise<boolean> {
  try {
    const r = await fetch(chrome.runtime.getURL("build.json"), { cache: "no-store" });
    const { build } = (await r.json()) as { build?: string };
    const ready = typeof build === "string" && build !== __HELM_BUILD__;
    waiting = ready ? build : "";
    if (ready !== Boolean(store.update.ready)) setUpdate({ ready });
    return ready;
  } catch {
    // in the middle of a build, or a store install without the file
    return false;
  }
}

let installing: Promise<{ text: string; ready: boolean }> | null = null;

/** Have the bridge update the cloned folder it runs from. Resolves when the new build is on disk. */
export function installUpdate(): Promise<{ text: string; ready: boolean }> {
  installing ??= (async () => {
    setUpdate({ installing: true, note: undefined });
    try {
      const r = await askBridge({ answerMs: ANSWER_MS, totalMs: INSTALL_MS });
      if (!r.ok) throw new HelmError("INTERNAL", r.text, "The version you have keeps working.");
      const ready = await newBuild();
      setUpdate({ installing: false, ...(ready ? { latest: undefined } : {}) });
      return { text: r.text, ready };
    } catch (e) {
      setUpdate({ installing: false, note: ((e as Error).message.split("\n")[0] ?? "").replace(/^✗\s*/, "") });
      throw e;
    }
  })().finally(() => {
    installing = null;
  });
  return installing;
}

/** Reload the extension shortly, so the answer to the call that asked for it still gets out. */
export function reloadSoon(): void {
  setTimeout(() => {
    void store
      .persist()
      .then(carryOver)
      .catch(() => {})
      .then(() => chrome.runtime.reload());
  }, 400);
}

/** Nobody is using Helm right now, and a reload would lose nothing. */
async function undisturbed(now: number): Promise<boolean> {
  const last = store.activity[store.activity.length - 1];
  if (
    store.running.size ||
    store.approvals.size ||
    store.takeover ||
    store.flowRecording ||
    store.flowPaused.length ||
    now - (last ? last.started + (last.duration ?? 0) : 0) <= IDLE_MS ||
    // a reload closes the panel: not under the user's hand, but one left open must not hold updates back for days
    (store.panels.size > 0 && now - store.panelAt <= PANEL_IDLE_MS)
  )
    return false;
  // the chat is kept in memory only, so a reload ends it
  const chat = (await chrome.storage.session.get(CHAT_KEY))[CHAT_KEY] as { items?: unknown[]; at?: number } | undefined;
  return !chat?.items?.length || now - (chat.at ?? 0) > CHAT_MS;
}

/** The published version that could not be installed: tried again at the next look, not every half minute. */
let gaveUp = "";

async function load(): Promise<void> {
  if ((await chrome.storage.local.get(LOADED_KEY))[LOADED_KEY] === waiting) return;
  await chrome.storage.local.set({ [LOADED_KEY]: waiting });
  reloadSoon();
}

/**
 * Called every half minute. Looks for a published version every few hours, and, when updates are automatic, installs
 * and loads it as soon as nobody is using Helm. The user has nothing to do.
 */
export async function updateTick(now = Date.now()): Promise<void> {
  await store.ready;
  const how = store.settings.updates;
  const ready = await newBuild();
  if (ready && how === "auto" && (await undisturbed(now))) return load();
  if (how === "off" || installing || ready) return;
  const at = Number((await chrome.storage.local.get(CHECKED_KEY))[CHECKED_KEY]) || 0;
  const due = now - at >= CHECK_EVERY_MS;
  if (due) {
    await chrome.storage.local.set({ [CHECKED_KEY]: now });
    gaveUp = "";
    await checkUpdate();
  }
  const { latest } = store.update;
  if (how !== "auto" || !latest || latest === gaveUp) return;
  // an install swaps the extension's files, which the running worker still loads into pages: not in the middle of a
  // task, and it needs the bridge
  if (!isConnected() || !(await undisturbed(now))) {
    if (due) await chrome.storage.local.set({ [CHECKED_KEY]: now - CHECK_EVERY_MS + AGAIN_MS });
    return;
  }
  gaveUp = latest;
  await chrome.storage.local.set({ [CHECKED_KEY]: now });
  const done = await installUpdate().catch(() => null);
  if (done?.ready && (await undisturbed(Date.now()))) await load();
}
