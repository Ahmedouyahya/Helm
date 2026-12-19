import { NAME_CAP } from "@helm/shared/constants";
import { HelmError } from "@helm/shared/errors";

/**
 * DOM model shared by snapshot, actions and reading:
 * traversal (incl. shadow roots), candidates, roles, accessible names, refs.
 */

export const REF_ATTR = "data-helm-ref";
export const OVERLAY_TAG = "helm-overlay";

interface RefInfo {
  el: WeakRef<Element>;
  role: string;
  name: string;
}
const refs = new Map<string, RefInfo>();
let counter = 0;
let counterInit = false;

function initCounter(): void {
  if (counterInit) return;
  counterInit = true;
  // a re-injected script must not reuse refs already written into the DOM
  for (const el of deepQueryAll(`[${REF_ATTR}]`)) {
    const n = Number(el.getAttribute(REF_ATTR)?.slice(1));
    if (Number.isFinite(n) && n > counter) counter = n;
    const ref = el.getAttribute(REF_ATTR);
    if (ref && !refs.has(ref)) refs.set(ref, { el: new WeakRef(el), role: roleOf(el), name: "" });
  }
}

export function shadowOf(el: Element): ShadowRoot | null {
  const dom = (globalThis as unknown as { chrome?: { dom?: { openOrClosedShadowRoot?: (e: Element) => ShadowRoot | null } } }).chrome?.dom;
  try {
    return dom?.openOrClosedShadowRoot ? dom.openOrClosedShadowRoot(el) : el.shadowRoot;
  } catch {
    return el.shadowRoot;
  }
}

/** Elements in document order, descending into shadow roots (open and closed). */
export function* walk(root: Element | Document | ShadowRoot): Generator<Element> {
  const stack: (Element | Document | ShadowRoot)[] = [root];
  const start = root;
  while (stack.length) {
    const node = stack.pop() as Element | Document | ShadowRoot;
    if (node !== start && node instanceof Element) {
      if (node.localName === OVERLAY_TAG) continue;
      yield node;
    }
    let kids: Element[];
    if (node instanceof Element) {
      const sr = shadowOf(node);
      if (sr) {
        // a shadow host renders its shadow tree; light children appear where their <slot> is
        kids = Array.from(sr.children);
      } else if (node.localName === "slot" && node.getRootNode() instanceof ShadowRoot) {
        const assigned = (node as HTMLSlotElement).assignedElements();
        kids = assigned.length ? assigned : Array.from(node.children);
      } else kids = Array.from(node.children);
    } else kids = Array.from(node.children);
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i] as Element);
  }
}

export function deepQueryAll(selector: string, root: Document | Element | ShadowRoot = document): Element[] {
  const out: Element[] = [];
  try {
    out.push(...Array.from(root.querySelectorAll(selector)));
  } catch {
    throw new HelmError("INVALID_ARGS", `Invalid CSS selector: ${selector}`);
  }
  for (const el of walk(root)) {
    const sr = shadowOf(el);
    if (sr) out.push(...Array.from(sr.querySelectorAll(selector)));
  }
  return [...new Set(out)];
}

export function deepQuery(selector: string): Element | null {
  try {
    const direct = document.querySelector(selector);
    if (direct) return direct;
  } catch {
    throw new HelmError("INVALID_ARGS", `Invalid CSS selector: ${selector}`);
  }
  return deepQueryAll(selector)[0] ?? null;
}

// ───────── candidates & roles ─────────

const ROLE_CANDIDATES = new Set([
  "button",
  "link",
  "checkbox",
  "radio",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "switch",
  "combobox",
  "textbox",
  "searchbox",
  "option",
  "slider",
  "spinbutton",
  "treeitem",
  "listbox",
]);

export function explicitRole(el: Element): string | null {
  const r = el.getAttribute("role");
  return r ? (r.trim().split(/\s+/)[0] ?? null) : null;
}

export function isCandidate(el: Element): boolean {
  const tag = el.localName;
  switch (tag) {
    case "a":
      return el.hasAttribute("href") || explicitRole(el) !== null;
    case "button":
    case "select":
    case "textarea":
    case "summary":
      return true;
    case "input":
      return (el as HTMLInputElement).type !== "hidden";
  }
  const role = explicitRole(el);
  if (role && ROLE_CANDIDATES.has(role)) return true;
  if (
    (el as HTMLElement).isContentEditable &&
    el.getAttribute("contenteditable") !== null &&
    el.getAttribute("contenteditable") !== "false"
  )
    return true;
  if (el.hasAttribute("onclick")) return true;
  if (el.getAttribute("draggable") === "true") return true;
  const ti = el.getAttribute("tabindex");
  if (ti !== null && Number(ti) >= 0 && tag !== "body" && tag !== "html") return true;
  return false;
}

export function headingLevel(el: Element): number | null {
  const m = /^h([1-6])$/.exec(el.localName);
  if (m) return Number(m[1]);
  if (explicitRole(el) === "heading") return Number(el.getAttribute("aria-level") ?? 2);
  return null;
}

export function roleOf(el: Element): string {
  const r = explicitRole(el);
  if (r && r !== "presentation" && r !== "none") return r;
  const tag = el.localName;
  switch (tag) {
    case "a":
      return el.hasAttribute("href") ? "link" : "generic";
    case "button":
    case "summary":
      return "button";
    case "select":
      return (el as HTMLSelectElement).multiple ? "listbox" : "combobox";
    case "textarea":
      return "textbox";
    case "img":
      return "img";
    case "input": {
      const t = (el as HTMLInputElement).type;
      if (t === "checkbox") return "checkbox";
      if (t === "radio") return "radio";
      if (t === "submit" || t === "button" || t === "reset" || t === "image") return "button";
      if (t === "range") return "slider";
      if (t === "number") return "spinbutton";
      if (t === "search") return "searchbox";
      if (t === "file") return "file-input";
      if (t === "color" || t === "date" || t === "datetime-local" || t === "month" || t === "time" || t === "week") return "input";
      return "textbox";
    }
  }
  if (headingLevel(el)) return "heading";
  if ((el as HTMLElement).isContentEditable) return "textbox";
  return "clickable";
}

// ───────── visibility ─────────

/** closest() that continues past shadow roots to their hosts. */
export function closestComposed(el: Element, selector: string): Element | null {
  for (let n: Element | null = el; n; ) {
    const hit = n.closest(selector);
    if (hit) return hit;
    const root = n.getRootNode();
    n = root instanceof ShadowRoot ? root.host : null;
  }
  return null;
}

export function isVisible(el: Element, depth = 0): boolean {
  const he = el as HTMLElement;
  if (he.hidden || closestComposed(el, '[aria-hidden="true"]')) return false;
  const anyEl = el as Element & { checkVisibility?: (o?: object) => boolean };
  const shown = anyEl.checkVisibility
    ? anyEl.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: true })
    : el.getClientRects().length > 0;
  if (!shown) {
    // display:contents boxes have no rects of their own; they are visible if what they render is
    return getComputedStyle(el).display === "contents" && depth < 4 && Array.from(el.children).some((c) => isVisible(c, depth + 1));
  }
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) {
    // visually-hidden native controls (custom checkboxes) are still operable
    const t = (el as HTMLInputElement).type;
    return el.localName === "input" && (t === "checkbox" || t === "radio" || t === "file");
  }
  return true;
}

export function inViewport(el: Element): boolean {
  const r = el.getBoundingClientRect();
  return r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
}

// ───────── accessible names ─────────

export function clean(s: string | null | undefined, cap = NAME_CAP): string {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  return t.length > cap ? `${t.slice(0, cap - 1)}…` : t;
}

function textOf(el: Element): string {
  const he = el as HTMLElement;
  // innerText is visibility-aware but forces layout per call; cap the subtree it runs on
  if (el.childElementCount < 40 && typeof he.innerText === "string") return he.innerText;
  return el.textContent ?? "";
}

function byIds(el: Element, ids: string): string {
  const root = el.getRootNode() as Document | ShadowRoot;
  return ids
    .split(/\s+/)
    .map((id) => {
      const t = (root.getElementById?.(id) ?? document.getElementById(id)) as HTMLElement | null;
      return t ? textOf(t) : "";
    })
    .join(" ");
}

/** A label's text without the text of the control it wraps (e.g. a select's options). */
function labelText(label: Element, control: Element): string {
  if (!label.contains(control)) return textOf(label);
  let out = "";
  const visit = (n: Node) => {
    if (n === control) return;
    if (n.nodeType === 3) out += n.textContent ?? "";
    else if (n.nodeType === 1) {
      const e = n as Element;
      if (/^(select|option|textarea|input|button|script|style)$/.test(e.localName)) return;
      for (const c of Array.from(e.childNodes)) visit(c);
    }
  };
  visit(label);
  return out;
}

export function accName(el: Element): string {
  const lb = el.getAttribute("aria-labelledby");
  if (lb) {
    const n = clean(byIds(el, lb));
    if (n) return n;
  }
  const al = el.getAttribute("aria-label");
  if (al?.trim()) return clean(al);
  const tag = el.localName;
  if (tag === "input" || tag === "select" || tag === "textarea") {
    const input = el as HTMLInputElement;
    const t = input.type;
    if (tag === "input" && (t === "submit" || t === "button" || t === "reset"))
      return clean(input.value || (t === "submit" ? "Submit" : t));
    if (tag === "input" && t === "image") return clean(input.alt || input.value || "Submit");
    const labels = input.labels ? Array.from(input.labels) : [];
    const fromLabel = clean(labels.map((l) => labelText(l, el)).join(" "));
    if (fromLabel) return fromLabel;
    const wrap = el.closest("label");
    if (wrap) {
      const n = clean(labelText(wrap, el));
      if (n) return n;
    }
    if (input.placeholder) return clean(input.placeholder);
    if (input.title) return clean(input.title);
    return clean(input.name || input.id || "");
  }
  if (tag === "img") return clean((el as HTMLImageElement).alt || el.getAttribute("title"));
  const own = clean(textOf(el));
  if (own) return own;
  const title = el.getAttribute("title");
  if (title) return clean(title);
  // icon-only controls: look for alt/aria-label/svg title inside
  const inner = el.querySelector("img[alt],[aria-label],svg title");
  if (inner) {
    const n = clean(inner.getAttribute("alt") ?? inner.getAttribute("aria-label") ?? inner.textContent);
    if (n) return n;
  }
  if (el.localName === "a") {
    const href = el.getAttribute("href") ?? "";
    return clean(href.replace(/^https?:\/\/(www\.)?/, ""), 60);
  }
  return "";
}

// ───────── refs ─────────

export function refFor(el: Element, role?: string, name?: string): string {
  initCounter();
  const existing = el.getAttribute(REF_ATTR);
  if (existing) {
    const info = refs.get(existing);
    if (!info || info.el.deref() === el) {
      refs.set(existing, { el: new WeakRef(el), role: role ?? info?.role ?? roleOf(el), name: name ?? info?.name ?? "" });
      return existing;
    }
  }
  const ref = `e${++counter}`;
  el.setAttribute(REF_ATTR, ref);
  refs.set(ref, { el: new WeakRef(el), role: role ?? roleOf(el), name: name ?? "" });
  return ref;
}

export interface TargetArgs {
  ref?: string;
  selector?: string;
  label?: string;
}

export interface Resolved {
  el: Element;
  /** set when the ref was stale and we found the element again by role+name */
  healed?: string;
}

export function resolve(t: TargetArgs): Resolved {
  initCounter();
  if (t.ref) {
    const info = refs.get(t.ref);
    const el = info?.el.deref();
    if (el?.isConnected) return { el };
    const byAttr = deepQuery(`[${REF_ATTR}="${CSS.escape(t.ref)}"]`);
    if (byAttr) return { el: byAttr };
    if (info?.name) {
      // self-heal: the element was re-rendered; find the same role + name
      for (const c of walk(document)) {
        if (!isCandidate(c) && !headingLevel(c)) continue;
        if (roleOf(c) === info.role && accName(c) === info.name && isVisible(c)) {
          const ref = refFor(c, info.role, info.name);
          return { el: c, healed: `${t.ref} was re-rendered; acted on the same ${info.role} "${info.name}" (now ${ref})` };
        }
      }
    }
    throw new HelmError(
      "ELEMENT_NOT_FOUND",
      `Ref ${t.ref} is not on the page anymore.`,
      "The page changed. Take a fresh browser_snapshot and use the new refs.",
    );
  }
  if (t.selector) {
    const el = deepQuery(t.selector);
    if (!el) throw new HelmError("ELEMENT_NOT_FOUND", `No element matches selector ${t.selector}.`);
    return { el };
  }
  if (t.label) {
    const el = findByLabel(t.label);
    if (!el) {
      const near = similarLabels(t.label);
      throw new HelmError(
        "ELEMENT_NOT_FOUND",
        `Nothing labelled "${t.label}" on the page.`,
        near.length
          ? `Closest labels here: ${near.map((n) => `"${n}"`).join(", ")}. Use one of them, or a ref from the snapshot.`
          : "Use browser_find or a snapshot to locate it.",
      );
    }
    return { el };
  }
  throw new HelmError("INVALID_ARGS", "Give ref, selector or label.");
}

export function findByLabel(label: string): Element | null {
  const want = label.trim().toLowerCase();
  let partial: Element | null = null;
  for (const el of walk(document)) {
    if (!isCandidate(el)) continue;
    if (!isVisible(el)) continue;
    const n = accName(el).toLowerCase();
    if (n === want) return el;
    if (!partial && n.includes(want)) partial = el;
  }
  if (partial) return partial;
  // fall back to any visible element whose own text matches (smallest wins)
  let best: Element | null = null;
  let bestLen = Number.POSITIVE_INFINITY;
  for (const el of walk(document.body ?? document)) {
    const txt = (el.textContent ?? "").trim();
    if (!txt || txt.length > 300 || !txt.toLowerCase().includes(want)) continue;
    if (txt.length < bestLen && isVisible(el)) {
      best = el;
      bestLen = txt.length;
    }
  }
  return best;
}

/** Visible controls whose names share the most words with a label that matched nothing (best first, at most five). */
export function similarLabels(label: string): string[] {
  const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  const want = new Set(words(label));
  if (!want.size) return [];
  const scored = new Map<string, number>();
  for (const el of walk(document)) {
    if (!isCandidate(el) || !isVisible(el)) continue;
    const name = clean(accName(el), 50);
    if (!name || scored.has(name)) continue;
    const have = words(name);
    // whole shared words, or one word starting with the other ("sign" / "signin")
    const shared = have.filter((h) => want.has(h) || [...want].some((w) => h.startsWith(w) || w.startsWith(h))).length;
    if (shared) scored.set(name, shared / Math.max(have.length, want.size));
  }
  return [...scored.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([name]) => name);
}

export function refInfo(ref: string): { role: string; name: string } | undefined {
  const i = refs.get(ref);
  return i ? { role: i.role, name: i.name } : undefined;
}

// ───────── element helpers ─────────

/** Fields a saved secret was typed into. Their value is never read back out, whatever their type. */
const secretFields = new WeakSet<Element>();
const secretRefs: WeakRef<Element>[] = [];
export function markSecretField(el: Element): void {
  if (!secretFields.has(el)) secretRefs.push(new WeakRef(el));
  secretFields.add(el);
  if (secretRefs.length === 1)
    // the form was already sent (or abandoned) when the page goes away: a copy brought back by
    // back/forward or a duplicated tab must not still hold the value
    addEventListener("pagehide", () => {
      for (const r of secretRefs) {
        const f = r.deref();
        if (f && "value" in f) (f as HTMLInputElement).value = "";
      }
    });
}

export function isSensitiveField(el: Element): boolean {
  if (secretFields.has(el)) return true;
  if (el.localName !== "input") return false;
  const i = el as HTMLInputElement;
  const ac = (i.autocomplete || "").toLowerCase();
  return i.type === "password" || ac.includes("cc-") || ac === "one-time-code" || /passw|pwd|cvv|cvc|secret|token/i.test(i.name || i.id);
}

export function describe(el: Element): string {
  return `${roleOf(el)} "${clean(accName(el), 50)}"`;
}

/** What an action was performed on, for the activity feed and site memory. */
export function targetOf(el: Element): { role: string; name: string } {
  return { role: roleOf(el), name: clean(isRichEditor(el) ? editorLabel(el) : accName(el), 60) };
}

/** An editable region whose accessible name would fall back to its own text: what the user typed. */
function isRichEditor(el: Element): boolean {
  const tag = el.localName;
  if (tag === "input" || tag === "textarea" || tag === "select") return false;
  return (el as HTMLElement).isContentEditable || el.closest("[contenteditable]:not([contenteditable='false'])") !== null;
}

/** A name for an editor that never includes its content; empty when the page gives it none. */
function editorLabel(el: Element): string {
  const lb = el.getAttribute("aria-labelledby");
  const named = lb ? byIds(el, lb) : "";
  return (
    named ||
    el.getAttribute("aria-label") ||
    el.getAttribute("aria-placeholder") ||
    el.getAttribute("data-placeholder") ||
    el.getAttribute("title") ||
    ""
  );
}

/**
 * Tell the worker what is about to be acted on. If the action navigates, this document and the
 * action's answer are gone before the worker hears back; the announcement gets there first.
 */
export function announce(target: { role: string; name: string }): void {
  try {
    void chrome.runtime.sendMessage({ helmTarget: 1, target }).catch(() => {});
  } catch {
    /* extension reloaded */
  }
}

/** A stable-ish CSS selector for display/copy. */
export function cssPath(el: Element): string {
  if (el.id && /^[A-Za-z][\w-]*$/.test(el.id) && document.querySelectorAll(`#${CSS.escape(el.id)}`).length === 1) return `#${el.id}`;
  for (const attr of ["data-testid", "data-test", "data-qa", "name", "aria-label"]) {
    const v = el.getAttribute(attr);
    if (v && v.length < 60) {
      const sel = `${el.localName}[${attr}="${CSS.escape(v)}"]`;
      try {
        if (document.querySelectorAll(sel).length === 1) return sel;
      } catch {
        /* ignore */
      }
    }
  }
  const parts: string[] = [];
  let cur: Element | null = el;
  while (cur && cur !== document.documentElement && parts.length < 6) {
    let part = cur.localName;
    const parent: Element | null = cur.parentElement;
    if (parent) {
      const same = Array.from(parent.children).filter((c) => c.localName === cur?.localName);
      if (same.length > 1) part += `:nth-of-type(${same.indexOf(cur) + 1})`;
    }
    parts.unshift(part);
    if (cur.id && /^[A-Za-z][\w-]*$/.test(cur.id)) {
      parts[0] = `#${cur.id}`;
      break;
    }
    cur = parent;
  }
  return parts.join(" > ");
}

export function deepActiveElement(): Element | null {
  let a: Element | null = document.activeElement;
  while (a) {
    const sr = shadowOf(a);
    if (!sr?.activeElement) break;
    a = sr.activeElement;
  }
  return a;
}

export function deepElementFromPoint(x: number, y: number): Element | null {
  let el = document.elementFromPoint(x, y);
  while (el) {
    const sr = shadowOf(el);
    const inner = sr?.elementFromPoint(x, y);
    if (!inner || inner === el) break;
    el = inner;
  }
  return el;
}
