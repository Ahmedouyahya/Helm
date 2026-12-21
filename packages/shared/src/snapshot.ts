import { SNAPSHOT_CAP } from "./constants.ts";

export type SnapshotMode = "interactive" | "full";

/** One line of a snapshot. Elements with a ref are actionable. */
export interface SnapNode {
  ref?: string;
  role: string;
  name: string;
  /** nesting hint for full mode (0 = top) */
  depth?: number;
  attrs?: Record<string, string | number | boolean>;
}

export interface PageSnapshot {
  url: string;
  title: string;
  viewport: { width: number; height: number };
  scroll: { x: number; y: number; maxY: number };
  nodes: SnapNode[];
  /** count of candidates that were dropped by the cap */
  truncated: number;
  /** the HTTP status the page came with, when it was an error */
  status?: number;
  /** ms the content script spent building it */
  ms?: number;
  /** cross-origin/child frames the SW should append (filled in by SW) */
  frames?: FrameSnapshot[];
  /** iframes found in this document */
  iframeCount?: number;
}

export interface FrameSnapshot {
  frameId: number;
  url: string;
  nodes: SnapNode[];
  truncated: number;
}

export interface TabLine {
  id: number;
  title: string;
  active: boolean;
  owned?: boolean;
}

/** Order matters: these print in this order after the name. */
const ATTR_ORDER = [
  "type",
  "value",
  "placeholder",
  "href",
  "level",
  "checked",
  "selected",
  "expanded",
  "pressed",
  "required",
  "readonly",
  "disabled",
  "options",
];
const ATTR_RANK = new Map(ATTR_ORDER.map((k, i) => [k, i]));
/** "in" (the row or card of one of several elements of the same name) always comes last. */
const rank = (k: string) => (k === "in" ? ATTR_ORDER.length + 1 : (ATTR_RANK.get(k) ?? ATTR_ORDER.length));
const IN = / in="(?:[^"\\]|\\.)*"$/;

/**
 * Quote page-supplied text for a snapshot line. Line breaks of every kind become spaces,
 * so page content can never start a fake snapshot line.
 */
export function quote(s: string): string {
  return `"${s
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/[\r\n\u2028\u2029]/g, " ")}"`;
}

/** Bare values (hrefs, input types, heading levels) print unquoted only when they cannot be misread. */
const BARE = /^[^\s"\\]+$/;

export function formatNode(n: SnapNode): string {
  const parts: string[] = [];
  const indent = n.depth ? "  ".repeat(Math.min(n.depth, 6)) : "";
  if (n.ref) parts.push(`[${n.ref}]`);
  parts.push(n.role);
  if (n.name) parts.push(quote(n.name));
  const attrs = n.attrs ?? {};
  const keys = Object.keys(attrs).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  for (const k of keys) {
    const v = attrs[k];
    if (v === undefined || v === false || v === "") continue;
    if (v === true) parts.push(k);
    else if (typeof v === "number") parts.push(`${k}=${v}`);
    else if ((k === "href" || k === "type" || k === "level") && BARE.test(v)) parts.push(`${k}=${v}`);
    else parts.push(`${k}=${quote(v)}`);
  }
  return indent + parts.join(" ");
}

export function formatTabs(tabs: TabLine[]): string {
  if (!tabs.length) return "Tabs: (none)";
  return `Tabs: ${tabs.map((t) => `[${t.id}] ${truncate(t.title || "(untitled)", 40)}${t.active ? " (active)" : ""}`).join(" · ")}`;
}

/** Cut to at most `max` characters, ending with an ellipsis when cut. */
export function truncate(s: string, max: number): string {
  if (max <= 0) return "";
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

export interface FormatOptions {
  tabs?: TabLine[];
  tabId?: number;
  /** omit the header (used for compact post-action snapshots of the same page) */
  header?: boolean;
}

export function formatSnapshot(s: PageSnapshot, opts: FormatOptions = {}): string {
  const lines: string[] = [];
  if (opts.header !== false) {
    lines.push(`URL: ${s.url}`);
    lines.push(`Title: ${s.title || "(untitled)"}`);
    if (s.status) lines.push(`Status: HTTP ${s.status} (the server answered with an error page)`);
    lines.push(`Viewport: ${s.viewport.width}×${s.viewport.height} · scroll ${Math.round(s.scroll.y)}/${Math.round(s.scroll.maxY)}`);
    if (opts.tabs) lines.push(formatTabs(opts.tabs));
    lines.push("");
  }
  if (!s.nodes.length && !s.frames?.length) lines.push('(no interactive elements found - try mode:"full" or browser_read)');
  for (const n of s.nodes) lines.push(formatNode(n));
  if (s.truncated > 0)
    lines.push(
      `… ${s.truncated} more elements not shown (cap ${SNAPSHOT_CAP}). Use browser_find, scroll, or browser_snapshot with a ref scope.`,
    );
  for (const f of s.frames ?? []) {
    lines.push("");
    lines.push(`--- frame ${f.frameId} · ${f.url} (refs end with @${f.frameId}) ---`);
    if (!f.nodes.length) lines.push("(no interactive elements)");
    for (const n of f.nodes) lines.push(formatNode(n));
    if (f.truncated > 0) lines.push(`… ${f.truncated} more elements in this frame`);
  }
  return lines.join("\n");
}

/** Split "e12@7" into ref + frameId. Plain refs live in the top frame (0). */
export function parseRef(ref: string): { ref: string; frameId: number } | null {
  const m = /^(e\d+)(?:@(\d+))?$/.exec(ref.trim());
  if (!m?.[1]) return null;
  return { ref: m[1], frameId: m[2] ? Number(m[2]) : 0 };
}

/**
 * Structural diff between two formatted snapshots.
 * Ref lines are matched by ref (so a changed label shows as "~"); other lines are compared as a
 * multiset, so repeated headings or text count once per occurrence. Indentation is part of the
 * comparison (a depth change is a change); cap notes ("… N more") are ignored.
 */
export function diffSnapshots(before: string, after: string): string {
  const parse = (txt: string) => {
    const head = new Map<string, string>();
    const byRef = new Map<string, string>();
    const other = new Map<string, number>();
    for (const raw of txt.split("\n")) {
      const line = raw.trimEnd();
      const h = /^(URL|Title|Viewport|Tabs): (.*)$/.exec(line);
      if (h?.[1] && h[2] !== undefined) {
        head.set(h[1], h[2]);
        continue;
      }
      if (!line.trim() || line.trimStart().startsWith("… ")) continue;
      const r = /^\s*\[(e\d+(?:@\d+)?)\]/.exec(line);
      if (r?.[1]) byRef.set(r[1], line);
      else other.set(line, (other.get(line) ?? 0) + 1);
    }
    return { head, byRef, other };
  };
  const a = parse(before);
  const b = parse(after);
  const out: string[] = [];
  for (const k of ["URL", "Title"]) {
    if (a.head.get(k) !== b.head.get(k)) out.push(`${k}: ${a.head.get(k) ?? "?"} → ${b.head.get(k) ?? "?"}`);
  }
  let added = 0;
  let removed = 0;
  let changed = 0;
  for (const [ref, line] of b.byRef) {
    const prev = a.byRef.get(ref);
    if (prev === undefined) {
      out.push(`+ ${line.trim()}`);
      added++;
    } else if (prev !== line && prev.replace(IN, "") !== line.replace(IN, "")) {
      out.push(`~ ${line.trim()}\n    was: ${prev.trim().replace(/^\[[^\]]+\]\s*/, "")}`);
      changed++;
    }
  }
  for (const [ref, line] of a.byRef) {
    if (!b.byRef.has(ref)) {
      out.push(`- ${line.trim()}`);
      removed++;
    }
  }
  for (const [line, n] of b.other) {
    for (let i = a.other.get(line) ?? 0; i < n; i++) {
      out.push(`+ ${line.trim()}`);
      added++;
    }
  }
  for (const [line, n] of a.other) {
    for (let i = b.other.get(line) ?? 0; i < n; i++) {
      out.push(`- ${line.trim()}`);
      removed++;
    }
  }
  if (!out.length) return NO_CHANGES;
  return `${added} added · ${removed} removed · ${changed} changed\n${out.join("\n")}`;
}

const NO_CHANGES = "No changes since the previous snapshot.";

/**
 * What an action result should say about the page, given the snapshot the agent already has
 * (`before`) and the one just taken. Refs are stable, so when the page is the same document only
 * the changes are worth sending; a different URL, or a diff nearly as long as the page, sends it whole.
 */
export function changesOrSnapshot(before: string | undefined, after: string): string {
  if (!before) return after;
  const url = (t: string) => /^URL: (.*)$/m.exec(t)?.[1];
  if (url(before) !== url(after)) return after;
  const diff = diffSnapshots(before, after);
  if (diff === NO_CHANGES) return "Page unchanged: nothing appeared, disappeared or changed. The refs you have are still valid.";
  if (diff.length > after.length * 0.6) return after;
  const [counts = "", ...lines] = diff.split("\n");
  return `Page changes since your last snapshot (${counts}). Every other ref is unchanged; browser_snapshot returns the whole page.\n${lines.join("\n")}`;
}
