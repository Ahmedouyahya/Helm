import { LOAD_GRACE_MS } from "../../common/types.ts";

/**
 * How far each tab's page has loaded, from navigation events. The browser's own "loading" flag is not
 * enough: it stays on while one stalled image holds the page, and goes off for a page that failed.
 */

interface Load {
  /** a navigation was asked for and has not replaced the page yet */
  starting?: boolean;
  /** when the document was parsed: from here on the page can be read and used */
  readyAt?: number;
  /** why the page did not load, and for which address */
  failed?: { url: string; code: string };
}

const loads = new Map<number, Load>();

const of = (tabId: number): Load => {
  let l = loads.get(tabId);
  if (!l) loads.set(tabId, (l = {}));
  return l;
};

export const forgetLoad = (tabId: number): void => void loads.delete(tabId);

export function onStarting(tabId: number): void {
  const l = of(tabId);
  l.starting = true;
  l.failed = undefined;
}

/** Helm is about to send the tab somewhere: what went wrong before no longer counts. */
export function forgetFailure(tabId: number): void {
  of(tabId).failed = undefined;
}

export function onCommitted(tabId: number, url: string): void {
  const l = of(tabId);
  // Firefox reports the failure first and then commits its error page at the same address
  loads.set(tabId, l.failed?.url === url ? { failed: l.failed } : {});
}

/** The top document was parsed. Firefox's error pages name themselves here: about:neterror?e=<code>&u=<address>. */
export function onParsed(tabId: number, url: string): void {
  const l = of(tabId);
  const error = /^about:(neterror|certerror|blocked|httpsonlyerror)/i.exec(url);
  if (error) {
    const q = new URLSearchParams(url.slice(url.indexOf("?") + 1));
    l.failed = { url: q.get("u") ?? "", code: `${error[1]} ${q.get("e") ?? ""}`.trim() };
  }
  l.readyAt = Date.now();
}

/** A navigation ended without a page. One that was only replaced, or became a download, is not a failure. */
export function onFailed(tabId: number, url: string, error: string): void {
  const l = of(tabId);
  l.starting = false;
  if (!/ERR_ABORTED|2152398850/.test(error)) l.failed = { url, code: error };
}

/**
 * Milliseconds until the page counts as loaded even though the browser still loads some of its files
 * (0: now), or null while its document is not there yet.
 */
export function usableIn(tabId: number): number | null {
  const l = loads.get(tabId);
  if (l?.readyAt === undefined || l.starting) return null;
  return Math.max(0, l.readyAt + LOAD_GRACE_MS - Date.now());
}

const REASONS: [RegExp, string][] = [
  [/REFUSED|connectionFailure|2152398861/, "the server refused the connection"],
  [/NAME_NOT_RESOLVED|dnsNotFound|2152398878/, "no server has that name"],
  [/TIMED_OUT|netTimeout|2152398862/, "the server did not answer in time"],
  [/RESET|EMPTY_RESPONSE|CONNECTION_CLOSED|netReset|netInterrupt|2152398868/, "the server closed the connection without an answer"],
  [/INTERNET_DISCONNECTED|NETWORK_CHANGED|netOffline/, "the browser is offline"],
  [/UNSAFE_PORT|deniedPortAccess/, "browsers refuse that port"],
  [/CERT|SSL|certerror|nssFailure/, "its secure connection could not be trusted"],
  [/REDIRECT/i, "it redirects in a loop"],
  [/BLOCKED|blocked/, "the browser or another extension blocked it"],
];

/** Why the tab shows the browser's error page instead of a page, in words; undefined when it does not. */
export function loadFailure(tabId: number): string | undefined {
  const f = loads.get(tabId)?.failed;
  if (!f) return undefined;
  const why = REASONS.find(([re]) => re.test(f.code))?.[1];
  return why ? `${why} (${f.code})` : f.code;
}
