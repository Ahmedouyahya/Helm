import { HelmError } from "@helm/shared";
import { store } from "../core/store.ts";
import { enforce } from "../policy/enforce.ts";
import { readOnlyVerdict } from "../policy/rules.ts";

/**
 * Cookies bypass tabs, so they get the tab consent model explicitly. The scope is the hosts of tabs
 * Helm may act on (agent-opened, claimed, or a granted site). A request may name such a host or a
 * subdomain of it, never a parent (a tab on a.github.io must not open up every *.github.io or *.io).
 * Every returned cookie is then kept only if one of those hosts would actually receive it, and
 * sensitive hosts need the same one-time approval as acting on the page.
 */
export interface ScopeHost {
  host: string;
  tabId?: number;
}

export async function cookieScope(): Promise<ScopeHost[]> {
  const out: ScopeHost[] = [];
  for (const t of await chrome.tabs.query({})) {
    if (t.id === undefined || !t.url || !store.isGranted(t.id, t.url)) continue;
    try {
      const u = new URL(t.url);
      if (u.protocol === "http:" || u.protocol === "https:") out.push({ host: u.hostname.toLowerCase(), tabId: t.id });
    } catch {
      /* not a web page */
    }
  }
  for (const o of store.grantedSites()) {
    try {
      out.push({ host: new URL(o).hostname.toLowerCase() });
    } catch {
      /* ignore */
    }
  }
  return out;
}

function readOnlyError(host: string): HelmError {
  const v = readOnlyVerdict(host);
  return new HelmError(v.code, v.message, v.hint);
}

export const bare = (d: string) => d.replace(/^\./, "").toLowerCase();
export const within = (host: string, auth: string) => host === auth || host.endsWith(`.${auth}`);
/** Would a page on `host` be sent this cookie? */
export const receives = (host: string, c: chrome.cookies.Cookie) => (c.hostOnly ? host === bare(c.domain) : within(host, bare(c.domain)));

export function requireInScope(host: string, scope: ScopeHost[]): void {
  if (!scope.some((s) => within(bare(host), s.host)))
    throw new HelmError(
      "NEED_GRANT",
      `Helm has no tab on ${bare(host)}, so its cookies are off limits.`,
      "Open the site with browser_tab_open (or claim a tab on it with browser_tab_claim), then retry. Use the site's own host, not a parent domain.",
    );
}

export async function guardSensitiveHosts(hosts: Iterable<string>, scope: ScopeHost[], agent: string, signal: AbortSignal): Promise<void> {
  for (const raw of new Set([...hosts].map(bare))) {
    if (!store.isSensitive(`https://${raw}/`)) continue;
    const tabId = scope.find((s) => s.tabId !== undefined && (within(s.host, raw) || within(raw, s.host)))?.tabId;
    if (tabId === undefined) throw new HelmError("NEED_GRANT", `${raw} is a sensitive site; open or claim a tab on it first.`);
    await enforce({
      moment: "after",
      tabId,
      url: `https://${raw}/`,
      agent,
      signal,
      reason: `Cookies of ${raw} (on your sensitive-sites list).`,
    });
  }
}

/** Cookies of a read-only site stay as they are, also those a parent domain shares with it. */
export function requireWritable(cookies: Iterable<Pick<chrome.cookies.Cookie, "domain"> & { hostOnly?: boolean }>): void {
  for (const c of cookies) {
    const host = bare(c.domain);
    const site = store.isReadOnly(`https://${host}/`)
      ? host
      : c.hostOnly
        ? undefined
        : store.settings.readOnlySites.map((p) => bare(p.replace(/^\*\./, ""))).find((p) => p !== host && within(p, host));
    if (site) throw readOnlyError(site);
  }
}

/** Hostname of an agent-supplied URL; a malformed URL is the agent's error, not an internal one. */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    throw new HelmError("INVALID_ARGS", `"${url}" is not a valid URL.`);
  }
}

/** The URL chrome.cookies.remove/set needs to address an existing cookie. */
export function cookieUrl(c: Pick<chrome.cookies.Cookie, "secure" | "domain" | "path">): string {
  return `http${c.secure ? "s" : ""}://${bare(c.domain)}${c.path}`;
}
