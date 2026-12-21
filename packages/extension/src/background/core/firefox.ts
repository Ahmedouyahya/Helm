import { HelmError } from "@helm/shared";

/**
 * Where Firefox differs from Chromium, asked by feature and never by browser name, so a browser that
 * gains an API starts using it. Everything not listed here works the same through `chrome.*`.
 */

export interface CaptureOptions {
  format?: "png" | "jpeg";
  quality?: number;
  /** page coordinates in CSS pixels; it may reach past the viewport */
  rect?: { x: number; y: number; width: number; height: number };
  scale?: number;
}

/** The Firefox-only calls Helm uses; @types/chrome does not know them. */
interface FirefoxApi {
  sidebarAction?: { toggle(): Promise<void> };
  tabs: { captureTab?(tabId: number, options?: CaptureOptions): Promise<string> };
}
const firefox = () => chrome as unknown as FirefoxApi;

/** Deep mode is chrome.debugger. Firefox has no such API for extensions, so there it can never be turned on. */
export const deepSupported = (): boolean => Boolean(chrome.debugger);

/**
 * The error for something only deep mode can do: how to turn it on where it exists, and a plain
 * "not in this browser" where it does not, so the agent does not ask the user for the impossible.
 */
export function deepNeeded(message: string, hint?: string): HelmError {
  if (deepSupported()) return new HelmError("DEEP_MODE_REQUIRED", message, hint);
  return new HelmError("UNSUPPORTED", `${message} ${NO_DEEP}`, NO_DEEP_HINT);
}
export const NO_DEEP = "This browser has no deep mode: Firefox gives extensions no debugger API.";
export const NO_DEEP_HINT =
  "Do not retry or ask for deep mode here. Work without it (snapshot, refs, browser_read, browser_eval, screenshots), or tell the user this step needs Helm in a Chromium browser.";

/** Firefox can picture any tab, any part of its page, without bringing it to the front. */
export const canCaptureTab = (): boolean => Boolean(firefox().tabs.captureTab);

/** A picture as a data: URL, or null where the browser has no such call. */
export function captureTab(tabId: number, options: CaptureOptions): Promise<string> | null {
  const { tabs } = firefox();
  return tabs.captureTab ? tabs.captureTab(tabId, options) : null;
}

/** Firefox shows the panel in its sidebar, which has to be opened from the click itself (no await before it). */
export function openPanelOnClick(): void {
  if (chrome.sidePanel) {
    void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
    return;
  }
  chrome.action.onClicked.addListener(() => {
    void firefox()
      .sidebarAction?.toggle()
      .catch(() => {});
  });
}
