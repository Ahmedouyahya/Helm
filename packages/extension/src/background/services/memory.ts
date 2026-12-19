import {
  addNote,
  emptySiteMap,
  findRoute,
  formatKnown,
  formatMap,
  formatRoute,
  HelmError,
  matchPages,
  pageKey,
  recordStep,
  recordVisit,
  type SiteMap,
  type StepAct,
} from "@helm/shared";
import type { MemorySite } from "../../common/types.ts";
import { MEMORY_SAVE_DEBOUNCE_MS, MEMORY_SITES_MAX } from "../core/config.ts";
import { siteOf, store } from "../core/store.ts";

/**
 * Site memory: one map per site (see @helm/shared sitemap), kept in local extension storage.
 * It records what the agent did that worked and hands it back on the next visit.
 *
 * Nothing is kept for sensitive sites, private windows or non-web pages, and never what was
 * typed. The user can turn it off, read it and delete it in the panel.
 */

const KEY = (site: string) => `memory:${site}`;
const cache = new Map<string, SiteMap>();
const dirty = new Set<string>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;

/** The site a URL's memory is filed under, or null where nothing may be remembered. */
function siteFor(url: string | undefined, incognito = false): string | null {
  if (!store.settings.memory || incognito || store.isSensitive(url)) return null;
  return siteOf(url);
}

const loading = new Map<string, Promise<SiteMap | undefined>>();

/** One read per site: concurrent callers share it, so they all mutate the same map. */
function load(site: string): Promise<SiteMap | undefined> {
  const hit = cache.get(site);
  if (hit) return Promise.resolve(hit);
  let p = loading.get(site);
  if (!p) {
    p = read(site).finally(() => loading.delete(site));
    loading.set(site, p);
  }
  return p;
}

async function read(site: string): Promise<SiteMap | undefined> {
  try {
    const got = (await chrome.storage.local.get(KEY(site)))[KEY(site)] as SiteMap | undefined;
    if (got?.v === 1 && got.pages) {
      cache.set(site, got);
      return got;
    }
  } catch {
    /* storage unavailable: behave as if nothing is known */
  }
  return undefined;
}

async function loadOrCreate(site: string): Promise<SiteMap> {
  // re-check the cache after the read: another caller may have created the map meanwhile
  const map = (await load(site)) ?? cache.get(site) ?? emptySiteMap(site, Date.now());
  cache.set(site, map);
  return map;
}

function touch(site: string): void {
  dirty.add(site);
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void flush();
  }, MEMORY_SAVE_DEBOUNCE_MS);
}

/** Write changed maps, and forget the sites used longest ago once there are too many. */
export async function flush(): Promise<void> {
  const sites = [...dirty];
  dirty.clear();
  if (!sites.length) return;
  try {
    const out: Record<string, SiteMap> = {};
    for (const s of sites) {
      const m = cache.get(s);
      if (m) out[KEY(s)] = m;
    }
    await chrome.storage.local.set(out);
    const all = await listSites();
    if (all.length > MEMORY_SITES_MAX) await Promise.all(all.slice(MEMORY_SITES_MAX).map((s) => forget(s.site)));
  } catch (e) {
    console.warn("[helm] could not save site memory", e);
  }
}

/** Every remembered site, most recently used first. */
export async function listSites(): Promise<MemorySite[]> {
  const all = await chrome.storage.local.get(null).catch(() => ({}) as Record<string, unknown>);
  const out: MemorySite[] = [];
  for (const [k, v] of Object.entries(all)) {
    if (!k.startsWith("memory:")) continue;
    const m = v as SiteMap;
    const pages = Object.values(m.pages ?? {});
    out.push({
      site: m.origin,
      at: m.at,
      pages: pages.length,
      steps: pages.reduce((n, p) => n + p.steps.length, 0),
      notes: pages.reduce((n, p) => n + p.notes.length, 0),
    });
  }
  return out.sort((a, b) => b.at - a.at);
}

/** Forget one site, or everything when no site is given. */
export async function forget(site?: string): Promise<number> {
  const keys = site ? [KEY(site)] : Object.keys(await chrome.storage.local.get(null)).filter((k) => k.startsWith("memory:"));
  if (site) {
    cache.delete(site);
    dirty.delete(site);
  } else {
    cache.clear();
    dirty.clear();
  }
  await chrome.storage.local.remove(keys);
  return keys.length;
}

export async function siteMap(site: string): Promise<SiteMap | undefined> {
  return load(site);
}

/**
 * What each tab's page said it was about to act on. A click that navigates takes its document, and
 * the action's answer, with it; the page announces its target first so the step is still known.
 */
const announced = new Map<number, { role: string; name: string }>();

export function noteAnnounced(tabId: number, target: unknown): void {
  const t = target as { role?: unknown; name?: unknown } | null;
  if (t && typeof t.role === "string" && typeof t.name === "string")
    announced.set(tabId, { role: t.role.slice(0, 40), name: t.name.slice(0, 120) });
}

/** Take (and clear) the target the tab's page last announced. */
export function takeAnnounced(tabId: number): { role: string; name: string } | undefined {
  const t = announced.get(tabId);
  announced.delete(tabId);
  return t;
}

/** An action worked: remember it on the page it started from, with where it led. */
export async function rememberStep(
  tab: { url?: string; incognito?: boolean },
  fromUrl: string | undefined,
  step: { act: StepAct; role: string; name: string },
): Promise<void> {
  const site = siteFor(fromUrl, tab.incognito);
  if (!site || !fromUrl) return;
  const map = await loadOrCreate(site);
  if (recordStep(map, fromUrl, step, tab.url, Date.now())) touch(site);
}

/**
 * Count a visit to the tab's page (once per arrival) and return what is known about it. The hints
 * are returned only the first time the tab is on that page; later results do not repeat them.
 */
export async function arrive(tabId: number, tab: { url?: string; title?: string; incognito?: boolean }): Promise<string> {
  const site = siteFor(tab.url, tab.incognito);
  const m = store.peek(tabId);
  if (!site || !tab.url || !m) return "";
  const here = `${site}${pageKey(tab.url)}`;
  if (m.memoryPage === here) return "";
  m.memoryPage = here;
  const map = await loadOrCreate(site);
  // hints go out once per page per tab, however often the agent comes back to it
  const hinted = (m.memoryHinted ??= []);
  const known = hinted.includes(here) ? "" : formatKnown(map, tab.url);
  if (known) {
    hinted.push(here);
    if (hinted.length > 60) hinted.shift();
  }
  recordVisit(map, tab.url, tab.title ?? "", Date.now());
  touch(site);
  return known;
}

/** Append what is known about the tab's page to a tool result, the first time the agent lands on it. */
export async function withMemory(tabId: number, text: string): Promise<string> {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) return text;
  const known = await arrive(tabId, tab).catch(() => "");
  return known ? `${text}\n\n${known}` : text;
}

// ───────── the browser_memory tool ─────────

function need(url: string | undefined): { site: string; url: string } {
  const site = siteOf(url);
  if (!site || !url) throw new HelmError("UNSUPPORTED", "Site memory only covers http(s) pages.", "Open a website first, or pass site.");
  if (!store.settings.memory)
    throw new HelmError("UNSUPPORTED", "Site memory is turned off.", "The user can turn it on in the Helm panel under Settings.");
  if (store.isSensitive(url)) throw new HelmError("DENIED", "Nothing is remembered for sites on the user's sensitive list.");
  return { site, url };
}

/** Accepts "example.com", "https://example.com" or a full URL. */
export function siteUrl(site: string): string {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(site) ? site : `https://${site}`;
}

export async function showMemory(url: string | undefined): Promise<string> {
  const { site } = need(url);
  const map = await load(site);
  return map ? formatMap(map) : `Nothing remembered for ${site} yet. Helm records what works as you act on the site.`;
}

export async function noteMemory(url: string | undefined, text: string, page?: string): Promise<string> {
  const { site, url: u } = need(url);
  const map = await loadOrCreate(site);
  const key = page ? pageKey(new URL(page, site).href) : pageKey(u);
  const added = addNote(map, key, text, Date.now());
  if (added) touch(site);
  return added ? `Saved a note for ${site}${key}.` : `That note is already saved for ${site}${key}.`;
}

export async function routeMemory(url: string | undefined, to: string): Promise<string> {
  const { site, url: u } = need(url);
  const map = await load(site);
  if (!map) return `Nothing remembered for ${site} yet, so no route is known.`;
  const from = pageKey(u);
  const targets = matchPages(map, to);
  if (!targets.length)
    return `No remembered page of ${site} matches "${to}". Known pages: ${Object.keys(map.pages).slice(0, 30).join(", ")}`;
  let best: { key: string; legs: NonNullable<ReturnType<typeof findRoute>> } | null = null;
  for (const key of targets) {
    const legs = findRoute(map, from, key);
    if (legs && (!best || legs.length < best.legs.length)) best = { key, legs };
  }
  if (!best)
    return `No known route from ${from} to ${targets.slice(0, 5).join(" or ")}. Try browser_navigate with the path, or explore: what works gets remembered.`;
  return formatRoute(best.legs, best.key);
}
