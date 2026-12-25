import { HelmError } from "@helm/shared";
import { originOf, store } from "./core/store.ts";
import { abortAll, abortTab } from "./executor/index.ts";
import { giveBack } from "./services/agent-tabs.ts";
import { dropAsks } from "./services/downloads.ts";
import { pushOverlay, syncOverlays } from "./services/tabs.ts";
import { pruneWatches } from "./services/watch.ts";

/**
 * The user's controls over the agent: Stop/Resume, Take over/Hand back, and taking a tab back.
 * Stop is enforced here, in the browser, so it never depends on the bridge or the agent cooperating.
 */

export function setPaused(paused: boolean): void {
  if (store.paused === paused) return;
  store.paused = paused;
  if (paused) {
    abortAll(new HelmError("PAUSED", "The user pressed Stop."));
    dropAsks();
  }
  refresh();
}

export function setTakeover(on: boolean): void {
  if (store.takeover === on) return;
  store.takeover = on;
  if (on) {
    abortAll(new HelmError("PAUSED", "The user took over the browser."));
    dropAsks();
  }
  // the agent's next result on each of its tabs says the page may have changed under it
  else for (const m of store.tabs.values()) if (m.owned || m.grantOnce || m.lease) m.resumeNote = true;
  refresh();
}

/** Hand control back after a takeover (or just resume after a Stop). */
export function handBack(): void {
  setTakeover(false);
  setPaused(false);
}

/** The user withdrew a tab from Helm: calls on it end now and its lease is released. */
export async function revokeTab(tabId: number): Promise<void> {
  const t = await chrome.tabs.get(tabId).catch(() => null);
  const o = originOf(t?.url);
  if (o) {
    store.grants.delete(o);
    store.hourGrants.delete(o);
  }
  abortTab(tabId, new HelmError("NEED_GRANT", `The user took tab ${tabId} back from Helm.`));
  await giveBack(tabId);
  await pruneWatches();
  store.changed();
  await pushOverlay(tabId);
}

/** The user removed a site grant: calls on tabs of that site that are not otherwise granted end now. */
export async function revokeOrigin(origin: string, why = `The user revoked Helm's access to ${origin}.`): Promise<void> {
  store.grants.delete(origin);
  store.hourGrants.delete(origin);
  for (const t of await chrome.tabs.query({}).catch(() => [])) {
    if (t.id === undefined || originOf(t.url) !== origin || store.isGranted(t.id, t.url)) continue;
    abortTab(t.id, new HelmError("NEED_GRANT", why));
  }
  await pruneWatches();
  store.changed();
  syncOverlays();
}

/** Sites that were allowed for an hour which is over now. */
export async function endHourGrants(now = Date.now()): Promise<void> {
  for (const [origin, until] of [...store.hourGrants])
    if (until <= now && !store.grants.has(origin)) await revokeOrigin(origin, `The hour the user allowed for ${origin} is over.`);
    else if (until <= now) store.hourGrants.delete(origin);
}

export function updateBadge(): void {
  // a question waiting for the user comes before everything else: it is the sign that works from any tab
  const asking = store.approvals.size;
  const text = asking ? "!" : store.paused ? "❚❚" : store.takeover ? "YOU" : store.running.size ? "•" : "";
  void chrome.action.setBadgeText({ text }).catch(() => {});
  void chrome.action.setBadgeBackgroundColor({ color: asking || store.paused || store.takeover ? "#FBBF24" : "#34D399" }).catch(() => {});
  void chrome.action.setTitle({ title: asking ? `Helm is waiting for your answer (${asking}). Click to see it.` : "Helm" }).catch(() => {});
}

function refresh(): void {
  updateBadge();
  store.changed();
  syncOverlays();
}
