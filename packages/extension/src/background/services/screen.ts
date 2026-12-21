import type { ToolImage } from "@helm/shared";
import { holdsSecret } from "../core/documents.ts";
import { captureTab } from "../core/firefox.ts";
import { base64ToBytes, bytesToBase64 } from "./base64.ts";
import { cdp, isAttached } from "./cdp.ts";
import { withMasks } from "./privacy.ts";

/** Widest picture attached to a result: enough to read a page, small enough to send every step. */
const GLANCE_MAX_WIDTH = 1280;
const GLANCE_QUALITY = 60;

/**
 * A picture of the tab as it is now, for "screen view: every step". Only when it costs the user
 * nothing: the tab is in deep mode, it is the one showing in its window, or the browser can picture
 * a tab where it is (Firefox). A background tab is never brought forward for this; the result then simply has no picture.
 */
export async function glance(tabId: number): Promise<ToolImage | null> {
  // the caller asked the policy first (executor/result.ts); this is a second, cheap check
  if (holdsSecret(tabId)) return null;
  try {
    // same masking as browser_screenshot: no password or card field is ever in a picture
    return await withMasks(tabId, () => take(tabId));
  } catch {
    // rate limit, a page that cannot be captured: the text result stands on its own
    return null;
  }
}

async function take(tabId: number): Promise<ToolImage | null> {
  {
    let data: string;
    if (isAttached(tabId))
      data = (await cdp<{ data: string }>(tabId, "Page.captureScreenshot", { format: "jpeg", quality: GLANCE_QUALITY })).data;
    else {
      let shot = captureTab(tabId, { format: "jpeg", quality: GLANCE_QUALITY });
      if (!shot) {
        const tab = await chrome.tabs.get(tabId);
        if (!tab.active) return null;
        shot = chrome.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: GLANCE_QUALITY });
      }
      const url = await shot;
      data = url.slice(url.indexOf(",") + 1);
    }
    return { data: await fit(data), mimeType: "image/jpeg" };
  }
}

async function fit(base64: string): Promise<string> {
  const bmp = await createImageBitmap(new Blob([base64ToBytes(base64) as BlobPart], { type: "image/jpeg" }));
  if (bmp.width <= GLANCE_MAX_WIDTH) return base64;
  const h = Math.round((bmp.height * GLANCE_MAX_WIDTH) / bmp.width);
  const canvas = new OffscreenCanvas(GLANCE_MAX_WIDTH, h);
  const g = canvas.getContext("2d");
  if (!g) return base64;
  g.drawImage(bmp, 0, 0, GLANCE_MAX_WIDTH, h);
  const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: GLANCE_QUALITY / 100 });
  return bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
}
