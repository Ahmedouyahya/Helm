import { formatError, HelmError, pageKey, toErrorShape } from "@helm/shared";
import type { PanelCmd, PanelRequest, PanelRequestOf, PanelResponses, Settings } from "../common/types.ts";
import { handBack, revokeOrigin, revokeTab, setPaused, setTakeover } from "./control.ts";
import { reconnect } from "./core/bridge-link.ts";
import { OPEN_LOAD_TIMEOUT_MS } from "./core/config.ts";
import { originOf, siteOf, store } from "./core/store.ts";
import { abortTab, cancelCall, execute } from "./executor/index.ts";
import { closeTabs, giveBack, groupTab, openTab, own, reopen } from "./services/agent-tabs.ts";
import { decide } from "./services/approvals.ts";
import { consoleEntries } from "./services/console.ts";
import { disableDeep, enableDeep } from "./services/deep/lifecycle.ts";
import { cancelDownload, cleanFolder, syncFolder } from "./services/downloads.ts";
import {
  addHandStep,
  cancelRun,
  deleteFlow,
  editFlow,
  flowsReady,
  listFlows,
  pausedRun,
  recordedTabs,
  recordingTabs,
  shownRecording,
  startRecording,
  stopRecording,
  undoStep,
} from "./services/flows.ts";
import { followAgain } from "./services/front.ts";
import { testReviewer } from "./services/guard.ts";
import { editMemory, forget, listSites, siteMap } from "./services/memory.ts";
import { clearLog, entries, startCapture, stopCapture } from "./services/network.ts";
import { childFrames, send, sendStable, snapshotText, waitForLoad } from "./services/page.ts";
import { deleteSecret, listSecrets, saveSecret } from "./services/secrets.ts";
import { injectHooks, pushOverlay, syncOverlays } from "./services/tabs.ts";
import { checkUpdate, installUpdate, reloadSoon } from "./services/update.ts";

/** The user, when they run a flow from the panel. */
const YOU = { id: "panel", label: "You" };
/** The built-in assistant, as Activity names it. */
const ASSISTANT = { id: "assistant", label: "Assistant" };

import { stopWatches } from "./services/watch.ts";

/**
 * Commands from the side panel. One handler per command, typed against PanelResponses, so the
 * panel and the worker cannot disagree about what a command answers.
 */
type Handlers = { [K in PanelCmd]: (r: PanelRequestOf<K>) => Promise<PanelResponses[K]> | PanelResponses[K] };

/** The panel's "current tab" when a command does not name one: the active tab of the last focused window. */
async function panelTab(tabId?: number): Promise<number> {
  if (tabId !== undefined) return tabId;
  const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (t?.id === undefined) throw new HelmError("NO_TAB", "No active tab.");
  return t.id;
}

/** For commands that only act: run `fn` and answer null. */
const answerNull =
  (fn: () => void): (() => null) =>
  () => {
    fn();
    return null;
  };

/**
 * Run a flow call as the user. Pressing Run is their yes for this tab, for as long as the call lasts: a tab
 * Helm had no access to is given back when the flow ends or pauses, so no agent finds it open.
 */
async function asYou(tabId: number, args: Record<string, unknown>): Promise<string> {
  const lent = !store.isGranted(tabId, (await chrome.tabs.get(tabId)).url);
  if (lent) {
    own(tabId, { agent: YOU.label, session: YOU }).owned = false;
    store.meta(tabId).grantOnce = true;
    await injectHooks(tabId).catch(() => {});
  }
  try {
    return (await execute("browser_flow", args, { id: crypto.randomUUID(), session: YOU })).text;
  } finally {
    if (lent) await giveBack(tabId);
  }
}

/** Turn the recorder of the user's own steps on or off in a tab and the frames on its page. */
async function recorder(tabId: number, on: boolean): Promise<void> {
  if (tabId < 0) return;
  const frames = await childFrames(tabId);
  await Promise.all([{ frameId: 0 }, ...frames].map((f) => send(tabId, f.frameId, "record", { on }, 3000).catch(() => {})));
}

/** The extension was reloaded in the middle of a recording: listen again in the pages it runs on. */
export async function rearmRecorders(): Promise<void> {
  await Promise.all((await recordingTabs()).map((id) => recorder(id, true)));
}

const handlers: Handlers = {
  pause: answerNull(() => setPaused(true)),
  resume: answerNull(() => setPaused(false)),
  takeover: answerNull(() => setTakeover(true)),
  handback: answerNull(() => handBack()),
  decide: (r) => decide(r.id, r.decision),

  async settings(r) {
    const portChanged = r.patch.port !== undefined && r.patch.port !== store.settings.port;
    const tokenChanged = r.patch.token !== undefined && r.patch.token !== store.settings.token;
    if (r.patch.guard !== undefined && !["off", "on", "strict"].includes(r.patch.guard))
      throw new HelmError("INVALID_ARGS", "Unknown guard mode.");
    if (r.patch.reviewerUrl) {
      try {
        const u = new URL(r.patch.reviewerUrl);
        if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error();
      } catch {
        throw new HelmError("INVALID_ARGS", "The reviewer endpoint must be an http(s) URL.");
      }
    }
    const patch = checkedSettings(r.patch);
    if (patch.followAgent || patch.mode === "demo") followAgain();
    Object.assign(store.settings, patch);
    if (patch.downloadFolder !== undefined) syncFolder();
    store.changed();
    await store.persist();
    if (portChanged || tokenChanged) {
      store.conn.port = store.settings.port;
      reconnect();
    }
    if (r.patch.overlay !== undefined || r.patch.mode !== undefined || r.patch.demoSpeed !== undefined) syncOverlays();
    return store.settings;
  },

  async revokeGrant(r) {
    await revokeOrigin(r.origin);
    return null;
  },
  async grantTab(r) {
    if (!r.grant) {
      await revokeTab(r.tabId);
      return null;
    }
    const m = store.meta(r.tabId);
    m.grantOnce = true;
    m.lastUsed = Date.now();
    await injectHooks(r.tabId);
    store.changed();
    await pushOverlay(r.tabId, true);
    return null;
  },
  async setDeep(r) {
    await (r.enable ? enableDeep(r.tabId) : disableDeep(r.tabId));
    return null;
  },

  async focusTab(r) {
    const t = await chrome.tabs.update(r.tabId, { active: true });
    if (t) await chrome.windows.update(t.windowId, { focused: true }).catch(() => {});
    return null;
  },
  async closeTab(r) {
    // the user's own click: remembered like the rest, so a slip can be undone
    await closeTabs([r.tabId], "user");
    return null;
  },
  keepTab(r) {
    const m = store.meta(r.tabId);
    m.keep = r.keep || undefined;
    m.seen = Date.now();
    store.changed();
    return null;
  },
  /** Close what agents opened (one agent's, or all) and take back what they were allowed on. */
  async closeAgentTabs(r) {
    const theirs = [...store.tabs].filter(([, m]) => !r.agent || (m.lease?.agent ?? m.agent) === r.agent);
    for (const [id, m] of theirs) if (m.grantOnce && !m.owned) await revokeTab(id);
    const own = theirs.filter(([, m]) => m.owned && !m.keep).map(([id]) => id);
    for (const id of own) abortTab(id, new HelmError("NEED_GRANT", `The user closed tab ${id}.`));
    return (await closeTabs(own, "user")).length;
  },
  async reopenTab(r) {
    await reopen(r.id);
    return null;
  },
  async showDownload(r) {
    const [item] = await chrome.downloads.search({ id: r.id });
    if (!item?.exists) throw new HelmError("INVALID_ARGS", "The file is no longer there. It was moved or deleted.");
    chrome.downloads.show(r.id);
    return null;
  },
  async cancelDownload(r) {
    await cancelDownload(r.id);
    return null;
  },
  clearDownloads() {
    store.downloads = store.downloads.filter((d) => d.state === "running" || d.state === "asking");
    store.changed();
    return null;
  },
  async newTab(r) {
    const t = await chrome.tabs.create({ url: r.url ?? "about:blank" });
    if (t.id === undefined) return null;
    // the user made it for the agent: it stays until they close it
    own(t.id, {}).keep = true;
    void groupTab(t.id, t.windowId, {});
    return t.id;
  },

  reconnect: answerNull(() => reconnect()),
  clearActivity: answerNull(() => store.clearActivity()),

  snapshot: async (r) => snapshotText(await panelTab(r.tabId)),
  markdown: async (r) => (await sendStable(await panelTab(r.tabId), 0, "extract", { kind: "markdown" })).text,
  pick: async (r) => send(await panelTab(r.tabId), 0, "pick", {}, 120_000),
  console: async (r) => consoleEntries(await panelTab(r.tabId)),
  storage: async (r) => sendStable(await panelTab(r.tabId), 0, "storageDump", {}),
  async cookies(r) {
    const t = await chrome.tabs.get(await panelTab(r.tabId));
    return t.url ? chrome.cookies.getAll({ url: t.url }) : [];
  },
  net: async (r) => entries(await panelTab(r.tabId)),
  async netCapture(r) {
    const tabId = await panelTab(r.tabId);
    if (r.enable) await startCapture(tabId);
    else stopCapture(tabId);
    return null;
  },
  async netClear(r) {
    clearLog(await panelTab(r.tabId));
    return null;
  },

  shots: () => store.shots,
  deleteShot(r) {
    store.shots = store.shots.filter((s) => s.id !== r.id);
    store.changed();
    return null;
  },
  tourSeen() {
    store.tourSeen = true;
    store.changed();
    return null;
  },
  toggleOverlay() {
    store.settings.overlay = !store.settings.overlay;
    store.changed();
    syncOverlays();
    return store.settings.overlay;
  },
  activityExport: () => store.activity,
  secrets: () => listSecrets(),
  secretSave: (r) => saveSecret(r),
  secretDelete: (r) => deleteSecret(r.name),
  watchStop: (r) => stopWatches(r.id),
  updateCheck: () => checkUpdate(),
  async updateInstall() {
    const r = await installUpdate();
    if (r.ready) reloadSoon();
    return r;
  },
  reloadExtension() {
    reloadSoon();
    return null;
  },
  reviewerTest: () => testReviewer(),

  // flows started from the panel run as "You", through the executor like any call: every step is in Activity, Stop ends it
  flows: async () => {
    await flowsReady;
    return listFlows();
  },
  async flowRun(r) {
    const flow = listFlows().find((f) => f.name === r.name);
    let tabId = r.tabId ?? (await panelTab());
    // a flow for another site gets a tab of its own: what the user has open here stays
    if (flow && originOf((await chrome.tabs.get(tabId)).url) !== flow.site) {
      const t = await openTab({ url: flow.start ?? flow.site, active: true, agent: YOU.label, session: YOU });
      if (t?.id === undefined) throw new HelmError("NO_TAB", "Could not open a tab for this flow.");
      tabId = t.id;
      await waitForLoad(tabId, OPEN_LOAD_TIMEOUT_MS).catch(() => {});
    }
    return asYou(tabId, { action: "run", name: r.name, tabId, ...(r.vars ? { vars: r.vars } : {}) });
  },
  flowResume(r) {
    return asYou(pausedRun(r.run).tabId, { action: "resume", run: r.run, ...(r.skip ? { skip: true } : {}) });
  },
  flowCancel(r) {
    cancelRun(r.run);
    return null;
  },
  async flowRecord(r) {
    await startRecording(r.tabId, "you", "panel");
    await recorder(r.tabId, true);
    return null;
  },
  flowHand(r) {
    addHandStep("panel", r.say);
    return null;
  },
  flowUndo() {
    undoStep("panel");
    return null;
  },
  async flowEdit(r) {
    await editFlow(r.name, r);
    return listFlows();
  },
  async flowRecordStop(r) {
    // the recording on show, which may be one an agent left open
    const owner = shownRecording() ?? "panel";
    if (owner === "panel") {
      await Promise.all(recordedTabs(owner).map((id) => recorder(id, false)));
      // what the page still had to say about the field the user was in
      await new Promise((done) => setTimeout(done, 60));
    }
    return stopRecording(owner, r.name, r.description, r.keep !== false);
  },
  // the built-in assistant in the panel: its calls run like any agent's, so each is in Activity and Stop ends it
  async chatCall(r) {
    try {
      const res = await execute(r.tool, r.args, { id: r.id, session: ASSISTANT });
      return { ok: true, text: res.text, ...(res.images?.length ? { images: res.images } : {}) };
    } catch (e) {
      return { ok: false, text: formatError(toErrorShape(e)) };
    }
  },
  chatCancel(r) {
    cancelCall(r.id);
    return null;
  },
  async flowDelete(r) {
    await deleteFlow(r.name);
    return listFlows();
  },

  memorySites: () => listSites(),
  async memoryMap(r) {
    const url = r.site ?? (r.tabId === undefined ? undefined : (await chrome.tabs.get(r.tabId)).url);
    const site = siteOf(url);
    const map = site ? await siteMap(site) : undefined;
    return map ? { map, here: r.site ? "" : pageKey(url ?? "") } : null;
  },
  async memoryEdit(r) {
    await editMemory(r.site, r);
    return null;
  },
  memoryForget: (r) => forget(r.site),
};

const ACCESS = ["ask", "allow", "never"];
/** Settings with a fixed set of values: anything else is refused, so a bad value never reaches the worker. */
const CHOICES: Partial<Record<keyof Settings, readonly unknown[]>> = {
  agentWindow: ["shared", "own"],
  tabGroups: ["off", "one", "agent"],
  claimTabs: ACCESS,
  closeMyTabs: ACCESS,
  downloads: ACCESS,
  uploads: ACCESS,
  updates: ["off", "notify", "auto"],
};

function checkedSettings(patch: Partial<Settings>): Partial<Settings> {
  for (const [k, allowed] of Object.entries(CHOICES)) {
    const v = patch[k as keyof Settings];
    if (v !== undefined && !allowed.includes(v)) throw new HelmError("INVALID_ARGS", `Unknown value for ${k}.`);
  }
  for (const k of ["tabIdleMin", "tabLimit"] as const) {
    const v = patch[k];
    if (v !== undefined && !(Number.isInteger(v) && v >= 0 && v <= 10_000)) throw new HelmError("INVALID_ARGS", `${k} must be 0 or more.`);
  }
  return patch.downloadFolder === undefined ? patch : { ...patch, downloadFolder: cleanFolder(patch.downloadFolder) };
}

export async function panelRequest(r: PanelRequest): Promise<unknown> {
  await store.ready;
  store.panelAt = Date.now();
  const handler = handlers[r.cmd] as (r: PanelRequest) => unknown;
  if (!handler) throw new HelmError("INVALID_ARGS", `Unknown panel command "${(r as { cmd?: unknown }).cmd}".`);
  return handler(r);
}
