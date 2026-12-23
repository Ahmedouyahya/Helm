import { HelmError } from "@helm/shared";
import { asHelmError, sleep } from "../core/cancellation.ts";
import { keepingPlace } from "./front.ts";

/**
 * Chromium pictures whatever a window shows, not a tab. So that nobody gets a picture of a page the user just went
 * to, pictures of a window are taken one at a time, and one during which another tab was in front is thrown away.
 */
const lanes = new Map<number, Promise<unknown>>();

function inLane<T>(windowId: number, run: () => Promise<T>): Promise<T> {
  const mine = (lanes.get(windowId) ?? Promise.resolve()).then(run, run);
  const settled = mine.catch(() => {});
  lanes.set(windowId, settled);
  void settled.then(() => lanes.get(windowId) === settled && lanes.delete(windowId));
  return mine;
}

export interface PictureOptions {
  format: "png" | "jpeg";
  quality?: number;
}

/**
 * What a tab shows, as a data URL. `bring`: a tab in the background may come forward for the moment it takes; else it
 * gives null. Once `signal` aborts, no tab is brought forward and no picture is taken.
 */
export async function pictureOf(
  tabId: number,
  o: PictureOptions,
  bring: boolean,
  signal?: AbortSignal,
): Promise<{ url: string; activated: boolean } | null> {
  const { windowId } = await chrome.tabs.get(tabId);
  return inLane(windowId, async () => {
    if (signal?.aborted) throw asHelmError(signal.reason);
    // it may have changed while others had their turn
    if ((await chrome.tabs.get(tabId)).active) return { url: await take(tabId, windowId, o, signal), activated: false };
    if (!bring) return null;
    const url = await keepingPlace(
      windowId,
      async () => {
        await chrome.tabs.update(tabId, { active: true });
        await sleep(120, signal);
        return take(tabId, windowId, o, signal);
      },
      tabId,
    );
    return { url, activated: true };
  });
}

async function take(tabId: number, windowId: number, o: PictureOptions, signal?: AbortSignal): Promise<string> {
  let left = false;
  // there and back again within the capture leaves no other trace
  const onActivated = (i: { tabId: number; windowId: number }) => {
    if (i.windowId === windowId && i.tabId !== tabId) left = true;
  };
  const check = async () => {
    const t = await chrome.tabs.get(tabId);
    if (left || !t.active || t.windowId !== windowId)
      throw new HelmError("UNSUPPORTED", "Another tab came to the front during the screenshot, so it was thrown away.", "Try again.");
  };
  chrome.tabs.onActivated.addListener(onActivated);
  try {
    for (let i = 0; i < 3; i++) {
      await check();
      let url: string;
      try {
        url = await chrome.tabs.captureVisibleTab(windowId, o);
      } catch (e) {
        // MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND
        if (!/MAX_CAPTURE|quota/i.test(String(e))) throw e;
        await sleep(550, signal);
        continue;
      }
      await check();
      return url;
    }
  } finally {
    chrome.tabs.onActivated.removeListener(onActivated);
  }
  throw new HelmError("TIMEOUT", "Screenshot rate limit; try again.");
}
