import { HelmError, truncate } from "@helm/shared";
import { canCaptureTab, captureTab } from "../core/firefox.ts";
import { usableIn } from "../core/load-state.ts";
import { store } from "../core/store.ts";
import { base64ToBytes, bytesToBase64 } from "../services/base64.ts";
import { cdp, isAttached } from "../services/cdp.ts";
import { deepLayout } from "../services/deep/layout.ts";
import { keepingPlace } from "../services/front.ts";
import { getTab, send, snapshotText } from "../services/page.ts";
import { withMasks } from "../services/privacy.ts";
import { sleep, target } from "./common.ts";
import { say, type ToolSpecs } from "./types.ts";

function stripDataUrl(d: string): string {
  return d.slice(d.indexOf(",") + 1);
}

/** What the tab shows. Chromium only sees the active tab of a window, so there the tab comes forward for the moment it takes. */
async function captureVisible(tabId: number, format: "png" | "jpeg", quality?: number): Promise<{ data: string; activated: boolean }> {
  const direct = captureTab(tabId, { format, quality });
  if (direct) return { data: stripDataUrl(await direct.catch(captureFailed)), activated: false };
  const tab = await getTab(tabId);
  if (tab.active) return { data: await captureFront(tab.windowId, format, quality), activated: false };
  const data = await keepingPlace(tab.windowId, async () => {
    await chrome.tabs.update(tabId, { active: true });
    await sleep(120);
    return captureFront(tab.windowId, format, quality);
  });
  return { data, activated: true };
}

async function captureFront(windowId: number, format: "png" | "jpeg", quality?: number): Promise<string> {
  for (let i = 0; i < 3; i++) {
    try {
      const url = await chrome.tabs.captureVisibleTab(windowId, { format, quality });
      return stripDataUrl(url);
    } catch (e) {
      // MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND
      if (/MAX_CAPTURE|quota/i.test(String(e))) await sleep(550);
      else captureFailed(e);
    }
  }
  throw new HelmError("TIMEOUT", "Screenshot rate limit; try again.");
}

function captureFailed(e: unknown): never {
  throw new HelmError("UNSUPPORTED", `Screenshot failed: ${String((e as Error).message ?? e)}`);
}

/** A page can be used before its pictures are there, but a screenshot shows them: give a fresh one a moment. */
async function picturesIn(tabId: number, signal: AbortSignal): Promise<void> {
  while (usableIn(tabId) && (await getTab(tabId)).status === "loading") await sleep(50, signal);
}

/** Longest page, in CSS pixels, one picture covers. */
const FULL_MAX_HEIGHT = 16_000;
/** Longest side, in device pixels, a Firefox canvas can hold. */
const CANVAS_MAX = 32_000;

/** The whole page without a debugger, where the browser can picture past the viewport. */
async function captureFull(tabId: number, format: "png" | "jpeg", quality?: number): Promise<{ data: string; height: number } | null> {
  if (!canCaptureTab()) return null;
  const { page, dpr } = await send(tabId, 0, "viewport", {});
  const rect = { x: 0, y: 0, width: page.width, height: Math.min(page.height, FULL_MAX_HEIGHT) };
  const scale = Math.min(dpr, CANVAS_MAX / Math.max(rect.width, rect.height));
  await send(tabId, 0, "overlayHide", { hide: true }).catch(() => {});
  try {
    const url = await captureTab(tabId, { format, quality, rect, scale })?.catch(captureFailed);
    return url ? { data: stripDataUrl(url), height: page.height } : null;
  } finally {
    await send(tabId, 0, "overlayHide", { hide: false }).catch(() => {});
  }
}

async function crop(
  base64: string,
  mime: string,
  r: { x: number; y: number; width: number; height: number },
  dpr: number,
): Promise<string> {
  const bmp = await createImageBitmap(new Blob([base64ToBytes(base64) as BlobPart], { type: mime }));
  const sx = Math.max(0, Math.round(r.x * dpr));
  const sy = Math.max(0, Math.round(r.y * dpr));
  const sw = Math.max(1, Math.min(bmp.width - sx, Math.round(r.width * dpr)));
  const sh = Math.max(1, Math.min(bmp.height - sy, Math.round(r.height * dpr)));
  const canvas = new OffscreenCanvas(sw, sh);
  const g = canvas.getContext("2d");
  if (!g) throw new HelmError("INTERNAL", "No 2D canvas in the worker.");
  g.drawImage(bmp, sx, sy, sw, sh, 0, 0, sw, sh);
  const blob = await canvas.convertToBlob({ type: mime });
  return bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
}

export const captureTools = {
  browser_screenshot: {
    describe: (a) => say(`Capturing a ${a.mode ?? "viewport"} screenshot`, `Captured a ${a.mode ?? "viewport"} screenshot`),
    scope: "tab",
    caps: ["picture"],
    async run(a, ctx) {
      const mode = a.mode ?? (a.ref ? "element" : "viewport");
      const format = a.format ?? "png";
      const mime = format === "png" ? "image/png" : "image/jpeg";
      let data = "";
      let note = "";
      await picturesIn(ctx.tabId, ctx.signal);
      // password, card and secret fields are painted over in every frame while the picture is taken
      await withMasks(ctx.tabId, async () => {
        const deep = isAttached(ctx.tabId);
        const full = mode === "full" && !deep ? await captureFull(ctx.tabId, format, a.quality) : null;
        if (full) {
          data = full.data;
          if (full.height > FULL_MAX_HEIGHT) note = ` (clipped to ${FULL_MAX_HEIGHT}px of ${full.height}px)`;
        } else if (mode === "full") {
          if (!deep)
            throw new HelmError(
              "DEEP_MODE_REQUIRED",
              "Full-page screenshots need deep mode.",
              'Call browser_deep_mode {enable:true}, or use mode:"viewport" with browser_scroll.',
            );
          const size = await deepLayout(ctx.tabId);
          const h = Math.min(size.height, FULL_MAX_HEIGHT);
          const r = await cdp<{ data: string }>(ctx.tabId, "Page.captureScreenshot", {
            format,
            quality: format === "jpeg" ? (a.quality ?? 80) : undefined,
            captureBeyondViewport: true,
            clip: { x: 0, y: 0, width: size.width, height: h, scale: 1 },
          });
          data = r.data;
          if (size.height > h) note = ` (clipped to ${h}px of ${size.height}px)`;
        } else if (mode === "element" || a.clip) {
          let rect = a.clip;
          let dpr = 1;
          if (!rect) {
            if (!a.ref) throw new HelmError("INVALID_ARGS", 'mode "element" needs ref.');
            const { frameId, t } = target({ ref: a.ref });
            if (frameId !== 0)
              throw new HelmError("UNSUPPORTED", "Element screenshots inside frames are not supported yet; screenshot the viewport.");
            const loc = await send(ctx.tabId, 0, "locate", {
              ...t,
              quiet: true,
            });
            rect = loc.rect;
            dpr = loc.dpr;
          }
          if (deep) {
            const r = await cdp<{ data: string }>(ctx.tabId, "Page.captureScreenshot", {
              format,
              quality: format === "jpeg" ? (a.quality ?? 80) : undefined,
              clip: { ...rect, scale: 1 },
            });
            data = r.data;
          } else {
            await send(ctx.tabId, 0, "overlayHide", { hide: true }).catch(() => {});
            const shot = await captureVisible(ctx.tabId, format, a.quality).finally(() =>
              send(ctx.tabId, 0, "overlayHide", { hide: false }).catch(() => {}),
            );
            if (dpr === 1 && !a.ref) dpr = (await send(ctx.tabId, 0, "viewport", {}).catch(() => ({ dpr: 1 }))).dpr;
            data = await crop(shot.data, mime, rect, dpr);
          }
        } else {
          const annotated = mode === "annotated";
          if (annotated) {
            await snapshotText(ctx.tabId); // make sure refs exist
            await send(ctx.tabId, 0, "annotate", { on: true });
          } else await send(ctx.tabId, 0, "overlayHide", { hide: true }).catch(() => {});
          try {
            if (deep) {
              data = (
                await cdp<{ data: string }>(ctx.tabId, "Page.captureScreenshot", {
                  format,
                  quality: format === "jpeg" ? (a.quality ?? 80) : undefined,
                })
              ).data;
            } else {
              const s = await captureVisible(ctx.tabId, format, a.quality);
              data = s.data;
              if (s.activated) note = " (the tab came to the front for a moment to capture it)";
            }
          } finally {
            await send(ctx.tabId, 0, annotated ? "annotate" : "overlayHide", annotated ? { on: false } : { hide: false }).catch(() => {});
          }
        }
      });
      const tab = await getTab(ctx.tabId);
      store.addShot({
        id: crypto.randomUUID(),
        tabId: ctx.tabId,
        url: tab.url ?? "",
        title: tab.title ?? "",
        dataUrl: `data:${mime};base64,${data}`,
        at: Date.now(),
        mode,
      });
      const bytes = Math.round((data.length * 3) / 4);
      const files = a.path ? [{ path: a.path, base64: data }] : undefined;
      return {
        text: `Screenshot (${mode}, ${format}, ${Math.round(bytes / 1024)} KB) of ${truncate(tab.title ?? "", 60)}${note}.${mode === "annotated" ? " Badges show element refs." : ""}`,
        images: [{ data, mimeType: mime }],
        files,
        summary: `Captured ${mode} screenshot`,
      };
    },
  },

  browser_pdf: {
    describe: say("Saving a PDF", "Saved a PDF"),
    scope: "tab",
    changes: false,
    caps: ["picture"],
    async run(a, ctx) {
      const r = await withMasks(ctx.tabId, () =>
        cdp<{ data: string }>(ctx.tabId, "Page.printToPDF", {
          landscape: Boolean(a.landscape),
          printBackground: a.printBackground !== false,
          preferCSSPageSize: true,
        }),
      );
      const kb = Math.round((r.data.length * 3) / 4 / 1024);
      return { text: `PDF ready (${kb} KB).`, files: [{ path: a.path, base64: r.data }], summary: `Saved PDF (${kb} KB)` };
    },
  },
} satisfies ToolSpecs;
