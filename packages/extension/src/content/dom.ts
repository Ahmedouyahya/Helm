import { NAME_CAP } from "@helm/shared/constants";
import { HelmError } from "@helm/shared/errors";
import { isRiskyLabel } from "@helm/shared/text";

/**
 * DOM model shared by snapshot, actions and reading:
 * traversal (incl. shadow roots), candidates, roles, accessible names, refs.
 */

export const REF_ATTR = "data-helm-ref";
export const OVERLAY_TAG = "helm-overlay";

interface RefInfo {
  /** text of its row or card, when others share its name */
  near?: string;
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
    if (dom?.openOrClosedShadowRoot) return dom.openOrClosedShadowRoot(el);
    // Firefox puts it on the element, for content scripts only
    return (el as Element & { openOrClosedShadowRoot?: ShadowRoot | null }).openOrClosedShadowRoot ?? el.shadowRoot;
  } catch {
    return el.shadowRoot;
  }
}

// In Firefox `instanceof` on a page's node is the slowest thing a content script can ask of it, so the
// code that runs once per element looks at nodeType instead.
const isElement = (n: Node): n is Element => n.nodeType === 1;
/** The shadow root a node is in, if it is in one. */
export function shadowRootOf(n: Node): ShadowRoot | null {
  const root = n.getRootNode();
  return root.nodeType === 11 && (root as ShadowRoot).host ? (root as ShadowRoot) : null;
}

/** The only built-in elements that may have a shadow root (besides custom ones, which have a dash in their name). */
const SHADOW_HOSTS = "article aside blockquote body div footer h1 h2 h3 h4 h5 h6 header main nav p section span".split(" ");
const HOST_NAMES = new Set(SHADOW_HOSTS);
/** Asking an element for its shadow root is the slowest step of a walk, and most elements cannot have one. */
const mayHost = (el: Element): boolean => HOST_NAMES.has(el.localName) || el.localName.includes("-");
/**
 * Elements that never have one, the commonest first: the selector engine tries the names in this order for
 * every element of the page and stops at the first that fits. A name missing here costs a look, no more.
 */
const NEVER_HOSTS =
  "td tr a li button path img input i b svg strong em use g script option label small br ul th code link meta tbody table thead time sup sub svg rect circle line polygon polyline text defs symbol title style html head noscript template base hr abbr bdi bdo cite data dfn kbd mark q rp rt ruby s samp u var wbr address dd dl dt figcaption figure hgroup menu ol pre search del ins area audio map track video embed iframe object picture source canvas caption col colgroup tfoot datalist fieldset form input legend meter optgroup output progress select textarea details dialog summary slot";
// (Helm's own overlay has one too, and is not part of the page)
const MAY_HOST = `${SHADOW_HOSTS.join(",")},:not(${[...NEVER_HOSTS.split(" "), OVERLAY_TAG].join(",")})`;

/** Every shadow root (open and closed) under a node, its own included. */
export function shadowRootsIn(root: Document | Element | ShadowRoot): ShadowRoot[] {
  const out: ShadowRoot[] = [];
  const look = (el: Element) => {
    const sr = shadowOf(el);
    if (sr) out.push(sr, ...shadowRootsIn(sr));
  };
  if (isElement(root) && mayHost(root)) look(root);
  for (const el of root.querySelectorAll(MAY_HOST)) look(el);
  return out;
}

/** What isCandidate, headingLevel and live messages look for, as a selector. */
const CONTROLS =
  "a,button,input,select,textarea,summary,h1,h2,h3,h4,h5,h6,iframe,frame,[role],[contenteditable],[onclick],[draggable],[tabindex],[aria-live]";

/**
 * The elements that may be a control, a heading, a message or a frame, in the order the page shows them.
 * On a page without shadow roots the browser's selector engine finds them, and an element costs nothing
 * until the caller looks at it: Firefox takes long over every one it hands to a script.
 */
export function controls(root: Element | Document | ShadowRoot = document): Element[] | NodeListOf<Element> {
  if (shadowRootsIn(root).length || shadowRootOf(root)) return walk(root);
  return root.querySelectorAll(CONTROLS);
}

/**
 * Elements whose text contains `want` (lower case), in page order, outer ones before inner ones. Parts of
 * the page that do not have the text are passed over whole.
 */
export function withText(want: string, root: Element | Document = document.body ?? document): Element[] {
  if (shadowRootsIn(root).length) return walk(root);
  const out: Element[] = [];
  const look = (el: Element) => {
    if (el.localName === OVERLAY_TAG || !(el.textContent ?? "").toLowerCase().includes(want)) return;
    out.push(el);
    for (let c = el.firstElementChild; c; c = c.nextElementSibling) look(c);
  };
  for (let c = root.firstElementChild; c; c = c.nextElementSibling) look(c);
  return out;
}

/**
 * Elements in document order, descending into shadow roots (open and closed). It follows sibling links and
 * returns one array: a generator reads nicer, but Firefox runs one ten times slower here, and a page can
 * have tens of thousands of elements.
 */
export function walk(root: Element | Document | ShadowRoot): Element[] {
  const out: Element[] = [];
  // the next element of every sibling run still open, innermost last
  const runs: Element[] = [];
  // slotted elements stand alone: their siblings in the light tree are not their siblings on the page
  const alone = new Set<Element>();
  const enter = (node: Element | Document | ShadowRoot): void => {
    let first = node.firstElementChild;
    if (isElement(node)) {
      // a shadow host renders its shadow tree; light children appear where their <slot> is
      const sr = mayHost(node) ? shadowOf(node) : null;
      if (sr) first = sr.firstElementChild;
      else if (node.localName === "slot" && shadowRootOf(node)) {
        const assigned = (node as HTMLSlotElement).assignedElements();
        if (assigned.length) {
          for (const el of assigned.reverse()) {
            alone.add(el);
            runs.push(el);
          }
          return;
        }
      }
    }
    if (first) runs.push(first);
  };
  enter(root);
  for (let el = runs.pop(); el; el = runs.pop()) {
    const next = alone.size && alone.delete(el) ? null : el.nextElementSibling;
    if (next) runs.push(next);
    if (el.localName === OVERLAY_TAG) continue;
    out.push(el);
    enter(el);
  }
  return out;
}

export function deepQueryAll(selector: string, root: Document | Element | ShadowRoot = document): Element[] {
  const out: Element[] = [];
  try {
    out.push(...Array.from(root.querySelectorAll(selector)));
  } catch {
    throw new HelmError("INVALID_ARGS", `Invalid CSS selector: ${selector}`);
  }
  for (const sr of shadowRootsIn(root)) out.push(...Array.from(sr.querySelectorAll(selector)));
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
  // most elements of a long page carry no attribute at all, and nothing below is true of those
  if (!el.hasAttributes()) return false;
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
  const tag = el.localName;
  if (tag.length === 2 && tag[0] === "h" && tag !== "hr") return Number(tag[1]);
  if (el.hasAttributes() && explicitRole(el) === "heading") return Number(el.getAttribute("aria-level") ?? 2);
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
    n = shadowRootOf(n)?.host ?? null;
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
  // no elements inside: its text is all there is, without the layout pass innerText needs
  if (!el.firstElementChild) return el.textContent ?? "";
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
      refs.set(existing, { ...info, el: new WeakRef(el), role: role ?? info?.role ?? roleOf(el), name: name ?? info?.name ?? "" });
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
  /** with label: text of the row, card or section the element is in, to tell several apart */
  near?: string;
}

export interface Resolved {
  el: Element;
  /** what to tell the agent about the choice: a stale ref found again by role and name, or a label several elements have */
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
      const same: Element[] = [];
      for (const c of controls()) {
        if (!isCandidate(c) && !headingLevel(c)) continue;
        if (roleOf(c) === info.role && accName(c) === info.name && isVisible(c) && !same.some((s) => sameLink(s, c))) same.push(c);
      }
      // of several "Delete" buttons only the one in the same row is the same button
      const left = same.length < 2 ? same : info.near ? nearText(same, info.near) : [];
      const c = left.length === 1 ? left[0] : undefined;
      if (c) {
        const ref = refFor(c, info.role, info.name);
        return { el: c, healed: `${t.ref} was re-rendered; acted on the same ${info.role} "${info.name}" (now ${ref})` };
      }
      if (same.length > 1)
        throw new HelmError(
          "ELEMENT_NOT_FOUND",
          `Ref ${t.ref} is not on the page anymore, and ${same.length} elements are now called "${info.name}".`,
          whichOnes(same) || "Take a fresh browser_snapshot and use the new refs.",
        );
    }
    throw new HelmError(
      "ELEMENT_NOT_FOUND",
      `Ref ${t.ref} is not on the page anymore.`,
      "The page changed. Take a fresh browser_snapshot and use the new refs.",
    );
  }
  if (t.selector) {
    const el = deepQuery(t.selector);
    if (!el)
      throw new HelmError(
        "ELEMENT_NOT_FOUND",
        `No element matches selector ${t.selector}.`,
        "Use browser_find or a snapshot to locate it.",
      );
    return { el };
  }
  if (t.label) {
    const match = matchLabel(t.label, t.near);
    if (!match) {
      const there = t.near ? matchLabel(t.label) : null;
      if (there)
        throw new HelmError(
          "ELEMENT_NOT_FOUND",
          `"${t.label}" is on the page, but not near "${t.near}".`,
          whichOnes(there.all) || "Use a ref from the snapshot, or leave out near.",
        );
      const near = similarLabels(t.label);
      throw new HelmError(
        "ELEMENT_NOT_FOUND",
        `Nothing labelled "${t.label}" on the page.`,
        near.length
          ? `Closest labels here: ${near.map((n) => `"${n}"`).join(", ")}. Use one of them, or a ref from the snapshot.`
          : "Use browser_find or a snapshot to locate it.",
      );
    }
    const { el, all } = match;
    if (all.length < 2) return { el };
    const which = whichOnes(all);
    // the first of several "Delete" buttons is a guess, and this guess cannot be taken back
    if (which && isRiskyLabel(accName(el)))
      throw new HelmError("INVALID_ARGS", `${all.length} elements answer to "${t.label}", so Helm did not pick one.`, which);
    return { el, healed: `${all.length} elements answer to "${t.label}"; acted on the first. ${which || "Use a ref for another one."}` };
  }
  throw new HelmError("INVALID_ARGS", "Give ref, selector or label.");
}

/** How well a name answers to a label: 0 is the label itself, higher is further off, null is no match. */
function labelRank(name: string, want: string): number | null {
  if (name === want) return 0;
  // a name shown cut short stands for the whole one
  if (want.length > 8 && want.endsWith("…")) return name.startsWith(want.slice(0, -1).trimEnd()) ? 0 : null;
  // "Issues 330" and "Inbox (4)" are the Issues tab and the Inbox: the number is not part of the name
  const bare = name.replace(/([\s(]+[\d.,]+[km]?[+)]*)+$/i, "");
  if (bare === want) return 1;
  const n = name.toLowerCase();
  const w = want.toLowerCase();
  if (n === w) return 2;
  if (bare.toLowerCase() === w) return 3;
  const at = n.indexOf(w);
  if (at < 0) return null;
  // whole words before parts of words: "Tutorial" is not "video tutorials"
  const letter = /[\p{L}\p{N}]/u;
  const inWord = (i: number) => letter.test(n[i] ?? "") && letter.test(n[i - 1] ?? "");
  for (let i = at; i >= 0; i = n.indexOf(w, i + 1)) if (!inWord(i) && !inWord(i + w.length)) return i === 0 ? 4 : 5;
  return 6;
}

export function findByLabel(label: string): Element | null {
  return matchLabel(label)?.el ?? null;
}

/** Every visible element in `root` that answers best to a label. */
export function allLabelled(label: string, root: Element): Element[] {
  if (root === document.body) return matchLabel(label)?.all ?? [];
  // the part itself may be the thing: `within` can be the button's own ref
  const own = isCandidate(root) && labelRank(accName(root), label.trim().replace(/\s+/g, " ")) !== null;
  return own ? [root] : (matchLabel(label, undefined, root)?.all ?? []);
}

/** Two links to one address: either will do. */
function sameLink(a: Element | null, b: Element): boolean {
  return (
    a?.localName === "a" &&
    b.localName === "a" &&
    Boolean((a as HTMLAnchorElement).href) &&
    (a as HTMLAnchorElement).href === (b as HTMLAnchorElement).href
  );
}

/**
 * The visible element that answers best to a label, and all that answer equally well. With `near`, only
 * those in a row, card or section with that text count: the best label among them wins.
 */
function matchLabel(label: string, near?: string, root?: Element): { el: Element; all: Element[] } | null {
  const text = label.trim().replace(/\s+/g, " ");
  const ranks = new Map<number, Element[]>();
  let best = Number.POSITIVE_INFINITY;
  for (const el of controls(root)) {
    if (!isCandidate(el)) continue;
    // the name first: on a long page nearly every element fails it, and visibility needs layout
    const rank = labelRank(accName(el), text);
    if (rank === null || (rank > best && !near) || !isVisible(el)) continue;
    best = Math.min(best, rank);
    const same = ranks.get(rank) ?? [];
    // a control inside the one already found is the same thing to click, not another
    if (!same.some((s) => s.contains(el) || sameLink(s, el))) ranks.set(rank, [...same, el]);
  }
  for (const rank of [...ranks.keys()].sort((a, b) => a - b)) {
    const all = ranks.get(rank) as Element[];
    const those = near ? nearText(all, near) : all;
    if (those[0]) return { el: those[0], all: those };
  }
  // fall back to any visible element whose own text matches (smallest wins)
  const want = text.toLowerCase().replace(/…$/, "").trimEnd();
  let found: Element | null = null;
  let bestLen = Number.POSITIVE_INFINITY;
  const loose: Element[] = [];
  for (const el of withText(want, root)) {
    const txt = (el.textContent ?? "").trim();
    if (!txt || txt.length > 300 || !txt.toLowerCase().includes(want)) continue;
    if (near) {
      if (isVisible(el) && ![...el.children].some((c) => (c.textContent ?? "").toLowerCase().includes(want))) loose.push(el);
    } else if (txt.length < bestLen && isVisible(el)) {
      found = el;
      bestLen = txt.length;
    }
  }
  if (near) found = nearText(loose, near)[0] ?? null;
  return found && { el: found, all: [found] };
}

// ───────── telling like things apart ─────────

export const parentOf = (n: Element): Element | null => n.parentElement ?? shadowRootOf(n)?.host ?? null;
const holds = (n: Element, other: Element | undefined): boolean => {
  for (let o: Element | null = other ?? null; o; o = shadowRootOf(o)?.host ?? null) if (n.contains(o)) return true;
  return false;
};

/** The row, card or section of `el`: the largest part of the page around it with neither of its neighbours of the same name. */
function itemAround(el: Element, before: Element | undefined, after: Element | undefined): Element | null {
  let item: Element | null = null;
  for (let n = parentOf(el); n && n !== document.body && n !== document.documentElement; n = parentOf(n)) {
    if (holds(n, before) || holds(n, after)) break;
    item = n;
  }
  return item;
}

/** The visible text of `item` without that of `el`, up to about `max` characters. */
function textAround(item: Element, el: Element, max = Number.POSITIVE_INFINITY): string {
  const parts: string[] = [];
  let length = 0;
  const visit = (n: Element | ShadowRoot): void => {
    for (let c = n.firstChild; c && length < max; c = c.nextSibling) {
      if (c.nodeType === 3) {
        const t = (c.nodeValue ?? "").replace(/\s+/g, " ").trim();
        if (!t || (n instanceof Element && n.checkVisibility?.({ visibilityProperty: true }) === false)) continue;
        parts.push(t);
        length += t.length + 1;
      } else if (c.nodeType === 1 && c !== el && !/^(script|style|noscript|template|option)$/.test((c as Element).localName)) {
        const sub = shadowOf(c as Element);
        if (sub) visit(sub);
        visit(c as Element);
      }
    }
  };
  visit(item);
  return parts.join(" ");
}

/** Of elements of the same name, in page order: those whose row, card or section has this text. */
function nearText(all: Element[], near: string): Element[] {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  const want = norm(near.replace(/…$/, ""));
  if (!want) return all;
  const inside = all.filter((el, i) => {
    const item = itemAround(el, all[i - 1], all[i + 1]);
    return item !== null && norm(textAround(item, el)).includes(want);
  });
  if (inside.length) return inside;
  // a flat page has no box around each: what stands between the one before and this one belongs to this one
  return all.filter((el, i) => {
    const r = document.createRange();
    try {
      const before = all[i - 1];
      if (before) r.setStartAfter(before);
      else r.setStart(document.body, 0);
      r.setEndBefore(el);
      return norm(r.toString()).includes(want);
    } catch {
      return false;
    }
  });
}

const CONTEXT_CHARS = 44;

/** What tells `el` apart from others of its name (`all`, in page order): the start of its row's or card's text; "" when nothing does. */
export function contextOf(el: Element, all: readonly Element[]): string {
  const i = all.indexOf(el);
  const item = itemAround(el, all[i - 1], all[i + 1]);
  return item ? clean(textAround(item, el, CONTEXT_CHARS + 20), CONTEXT_CHARS) : "";
}

function whichOnes(all: Element[]): string {
  const where = all.slice(0, 5).map((el) => contextOf(el, all));
  if (new Set(where.filter(Boolean)).size < 2) return "";
  return `To pick one, pass near with text from its row or card: ${where.map((w) => (w ? `"${w}"` : "(no text)")).join(", ")}${all.length > 5 ? ", …" : ""}.`;
}

/** The other visible controls with exactly this name, and `el` itself, in page order. */
function namesakes(el: Element, name: string): Element[] {
  const start = name.slice(0, 12).toLowerCase();
  const out: Element[] = [];
  for (const c of controls()) {
    if (c === el) {
      out.push(c);
      continue;
    }
    // a name comes from the text, an attribute or a label; reading the text first spares most of a long page the rest
    const field = c.localName === "input" || c.localName === "select" || c.localName === "textarea";
    const attr = c.hasAttribute("aria-label") || c.hasAttribute("aria-labelledby") || c.hasAttribute("title");
    if (!field && !attr && !(c.textContent ?? "").toLowerCase().includes(start) && c.textContent?.trim()) continue;
    if (!isCandidate(c) || c.contains(el) || el.contains(c) || accName(c) !== name || sameLink(c, el) || !isVisible(c)) continue;
    out.push(c);
  }
  return out;
}

/** Visible controls whose names share the most words with a label that matched nothing (best first, at most five). */
export function similarLabels(label: string): string[] {
  const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  const want = new Set(words(label));
  if (!want.size) return [];
  const scored = new Map<string, number>();
  for (const el of controls()) {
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

/** Remember which row or card a ref's element is in, to find it again among others of its name. */
export function placeRef(ref: string, near: string): void {
  const info = refs.get(ref);
  if (info) info.near = near;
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

/** What an action was performed on: `role` and `name` for people and site memory, the rest to find it again. */
export interface Target {
  role: string;
  name: string;
  /** the whole name, when `name` is cut */
  label?: string;
  /** text of its row, card or section, when other elements have the same name */
  near?: string;
  /** the last resort, for an element nothing else tells apart */
  selector?: string;
}

export function targetOf(el: Element): Target {
  const full = clean(isRichEditor(el) ? editorLabel(el) : accName(el));
  const t: Target = { role: roleOf(el), name: clean(full, 60) };
  if (!full) return { ...t, selector: cssPath(el) };
  if (full !== t.name) t.label = full;
  const all = namesakes(el, full);
  if (all.length > 1) {
    const near = contextOf(el, all);
    if (near && nearText(all, near).length === 1) t.near = near;
    else t.selector = cssPath(el);
  }
  return t;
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
export function announce(target: Target): void {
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
