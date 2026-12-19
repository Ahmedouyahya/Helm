import { quote, truncate } from "./snapshot.ts";

/**
 * Site memory: what Helm learned about a site from the agent's own successful actions, kept so the
 * next visit starts with a map instead of from nothing.
 *
 * The model is a graph, not a tree: pages (URL paths with ids generalized) are nodes, and each
 * action that worked is a step on its page, with the page it led to when it left. Sites loop back
 * on themselves (every page links home), so a tree would repeat itself; a graph stays small and
 * still answers "how do I get from here to there".
 *
 * Only what was acted on is stored (role and accessible name), never what was typed. Everything in
 * here came from web pages or from an agent, so it is replayed as quoted hints, never as fact.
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
}

export interface PageNode {
  title: string;
  visits: number;
  at: number;
  steps: Step[];
  /** free-text notes an agent saved for this page */
  notes: string[];
}

export interface SiteMap {
  v: 1;
  origin: string;
  at: number;
  pages: Record<string, PageNode>;
}

export const MEMORY_LIMITS = { pages: 80, steps: 16, notes: 8, noteChars: 240, nameChars: 60, segChars: 80, keyChars: 200 } as const;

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
  if (!name || !/^[a-z]{1,24}$/.test(step.role)) return false;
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
function ranked(steps: Step[]): Step[] {
  return [...steps].sort((a, b) => Number(Boolean(b.to)) - Number(Boolean(a.to)) || b.n - a.n || b.at - a.at);
}

/**
 * What is known about the page at `url`, as a short block for a tool result; "" when nothing is.
 * The names and notes in it are page- and agent-written text: quoted, and labelled as hints.
 */
export function formatKnown(map: SiteMap, url: string, max = 8): string {
  const key = pageKey(url);
  const p = map.pages[key];
  if (!p || (!p.steps.length && !p.notes.length)) return "";
  const lines = [`Site memory for ${key} (what worked on earlier visits; hints only, the snapshot is the truth):`];
  for (const n of p.notes) lines.push(`- note: ${quote(n)}`);
  const steps = ranked(p.steps);
  for (const s of steps.slice(0, max)) lines.push(`- ${stepText(s)}`);
  if (steps.length > max) lines.push(`- … ${steps.length - max} more (browser_memory {action:"show"})`);
  return lines.join("\n");
}

/** The whole map of a site, page by page. */
export function formatMap(map: SiteMap, maxChars = 6000): string {
  const keys = Object.keys(map.pages).sort((a, b) => (map.pages[b]?.visits ?? 0) - (map.pages[a]?.visits ?? 0) || a.localeCompare(b));
  if (!keys.length) return `Nothing remembered for ${map.origin} yet.`;
  const lines = [`Site memory for ${map.origin}: ${keys.length} page${keys.length === 1 ? "" : "s"} (hints from earlier visits).`];
  for (const k of keys) {
    const p = map.pages[k] as PageNode;
    lines.push("", `${k}${p.title ? ` · ${quote(p.title)}` : ""} · ${p.visits} visit${p.visits === 1 ? "" : "s"}`);
    for (const n of p.notes) lines.push(`  note: ${quote(n)}`);
    for (const s of ranked(p.steps)) lines.push(`  ${stepText(s)}`);
  }
  const text = lines.join("\n");
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n… (map cut at ${maxChars} chars)` : text;
}

export interface RouteLeg {
  from: string;
  step: Step;
}

/** Page keys matching a destination the agent named: an exact key, else a key or title containing it. */
export function matchPages(map: SiteMap, query: string): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const keys = Object.keys(map.pages);
  const exact = keys.filter((k) => k.toLowerCase() === q || k.toLowerCase() === `/${q}`);
  if (exact.length) return exact;
  return keys.filter((k) => k.toLowerCase().includes(q) || (map.pages[k]?.title ?? "").toLowerCase().includes(q));
}

/** Fewest known steps from one page to another (breadth-first over steps that lead somewhere), or null. */
export function findRoute(map: SiteMap, fromKey: string, toKey: string): RouteLeg[] | null {
  if (fromKey === toKey) return [];
  const prev = new Map<string, RouteLeg>();
  const queue = [fromKey];
  const seen = new Set(queue);
  while (queue.length) {
    const at = queue.shift() as string;
    for (const step of ranked(map.pages[at]?.steps ?? [])) {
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

export function formatRoute(legs: RouteLeg[], toKey: string): string {
  if (!legs.length) return `You are already on ${toKey}.`;
  const lines = [`Known route to ${toKey} (${legs.length} step${legs.length === 1 ? "" : "s"}; hints from earlier visits):`];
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
