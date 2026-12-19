import { formatError, HelmError, toErrorShape } from "@helm/shared";
import type { PanelCmd, PanelRequest, PanelRequestOf, PanelResponses } from "../common/types.ts";
import { handBack, revokeOrigin, revokeTab, setPaused, setTakeover } from "./control.ts";
import { reconnect } from "./core/bridge-link.ts";
import { siteOf, store } from "./core/store.ts";
import { cancelCall, execute } from "./executor/index.ts";
import { decide } from "./services/approvals.ts";
import { consoleEntries } from "./services/console.ts";
import { disableDeep, enableDeep } from "./services/deep/lifecycle.ts";
import { addHandStep, cancelRun, deleteFlow, flowsReady, listFlows, startRecording, stopRecording } from "./services/flows.ts";
import { testReviewer } from "./services/guard.ts";
import { forget, listSites, siteMap } from "./services/memory.ts";
import { clearLog, entries, startCapture, stopCapture } from "./services/network.ts";
import { send, sendStable, snapshotText } from "./services/page.ts";
import { deleteSecret, listSecrets, saveSecret } from "./services/secrets.ts";
import { injectHooks, pushOverlay, syncOverlays } from "./services/tabs.ts";
import { checkUpdate, reloadSoon } from "./services/update.ts";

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
    Object.assign(store.settings, r.patch);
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
    await chrome.tabs.remove(r.tabId);
    return null;
  },
  async newTab(r) {
    const t = await chrome.tabs.create({ url: r.url ?? "about:blank" });
    if (t.id === undefined) return null;
    const m = store.meta(t.id);
    m.owned = true;
    m.lastUsed = Date.now();
    store.changed();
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
    const res = await execute(
      "browser_flow",
      { action: "run", name: r.name, ...(r.tabId !== undefined ? { tabId: r.tabId } : {}) },
      { id: crypto.randomUUID(), session: YOU },
    );
    return res.text;
  },
  async flowResume(r) {
    const res = await execute(
      "browser_flow",
      { action: "resume", run: r.run, ...(r.skip ? { skip: true } : {}) },
      { id: crypto.randomUUID(), session: YOU },
    );
    return res.text;
  },
  flowCancel(r) {
    cancelRun(r.run);
    return null;
  },
  async flowRecord(r) {
    await startRecording(r.tabId, "you", "panel");
    await send(r.tabId, 0, "record", { on: true });
    return null;
  },
  flowHand(r) {
    addHandStep("panel", r.say);
    return null;
  },
  async flowRecordStop(r) {
    const tabId = store.flowRecording?.by === "you" ? store.flowRecording.tabId : undefined;
    if (tabId !== undefined) await send(tabId, 0, "record", { on: false }).catch(() => {});
    return stopRecording("panel", r.name, r.description);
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
    const site = r.site ?? siteOf((await chrome.tabs.get(await panelTab(r.tabId))).url);
    return site ? ((await siteMap(site)) ?? null) : null;
  },
  memoryForget: (r) => forget(r.site),
};

export async function panelRequest(r: PanelRequest): Promise<unknown> {
  await store.ready;
  const handler = handlers[r.cmd] as (r: PanelRequest) => unknown;
  if (!handler) throw new HelmError("INVALID_ARGS", `Unknown panel command "${(r as { cmd?: unknown }).cmd}".`);
  return handler(r);
}
