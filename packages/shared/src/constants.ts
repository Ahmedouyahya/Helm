export const VERSION = "0.2.4";
export const PROTOCOL_VERSION = 1;
export const DEFAULT_PORT = 8777;
export const HOST = "127.0.0.1";
export const DEFAULT_TIMEOUT_MS = 30_000;
export const LONG_TIMEOUT_MS = 120_000;
/**
 * Ceiling for any single tool call. Kept under OpenCode's MCP request timeout (OPENCODE_MCP_TIMEOUT_MS, 180 s)
 * so the bridge always answers before the client gives up.
 */
export const MAX_TOOL_TIMEOUT_MS = 175_000;
/** Slack added to a tool timeout over the longest wait its arguments allow (handler bookkeeping, final snapshot). */
export const TOOL_TIMEOUT_SLACK_MS = 5_000;
/** How long a one-click approval (claim, deep mode, sensitive site) waits for the user. */
export const APPROVAL_TIMEOUT_MS = 120_000;
/** Longest condition wait browser_wait_for accepts. */
export const WAIT_FOR_MAX_MS = 120_000;
/** Longest wait an agent may request inside one call (browser_download wait). */
export const MAX_WAIT_MS = MAX_TOOL_TIMEOUT_MS - TOOL_TIMEOUT_SLACK_MS;
/** Largest WebSocket frame either side accepts (screenshots and uploads travel inline as base64). */
export const MAX_FRAME_BYTES = 64 * 1024 * 1024;
export const PING_INTERVAL_MS = 20_000;
export const SNAPSHOT_CAP = 400;
export const READ_CAP = 20_000;
export const ACTIVITY_CAP = 300;
export const NAME_CAP = 80;
/** Where releases are published; the update check reads this repository and nothing else. */
export const REPO = "Ahmedouyahya/Helm";
/**
 * What Firefox calls this add-on. It is not an identity the bridge can check: Firefox gives every install
 * its own random moz-extension:// origin (see isAllowedExtensionOrigin).
 */
export const FIREFOX_ADDON_ID = "helm@ahmedouyahya.github.io";
/** Longest a browser_watch wait blocks before answering "nothing yet". */
export const WATCH_WAIT_MAX_S = 150;
export const WATCH_LIMITS = { watches: 8, events: 50, lines: 20, lineChars: 300 } as const;

/** Saved flows: how many, how long, and how many recent steps each tab keeps for "save the last N". */
export const FLOW_LIMITS = { flows: 60, steps: 80, recent: 30, each: 50, nameChars: 60, handChars: 400 } as const;

/** Tools a flow can replay. Everything here acts on the page by label or selector, so it survives a reload. */
export const FLOW_TOOLS = [
  "browser_navigate",
  "browser_click",
  "browser_type",
  "browser_select",
  "browser_press",
  "browser_scroll",
  "browser_hover",
  "browser_wait_for",
  "browser_expect",
  "browser_history",
  "browser_focus",
  // only with `as`: it reads a value for the steps after it
  "browser_read",
] as const;
