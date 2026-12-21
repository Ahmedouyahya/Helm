import { HelmError, READ_CAP } from "@helm/shared";
import { inFirefox } from "../../common/browser.ts";
import { getTab } from "./page.ts";

/**
 * JSON and PDF addresses in Firefox. It shows them in viewers of its own that extensions may not touch,
 * so Helm reads the file instead of the page: the same address, with the user's cookies, from the
 * browser's cache when it is still there.
 */

export type ViewerFile = { kind: "json"; text: string } | { kind: "pdf" };

const FETCH_MS = 10_000;

/** The file a tab shows, or null when the tab shows something else. */
export async function viewerFile(tabId: number): Promise<ViewerFile | null> {
  const { url } = await getTab(tabId);
  if (!inFirefox() || !/^https?:/i.test(url ?? "")) return null;
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), FETCH_MS);
  try {
    const res = await fetch(url as string, { credentials: "include", cache: "force-cache", signal: stop.signal });
    const type = res.headers.get("content-type") ?? "";
    if (/\bjson\b/i.test(type)) return { kind: "json", text: await res.text() };
    return /application\/pdf/i.test(type) ? { kind: "pdf" } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    stop.abort();
  }
}

export const PDF_TEXT =
  '(This is a PDF in the browser\'s viewer, which Helm cannot read. Save it with browser_download {action:"save", url} and read the saved file.)';

/** Did this fail because the page is one of those viewers (and not because the ref or the page is wrong)? */
export const maybeViewer = (e: unknown): boolean => inFirefox() && e instanceof HelmError && e.code === "UNSUPPORTED";

/** The start of a file, for a snapshot; browser_read returns it whole. */
export function filePreview(f: ViewerFile): string {
  if (f.kind === "pdf") return PDF_TEXT;
  const start = f.text.slice(0, PREVIEW_CHARS);
  const more = f.text.length > start.length ? `\n… ${f.text.length - start.length} more characters: use browser_read` : "";
  return `(A JSON file of ${f.text.length} characters, nothing to click.)\n${start}${more}`;
}
const PREVIEW_CHARS = Math.min(4000, READ_CAP);
