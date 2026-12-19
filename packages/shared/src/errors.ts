export const ErrorCodes = [
  "NOT_CONNECTED",
  "NO_TAB",
  "NEED_GRANT",
  "DENIED",
  "PAUSED",
  "TIMEOUT",
  "ELEMENT_NOT_FOUND",
  "DEEP_MODE_REQUIRED",
  "INVALID_ARGS",
  "NAVIGATION_FAILED",
  "TAB_BUSY",
  "EVAL_FAILED",
  "EXPECT_FAILED",
  "UNSUPPORTED",
  "PROTOCOL_MISMATCH",
  "INTERNAL",
] as const;
export type ErrorCode = (typeof ErrorCodes)[number];

export interface HelmErrorShape {
  code: ErrorCode;
  message: string;
  hint?: string;
}

/** Default, actionable hints. Callers may override with a more specific one. */
export const DEFAULT_HINTS: Record<ErrorCode, string> = {
  NOT_CONNECTED:
    "The Helm extension is not connected. Make sure the browser is open with the Helm extension loaded; it reconnects automatically within a few seconds.",
  NO_TAB: "No Helm tab to act on. Call browser_tab_open to open one, or browser_tab_claim to ask for an existing tab.",
  NEED_GRANT: "This tab is not granted to Helm. Call browser_tab_claim with its tabId; the user approves it with one click.",
  DENIED: "The user declined. Do not retry the same request; continue another way or ask the user.",
  PAUSED: "The user paused Helm. Wait for them to resume (do not retry in a loop), then take a fresh browser_snapshot.",
  TIMEOUT: "The browser did not answer in time. Take a browser_snapshot to see the current state before retrying.",
  ELEMENT_NOT_FOUND: "That ref is stale or missing. Take a fresh browser_snapshot and use the new refs.",
  DEEP_MODE_REQUIRED:
    "This needs deep mode (Chrome debugger) on the tab. Call browser_deep_mode with enable:true; the user may need to approve it.",
  INVALID_ARGS: "Check the arguments against the tool's schema.",
  NAVIGATION_FAILED: "The page failed to load. Check the URL, then retry or take a snapshot.",
  TAB_BUSY: "Another agent session is driving this tab. Open your own tab with browser_tab_open.",
  EVAL_FAILED: "The script threw or could not run. If the page CSP blocks eval, enable deep mode and retry.",
  EXPECT_FAILED: "One or more expectations failed; see the details above.",
  UNSUPPORTED: "This operation is not supported in this context.",
  PROTOCOL_MISMATCH: "Bridge and extension versions differ. Rebuild both (npm run build) and reload the extension.",
  INTERNAL: "Unexpected error inside Helm. Take a fresh browser_snapshot; if it persists, reload the extension.",
};

export class HelmError extends Error {
  readonly code: ErrorCode;
  readonly hint?: string;
  constructor(code: ErrorCode, message: string, hint?: string) {
    super(message);
    this.name = "HelmError";
    this.code = code;
    this.hint = hint ?? DEFAULT_HINTS[code];
  }
  /** Rebuild an error from its wire shape (keeps code, message and hint). */
  static from(shape: HelmErrorShape): HelmError {
    return new HelmError(shape.code, shape.message, shape.hint);
  }
  toJSON(): HelmErrorShape {
    return { code: this.code, message: this.message, ...(this.hint ? { hint: this.hint } : {}) };
  }
}

export function isErrorCode(v: unknown): v is ErrorCode {
  return typeof v === "string" && (ErrorCodes as readonly string[]).includes(v);
}

/** Normalize anything thrown into a HelmErrorShape. */
export function toErrorShape(err: unknown): HelmErrorShape {
  if (err instanceof HelmError) return err.toJSON();
  if (err && typeof err === "object" && "code" in err && isErrorCode((err as { code: unknown }).code)) {
    const e = err as { code: ErrorCode; message?: unknown; hint?: unknown };
    return {
      code: e.code,
      message: String(e.message ?? e.code),
      hint: typeof e.hint === "string" ? e.hint : DEFAULT_HINTS[e.code],
    };
  }
  const message = err instanceof Error ? err.message : String(err);
  return { code: "INTERNAL", message, hint: DEFAULT_HINTS.INTERNAL };
}

/** The text an agent sees for an error. */
export function formatError(e: HelmErrorShape): string {
  return `ERROR [${e.code}]: ${e.message}${e.hint ? `\nHint: ${e.hint}` : ""}`;
}
