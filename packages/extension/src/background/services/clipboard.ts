import { HelmError } from "@helm/shared";

/**
 * The clipboard, without needing a page. Chromium's service worker has no document, so an offscreen one
 * does it; Firefox's background page has the clipboard itself.
 */

export async function writeClipboard(text: string): Promise<void> {
  if (!chrome.offscreen) return direct("write", (c) => c.writeText(text));
  const r = await offscreen("write", text);
  if (!r?.ok) throw new HelmError("UNSUPPORTED", `Clipboard write failed: ${r?.error ?? "unknown"}`);
}

export async function readClipboard(): Promise<string> {
  if (!chrome.offscreen) return direct("read", (c) => c.readText());
  const r = await offscreen("read");
  if (!r?.ok) throw new HelmError("UNSUPPORTED", `Clipboard read failed: ${r?.error ?? "unknown"}`);
  return r.text ?? "";
}

async function direct<T>(what: "read" | "write", fn: (c: Clipboard) => Promise<T>): Promise<T> {
  if (!navigator.clipboard) throw new HelmError("UNSUPPORTED", "This browser gives extensions no clipboard access.");
  try {
    return await fn(navigator.clipboard);
  } catch (e) {
    throw new HelmError("UNSUPPORTED", `Clipboard ${what} failed: ${String((e as Error).message ?? e)}`);
  }
}

async function offscreen(op: "read" | "write", text?: string): Promise<{ ok: boolean; text?: string; error?: string } | undefined> {
  await ensureOffscreen();
  return chrome.runtime.sendMessage({ helmOffscreen: 1, op, ...(text === undefined ? {} : { text }) });
}

let offscreenReady: Promise<void> | null = null;
function ensureOffscreen(): Promise<void> {
  offscreenReady ??= (async () => {
    const has = await chrome.offscreen.hasDocument?.().catch(() => false);
    if (!has)
      await chrome.offscreen.createDocument({
        url: "offscreen.html",
        reasons: [chrome.offscreen.Reason.CLIPBOARD],
        justification: "Read/write the clipboard for the agent's browser_clipboard tool",
      });
  })().catch((e) => {
    offscreenReady = null;
    if (!/single offscreen/i.test(String(e))) throw e;
  });
  return offscreenReady;
}
