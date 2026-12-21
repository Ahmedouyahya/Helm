import {
  addNote,
  dropPage,
  emptySiteMap,
  findRoute,
  formatKnown,
  formatMap,
  formatRoute,
  HelmError,
  MEMORY_LIMITS,
  matchPages,
  missStep,
  pageKey,
  pageUrl,
  type RouteLeg,
  recordOutline,
  recordStep,
  recordVisit,
  type SiteMap,
  type StepAct,
  searchMap,
  toErrorShape,
} from "@helm/shared";
import type { MemorySite } from "../../common/types.ts";
import type { Target as Acted } from "../../content/dom.ts";
import { MEMORY_SAVE_DEBOUNCE_MS, MEMORY_SITES_MAX } from "../core/config.ts";
import { siteOf, store } from "../core/store.ts";
import { send } from "./page.ts";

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

/** The user takes something out of a site's map, or adds a note to it, in the panel. */
export async function editMemory(
  site: string,
  e: { page: string; remove?: boolean; dropStep?: { act: string; role: string; name: string }; dropNote?: string; addNote?: string },
): Promise<void> {
  const map = await load(site);
  const p = map?.pages[e.page];
  if (!map || !p) return;
  if (e.dropStep) {
    const d = e.dropStep;
    p.steps = p.steps.filter((s) => !(s.act === d.act && s.role === d.role && s.name === d.name));
  }
  if (e.dropNote !== undefined) p.notes = p.notes.filter((n) => n !== e.dropNote);
  if (e.addNote) addNote(map, e.page, e.addNote, Date.now());
  if (e.remove) {
    p.notes = [];
    dropPage(map, e.page);
  }
  touch(site);
}

/**
 * What each tab's page said it was about to act on. A click that navigates takes its document, and
 * the action's answer, with it; the page announces its target first so the step is still known.
 */
const announced = new Map<number, Acted>();

export function noteAnnounced(tabId: number, target: unknown): void {
  const t = target as Partial<Record<keyof Acted, unknown>> | null;
  if (!t || typeof t.role !== "string" || typeof t.name !== "string") return;
  const more: Partial<Acted> = {};
  for (const k of ["label", "near", "selector"] as const) if (typeof t[k] === "string") more[k] = (t[k] as string).slice(0, 300);
  announced.set(tabId, { role: t.role.slice(0, 40), name: t.name.slice(0, 120), ...more });
}

/** Take (and clear) the target the tab's page last announced. */
export function takeAnnounced(tabId: number): Acted | undefined {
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

/** What was remembered of a page by this name is not there: after a second miss it is forgotten. */
export async function forgetMiss(tab: { url?: string; incognito?: boolean }, label: unknown): Promise<void> {
  const site = typeof label === "string" ? siteFor(tab.url, tab.incognito) : null;
  if (!site || !tab.url) return;
  const map = await load(site);
  if (map && missStep(map, tab.url, label as string)) touch(site);
}

/** Look at a page the agent arrived on for its menu and fields, on the side: no call waits for it. */
async function learn(tabId: number, site: string, url: string): Promise<void> {
  const o = await send(tabId, 0, "outline", {}, OUTLINE_MS);
  // the tab may be somewhere else by now
  if (pageKey(o.url) !== pageKey(url) || siteFor(o.url) !== site) return;
  const map = await loadOrCreate(site);
  if (o.status === 404 || o.status === 410) dropPage(map, pageKey(url));
  else {
    recordOutline(map, url, o, Date.now());
    // many apps set the title after the page came
    const p = map.pages[pageKey(url)];
    if (p && o.title) p.title = o.title.slice(0, MEMORY_LIMITS.titleChars);
  }
  touch(site);
}
const OUTLINE_MS = 3000;

/**
 * Count a visit to the tab's page (once per arrival) and return what is known about it. The hints
 * are returned only the first time the tab is on that page; later results do not repeat them.
 */
export async function arrive(tabId: number, tab: { url?: string; title?: string; incognito?: boolean }, shown?: string): Promise<string> {
  const site = siteFor(tab.url, tab.incognito);
  const m = store.peek(tabId);
  if (!site || !tab.url || !m) return "";
  const here = `${site}${pageKey(tab.url)}`;
  if (m.memoryPage === here) return "";
  m.memoryPage = here;
  const map = await loadOrCreate(site);
  // hints go out once per page per tab, however often the agent comes back to it
  const hinted = (m.memoryHinted ??= []);
  const known = hinted.includes(here) ? "" : formatKnown(map, tab.url, undefined, shown);
  if (known) {
    hinted.push(here);
    if (hinted.length > 60) hinted.shift();
  }
  recordVisit(map, tab.url, tab.title ?? "", Date.now());
  touch(site);
  void learn(tabId, site, tab.url).catch(() => {});
  return known;
}

/** Append what is known about the tab's page to a tool result, the first time the agent lands on it. */
export async function withMemory(tabId: number, text: string): Promise<string> {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) return text;
  // with the whole page in the result, a hint can name the control it is about, and stale ones stay out
  const shown = /^URL: /m.test(text) && !/\n… /.test(text) ? text : undefined;
  const known = await arrive(tabId, tab, shown).catch(() => "");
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

interface Way {
  site: string;
  /** the page to reach */
  key: string;
  /** its own address, when it has one */
  url: string | null;
  /** the steps from the current page, when known */
  legs: RouteLeg[] | null;
}

/** Which remembered page `to` means, and the ways to it from `url`. */
async function wayTo(url: string | undefined, to: string): Promise<Way> {
  const { site, url: u } = need(url);
  const map = await load(site);
  if (!map) throw new HelmError("ELEMENT_NOT_FOUND", `Nothing remembered for ${site} yet, so no route is known.`);
  const from = pageKey(u);
  const targets = matchPages(map, to);
  if (!targets.length) {
    const near = searchMap(map, to).slice(0, 5);
    throw new HelmError(
      "ELEMENT_NOT_FOUND",
      `No remembered page of ${site} matches "${to}".`,
      near.length
        ? `Closest: ${near.map((h) => `${h.key} (${h.what})`).join("; ")}`
        : `Known pages: ${Object.keys(map.pages).slice(0, 30).join(", ")}`,
    );
  }
  const ways = targets.slice(0, 20).map((key) => ({ key, legs: findRoute(map, from, key), url: pageUrl(map, key) }));
  // a page with an address is one call away; then the shortest walk
  const cost = (w: (typeof ways)[number]) => (w.url ? 1 : w.legs ? 1 + w.legs.length : 99);
  const best = ways.sort((a, b) => cost(a) - cost(b))[0] as (typeof ways)[number];
  if (!best.url && !best.legs)
    throw new HelmError(
      "ELEMENT_NOT_FOUND",
      `No known route from ${from} to ${targets.slice(0, 5).join(" or ")}.`,
      "Try browser_navigate with the path, or explore: what works gets remembered.",
    );
  return { site, ...best };
}

export async function routeMemory(url: string | undefined, to: string): Promise<string> {
  const w = await wayTo(url, to);
  return w.legs
    ? formatRoute(w.legs, w.key, w.url)
    : `${w.key} has an address of its own: browser_memory {action:"go", to:${JSON.stringify(w.key)}} opens it.`;
}

/** Go to a remembered page: by its address, or along the steps that led there before. Every step is a call of its own. */
export async function goMemory(
  url: string | undefined,
  to: string,
  run: (tool: string, args: Record<string, unknown>) => Promise<{ text: string }>,
): Promise<string> {
  const w = await wayTo(url, to);
  if (w.legs && !w.legs.length) return `You are already on ${w.key}.\n${(await run("browser_snapshot", {})).text}`;
  if (w.url) return `Went to ${w.key} by its address.\n${(await run("browser_navigate", { url: w.url })).text}`;
  const legs = w.legs as RouteLeg[];
  let last = "";
  for (const [i, { from, step }] of legs.entries()) {
    if (step.act !== "click")
      throw new HelmError(
        "UNSUPPORTED",
        `Step ${i + 1} of the route to ${w.key} is not a click: ${step.act} ${step.role} "${step.name}" on ${from}.`,
        i ? "The steps before it are done. Do this one yourself, then go on." : "Do it yourself, then call this again.",
      );
    try {
      last = (await run("browser_click", { label: step.name, snapshot: i === legs.length - 1 })).text;
    } catch (e) {
      const shape = toErrorShape(e);
      throw new HelmError(
        shape.code,
        `Step ${i + 1} of ${legs.length} to ${w.key} failed (click "${step.name}" on ${from}): ${shape.message}`,
        shape.hint,
      );
    }
  }
  return `Went to ${w.key} in ${legs.length} step${legs.length === 1 ? "" : "s"}.\n${last}`;
}

/** Look for something in everything remembered: this site first, then the others. */
export async function findMemory(url: string | undefined, query: string): Promise<string> {
  if (!store.settings.memory) need(url);
  const here = siteOf(url);
  const sites = [...(here ? [here] : []), ...(await listSites()).map((s) => s.site).filter((s) => s !== here)];
  const hits: { site: string; key: string; what: string; score: number }[] = [];
  for (const site of sites) {
    if (store.isSensitive(site)) continue;
    const map = await load(site);
    if (map) for (const h of searchMap(map, query)) hits.push({ site, ...h, score: h.score + (site === here ? 1 : 0) });
  }
  if (!hits.length) return `Nothing remembered mentions "${query}".`;
  hits.sort((a, b) => b.score - a.score);
  const lines = hits.slice(0, 12).map((h) => `- ${h.site === here ? "" : h.site}${h.key}: ${h.what}`);
  if (hits.length > 12) lines.push(`- … ${hits.length - 12} more; ask for something narrower`);
  return `Remembered for "${query}" (hints from earlier visits):\n${lines.join("\n")}`;
}
