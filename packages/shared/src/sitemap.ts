import { quote, truncate } from "./snapshot.ts";
import { isRiskyLabel } from "./text.ts";

/**
 * Site memory: what Helm learned about a site from the agent's own successful actions, kept so the
 * next visit starts with a map instead of from nothing.
 *
 * The model is a graph, not a tree: pages (URL paths with ids generalized) are nodes, and each
 * action that worked is a step on its page, with the page it led to when it left. Sites loop back
 * on themselves (every page links home), so a tree would repeat itself; a graph stays small and
 * still answers "how do I get from here to there".
 *
 * Besides the agent's steps the map knows the site's own menu and what each page's form asks for, read
 * once per visit, so one look at a site is enough to find the way to most of it.
 *
 * Only names are stored (of what was acted on, of menu entries, of fields), never what was typed. Everything
 * in here came from web pages or from an agent, so it is replayed as quoted hints, never as fact, and what
 * is no longer on a page drops out again.
 */

export type StepAct = "click" | "type" | "select" | "press";

/** One action that worked on a page. */
export interface Step {
  act: StepAct;
  /** role of the element ("key" for a key press) */
  role: string;
  /** accessible name of the element (the key for a key press) */
  name: string;
  /** key of the page the action led to, when it left the page */
  to?: string;
  /** times seen */
  n: number;
  /** last seen */
  at: number;
  /** times in a row it was looked for and not there */
  miss?: number;
}

/** An entry of the site's own menu. */
export interface MenuLink {
  name: string;
  to: string;
}

export interface PageNode {
  title: string;
  visits: number;
  at: number;
  steps: Step[];
  /** free-text notes an agent saved for this page */
  notes: string[];
  /** names of the form fields on the page */
  fields?: string[];
}

export interface SiteMap {
  v: 1;
  origin: string;
  at: number;
  pages: Record<string, PageNode>;
  /** links in the site's navigation, as last seen */
  menu?: MenuLink[];
}

export const MEMORY_LIMITS = {
  pages: 80,
  steps: 16,
  notes: 8,
  noteChars: 240,
  nameChars: 60,
  menu: 24,
  fields: 12,
  missMax: 2,
  titleChars: 80,
  segChars: 80,
  keyChars: 200,
} as const;

export function emptySiteMap(origin: string, now: number): SiteMap {
  return { v: 1, origin, at: now, pages: {} };
}

const ID_SEGMENT = [
  /^\d+$/, // 12345
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, // uuid
  /^[0-9a-f]{16,}$/i, // long hex
  /^(?=.*\d)[\w-]{20,}$/, // long opaque token with digits
];

/**
 * The page a URL belongs to: its path with id-like segments replaced by ":id" (so /orders/41 and
 * /orders/42 are one page), plus a hash route when the site routes by hash. The query is dropped.
 */
export function pageKey(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "/";
  }
  const norm = (path: string) =>
    path
      .split("/")
      .filter(Boolean)
      .map((seg) => (ID_SEGMENT.some((re) => re.test(seg)) || seg.length > MEMORY_LIMITS.segChars ? ":id" : seg))
      .join("/");
  let key = `/${norm(u.pathname)}`;
  const hashRoute = /^#!?\/(.*)$/.exec(u.hash);
  if (hashRoute) key += `#/${norm((hashRoute[1] ?? "").split("?")[0] ?? "")}`;
  return key.length > MEMORY_LIMITS.keyChars ? key.slice(0, MEMORY_LIMITS.keyChars) : key;
}

/** The address of a remembered page, or null when its path stands for many (an :id) or was cut. */
export function pageUrl(map: SiteMap, key: string): string | null {
  return key.includes(":id") || key.length >= MEMORY_LIMITS.keyChars ? null : `${map.origin}${key}`;
}

function page(map: SiteMap, key: string, now: number): PageNode {
  let p = map.pages[key];
  if (!p) {
    p = { title: "", visits: 0, at: now, steps: [], notes: [] };
    map.pages[key] = p;
    const keys = Object.keys(map.pages);
    if (keys.length > MEMORY_LIMITS.pages) {
      // forget the page seen longest ago (never the one just added)
      const oldest = keys.filter((k) => k !== key).sort((a, b) => (map.pages[a]?.at ?? 0) - (map.pages[b]?.at ?? 0))[0];
      if (oldest) delete map.pages[oldest];
    }
  }
  return p;
}

export function recordVisit(map: SiteMap, url: string, title: string, now: number): void {
  const p = page(map, pageKey(url), now);
  p.visits++;
  p.at = now;
  if (title) p.title = truncate(title, MEMORY_LIMITS.nameChars);
  map.at = now;
}

/**
 * Remember an action that worked on `fromUrl`. `toUrl` is where the tab was afterwards; a step
 * that stayed on the same page has no destination. Returns false for steps not worth keeping.
 */
export function recordStep(
  map: SiteMap,
  fromUrl: string,
  step: { act: StepAct; role: string; name: string },
  toUrl: string | undefined,
  now: number,
): boolean {
  const name = truncate(step.name.replace(/\s+/g, " ").trim(), MEMORY_LIMITS.nameChars);
  // the role comes from the page's markup: keep it only if it looks like a role
  if (!name || !/^[a-z]{1,24}$/.test(step.role) || !repeatable({ name })) return false;
  const from = pageKey(fromUrl);
  const dest = toUrl && sameOrigin(fromUrl, toUrl) ? pageKey(toUrl) : undefined;
  const to = dest && dest !== from ? dest : undefined;
  // a key press only matters as a way to get somewhere
  if (step.act === "press" && !to) return false;
  const p = page(map, from, now);
  const known = p.steps.find((s) => s.act === step.act && s.role === step.role && s.name === name);
  if (known) {
    known.n++;
    known.at = now;
    delete known.miss;
    if (to) known.to = to;
  } else {
    p.steps.push({ act: step.act, role: step.role, name, ...(to ? { to } : {}), n: 1, at: now });
    if (p.steps.length > MEMORY_LIMITS.steps) {
      // drop the least valuable step: ones that lead nowhere first, then the least used, then the oldest
      const worst = [...p.steps].sort((a, b) => Number(Boolean(a.to)) - Number(Boolean(b.to)) || a.n - b.n || a.at - b.at)[0];
      if (worst) p.steps.splice(p.steps.indexOf(worst), 1);
    }
  }
  p.at = now;
  // the destination is a page of the site too, even before the agent does anything there
  if (to) page(map, to, now);
  map.at = now;
  return true;
}

/** What a look at a page taught about it and the site: its fields, and the menu it shows. Links go in by address. */
export function recordOutline(
  map: SiteMap,
  url: string,
  o: { fields?: string[]; menu?: { name: string; url: string }[] },
  now: number,
): void {
  const tidy = (n: string) => truncate(n.replace(/\s+/g, " ").trim(), MEMORY_LIMITS.nameChars);
  const p = page(map, pageKey(url), now);
  if (o.fields) {
    const fields = [...new Set(o.fields.map(tidy).filter(Boolean))].slice(0, MEMORY_LIMITS.fields);
    if (fields.length) p.fields = fields;
    else delete p.fields;
  }
  const menu = new Map<string, MenuLink>();
  for (const l of o.menu ?? []) {
    const name = tidy(l.name);
    if (!name || !sameOrigin(map.origin, l.url)) continue;
    const to = pageKey(l.url);
    // an entry for one item of many (a recent document, a person) is not part of the site's structure
    if (!to.includes(":id") && !menu.has(to)) menu.set(to, { name, to });
  }
  // a page without a menu (a login, a print view) says nothing about the site's
  if (menu.size >= 2) map.menu = [...menu.values()].slice(0, MEMORY_LIMITS.menu);
  map.at = now;
}

/** The server says a page does not exist: forget it and the steps that lead there. Notes keep it. */
export function dropPage(map: SiteMap, key: string): void {
  if (map.pages[key]?.notes.length) return;
  delete map.pages[key];
  for (const p of Object.values(map.pages)) p.steps = p.steps.filter((s) => s.to !== key);
  if (map.menu) map.menu = map.menu.filter((l) => l.to !== key);
}

/** Something remembered was looked for and not found. Twice in a row, and it is forgotten. Returns true when the map changed. */
export function missStep(map: SiteMap, url: string, name: string): boolean {
  const p = map.pages[pageKey(url)];
  const s = p?.steps.find((x) => x.name.toLowerCase() === name.trim().toLowerCase());
  if (!p || !s) return false;
  s.miss = (s.miss ?? 0) + 1;
  if (s.miss >= MEMORY_LIMITS.missMax) p.steps.splice(p.steps.indexOf(s), 1);
  return true;
}

/** Save a note for a page. Returns false when the same note is already there. */
export function addNote(map: SiteMap, key: string, note: string, now: number): boolean {
  const text = truncate(note.replace(/\s+/g, " ").trim(), MEMORY_LIMITS.noteChars);
  if (!text) return false;
  const p = page(map, key, now);
  if (p.notes.includes(text)) return false;
  p.notes.push(text);
  if (p.notes.length > MEMORY_LIMITS.notes) p.notes.shift();
  map.at = now;
  return true;
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

function stepText(s: Step): string {
  const what = s.act === "press" ? `press ${s.name}` : `${s.act} ${s.role} ${quote(s.name)}`;
  return `${what}${s.to ? ` → ${s.to}` : ""}${s.n > 1 ? ` (${s.n}×)` : ""}`;
}

/** Steps in the order worth showing: ones that lead somewhere first, then by use. */
/**
 * A step that sends, spends or destroys is never suggested as "what worked": an agent that follows the hint would
 * do it again. Older maps may hold one, so this is asked when a map is read as well as when it is written.
 */
const SENDS =
  /(?<![\p{L}\p{M}])(?:send|submit|post|publish|confirm|remove|envoyer|publier|confirmer|enviar|publicar|confirmar|senden|absenden|invia|(?:ال)?(?:إرسال|نشر|تأكيد)|أرسل|انشر)(?![\p{L}\p{M}])/iu;
const repeatable = (s: { name: string }) => !isRiskyLabel(s.name) && !SENDS.test(s.name.normalize("NFC"));

function ranked(steps: Step[]): Step[] {
  return steps.filter(repeatable).sort((a, b) => Number(Boolean(b.to)) - Number(Boolean(a.to)) || b.n - a.n || b.at - a.at);
}

/** Refs of the controls listed in a snapshot, by role and name as the snapshot prints them. */
function refsIn(snapshot: string): Map<string, string> {
  const refs = new Map<string, string>();
  for (const m of snapshot.matchAll(/^\s*\[(e\d+(?:@\d+)?)\] ([a-z-]+) "((?:[^"\\]|\\.)*)"/gm)) {
    const key = `${m[2]} ${m[3]}`;
    if (!refs.has(key)) refs.set(key, m[1] as string);
  }
  return refs;
}

function refOf(refs: Map<string, string>, s: Step): string | undefined {
  const name = quote(s.name).slice(1, -1);
  const exact = refs.get(`${s.role} ${name}`);
  if (exact || !name.endsWith("…")) return exact;
  const start = `${s.role} ${name.slice(0, -1)}`;
  for (const [k, ref] of refs) if (k.startsWith(start)) return ref;
  return undefined;
}

/**
 * What is known about the page at `url`, as a short block for a tool result; "" when nothing is.
 * With the page's `snapshot`, only steps whose control is there now are given, each with its ref.
 * The names and notes in it are page- and agent-written text: quoted, and labelled as hints.
 */
export function formatKnown(map: SiteMap, url: string, max = 8, snapshot?: string): string {
  const key = pageKey(url);
  const p = map.pages[key];
  if (!p || (!p.steps.length && !p.notes.length)) return "";
  const refs = snapshot === undefined ? null : refsIn(snapshot);
  const there = p.steps.filter((s) => repeatable(s) && (!refs || s.act === "press" || refOf(refs, s)));
  if (!there.length && !p.notes.length) return "";
  const lines = [`Site memory for ${key} (what worked on earlier visits; hints only, the snapshot is the truth):`];
  for (const n of p.notes) lines.push(`- note: ${quote(n)}`);
  const best = new Set(ranked(there).slice(0, max));
  // in the order they were first done: a form reads as fields, then its button
  for (const s of there) {
    const ref = refs ? refOf(refs, s) : undefined;
    if (best.has(s)) lines.push(`- ${stepText(s)}${ref ? ` [${ref}]` : ""}`);
  }
  if (there.length > max) lines.push(`- … ${there.length - max} more (browser_memory {action:"show"})`);
  return lines.join("\n");
}

/** A page's place in the site: how deep it is, and what leads there from the page above it. */
export interface OutlineItem {
  key: string;
  depth: number;
  via?: Step;
  /** reached from the site's menu, so from every page */
  menu?: string;
}

/**
 * The site as a tree: the pages below the one they were first reached from, starting at the home page. A
 * graph has no top, so each page appears once, at its shortest distance.
 */
export function siteOutline(map: SiteMap): OutlineItem[] {
  const keys = Object.keys(map.pages);
  const visits = (k: string) => map.pages[k]?.visits ?? 0;
  const order = [...keys].sort((a, b) => Number(b === "/") - Number(a === "/") || visits(b) - visits(a) || a.localeCompare(b));
  const menu = new Map((map.menu ?? []).map((l) => [l.to, l.name]));
  const parent = new Map<string, { from: string; via: Step }>();
  const seen = new Set<string>();
  const roots: string[] = [];
  for (const root of order) {
    if (seen.has(root)) continue;
    // a page that only shows up as somebody's destination waits for the page that leads to it
    if (roots.length && order.some((k) => k !== root && !seen.has(k) && map.pages[k]?.steps.some((s) => s.to === root)) && !visits(root))
      continue;
    roots.push(root);
    seen.add(root);
    const queue = [root];
    while (queue.length) {
      const at = queue.shift() as string;
      for (const via of ranked(map.pages[at]?.steps ?? [])) {
        if (!via.to || seen.has(via.to) || !map.pages[via.to]) continue;
        seen.add(via.to);
        parent.set(via.to, { from: at, via });
        queue.push(via.to);
      }
    }
  }
  for (const k of order) if (!seen.has(k)) roots.push(k);
  const out: OutlineItem[] = [];
  const add = (key: string, depth: number) => {
    const p = parent.get(key);
    const m = menu.get(key);
    out.push({ key, depth, ...(p ? { via: p.via } : {}), ...(m ? { menu: m } : {}) });
    for (const k of order) if (parent.get(k)?.from === key) add(k, depth + 1);
  };
  for (const r of roots) add(r, 0);
  return out;
}

/** The whole map of a site: its menu, then its pages as a tree, each under the page that leads to it. */
export function formatMap(map: SiteMap, maxChars = 6000): string {
  const items = siteOutline(map);
  if (!items.length) return `Nothing remembered for ${map.origin} yet.`;
  const lines = [`Site memory for ${map.origin}: ${items.length} page${items.length === 1 ? "" : "s"} (hints from earlier visits).`];
  if (map.menu?.length) lines.push(`Menu: ${map.menu.map((l) => `${quote(l.name)} → ${l.to}`).join(", ")}`);
  for (const { key, depth, via } of items) {
    const p = map.pages[key] as PageNode;
    const pad = "  ".repeat(Math.min(depth, 5));
    lines.push("", `${pad}${key}${p.title ? ` · ${quote(p.title)}` : ""} · ${p.visits} visit${p.visits === 1 ? "" : "s"}`);
    if (via) lines.push(`${pad}  reached by: ${stepText({ ...via, to: undefined, n: 1 })}`);
    for (const n of p.notes) lines.push(`${pad}  note: ${quote(n)}`);
    if (p.fields?.length) lines.push(`${pad}  form: ${p.fields.map(quote).join(", ")}`);
    for (const s of ranked(p.steps)) lines.push(`${pad}  ${stepText(s)}`);
  }
  const text = lines.join("\n");
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n… (map cut at ${maxChars} chars)` : text;
}

/** Where in a map something is called or noted `query`: pages, steps, fields, menu entries, notes. Best first. */
export function searchMap(map: SiteMap, query: string): { key: string; what: string; score: number }[] {
  const words = query.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  if (!words.length) return [];
  const hits: { key: string; what: string; score: number }[] = [];
  const look = (key: string, text: string, what: string, weight: number) => {
    const t = text.toLowerCase();
    const found = words.filter((w) => t.includes(w)).length;
    if (found) hits.push({ key, what, score: (found / words.length) * weight });
  };
  for (const [key, p] of Object.entries(map.pages)) {
    look(key, `${key} ${p.title}`, p.title ? quote(p.title) : "page", 3);
    for (const n of p.notes) look(key, n, `note: ${quote(n)}`, 3);
    for (const s of p.steps) look(key, s.name, stepText(s), 2);
    if (p.fields?.length) look(key, p.fields.join(" "), `form: ${p.fields.map(quote).join(", ")}`, 1.5);
  }
  for (const l of map.menu ?? []) if (!map.pages[l.to]) look(l.to, `${l.name} ${l.to}`, `menu entry ${quote(l.name)}`, 2.5);
  return hits.sort((a, b) => b.score - a.score);
}

export interface RouteLeg {
  from: string;
  step: Step;
}

/** Page keys matching a destination the agent named: an exact key, else a key or title containing it. */
export function matchPages(map: SiteMap, query: string): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const menu = new Map((map.menu ?? []).map((l) => [l.to, l.name]));
  const keys = [...new Set([...Object.keys(map.pages), ...menu.keys()])];
  const exact = keys.filter((k) => k.toLowerCase() === q || k.toLowerCase() === `/${q}`);
  if (exact.length) return exact;
  const named = keys.filter((k) => menu.get(k)?.toLowerCase() === q || map.pages[k]?.title.toLowerCase() === q);
  if (named.length) return named;
  return keys.filter((k) => `${k}\n${map.pages[k]?.title ?? ""}\n${menu.get(k) ?? ""}`.toLowerCase().includes(q));
}

/** Fewest known steps from one page to another (breadth-first over steps that lead somewhere), or null. */
export function findRoute(map: SiteMap, fromKey: string, toKey: string): RouteLeg[] | null {
  if (fromKey === toKey) return [];
  const prev = new Map<string, RouteLeg>();
  const queue = [fromKey];
  const seen = new Set(queue);
  while (queue.length) {
    const at = queue.shift() as string;
    // the menu is on every page, so its entries are one step from anywhere; steps that worked before go first
    const menu = (map.menu ?? []).map((l): Step => ({ act: "click", role: "link", name: l.name, to: l.to, n: 1, at: 0 }));
    for (const step of [...ranked(map.pages[at]?.steps ?? []), ...menu]) {
      if (!step.to || seen.has(step.to)) continue;
      seen.add(step.to);
      prev.set(step.to, { from: at, step });
      if (step.to === toKey) {
        const legs: RouteLeg[] = [];
        for (let k = toKey; k !== fromKey; ) {
          const leg = prev.get(k) as RouteLeg;
          legs.unshift(leg);
          k = leg.from;
        }
        return legs;
      }
      queue.push(step.to);
    }
  }
  return null;
}

export function formatRoute(legs: RouteLeg[], toKey: string, url?: string | null): string {
  if (!legs.length) return `You are already on ${toKey}.`;
  const lines = [`Known route to ${toKey} (${legs.length} step${legs.length === 1 ? "" : "s"}; hints from earlier visits):`];
  if (url)
    lines.unshift(`${toKey} has an address of its own: browser_memory {action:"go", to:${JSON.stringify(toKey)}} opens it in one call.`);
  legs.forEach((l, i) => {
    lines.push(`${i + 1}. on ${l.from}: ${stepText({ ...l.step, n: 1 })}`);
  });
  const batchable = legs.every((l) => l.step.act === "click");
  if (batchable)
    lines.push(
      "",
      `As one call: browser_batch {steps: ${JSON.stringify(legs.map((l) => ({ tool: "browser_click", args: { label: l.step.name } })))}}`,
    );
  return lines.join("\n");
}
