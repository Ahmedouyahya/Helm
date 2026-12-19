import { SNAPSHOT_CAP } from "@helm/shared/constants";
import type { PageSnapshot, SnapNode, SnapshotMode } from "@helm/shared/snapshot";
import {
  accName,
  clean,
  explicitRole,
  headingLevel,
  isCandidate,
  isSensitiveField,
  isVisible,
  refFor,
  resolve,
  roleOf,
  walk,
} from "./dom.ts";

const LANDMARKS: Record<string, string> = {
  main: "main",
  nav: "navigation",
  header: "banner",
  footer: "contentinfo",
  aside: "complementary",
  form: "form",
  dialog: "dialog",
};
const LANDMARK_ROLES = new Set([
  "main",
  "navigation",
  "banner",
  "contentinfo",
  "complementary",
  "form",
  "dialog",
  "alertdialog",
  "region",
  "search",
]);
const TEXT_TAGS = new Set([
  "p",
  "li",
  "td",
  "th",
  "dt",
  "dd",
  "blockquote",
  "figcaption",
  "caption",
  "label",
  "span",
  "div",
  "small",
  "strong",
  "em",
  "b",
  "pre",
  "code",
]);

function landmarkRole(el: Element): string | null {
  const r = explicitRole(el);
  if (r && LANDMARK_ROLES.has(r)) return r;
  const l = LANDMARKS[el.localName];
  if (!l) return null;
  if (el.localName === "dialog" && !(el as HTMLDialogElement).open) return null;
  if ((el.localName === "header" || el.localName === "footer") && el.closest("article,section,main,aside,nav")) return null;
  return l;
}

function ownText(el: Element): string {
  let s = "";
  for (const n of Array.from(el.childNodes)) if (n.nodeType === 3) s += n.textContent ?? "";
  return s.replace(/\s+/g, " ").trim();
}

export function attrsFor(el: Element, role: string, name: string): Record<string, string | number | boolean> {
  const a: Record<string, string | number | boolean> = {};
  const tag = el.localName;
  if (tag === "input") {
    const i = el as HTMLInputElement;
    const t = i.type;
    if (!["text", "checkbox", "radio", "submit", "button", "search", "number", "range"].includes(t)) a.type = t;
    if (t === "checkbox" || t === "radio") a.checked = i.checked;
    else if (t === "file") {
      if (i.files?.length)
        a.value = Array.from(i.files)
          .map((f) => f.name)
          .join(", ");
    } else if (!["submit", "button", "reset", "image"].includes(t) && i.value) a.value = isSensitiveField(el) ? "***" : clean(i.value, 80);
    if (i.placeholder && i.placeholder.trim() !== name) a.placeholder = clean(i.placeholder, 60);
    if (i.required) a.required = true;
    if (i.readOnly) a.readonly = true;
    if (i.disabled) a.disabled = true;
  } else if (tag === "textarea") {
    const t = el as HTMLTextAreaElement;
    if (t.value) a.value = clean(t.value, 120);
    if (t.placeholder && t.placeholder.trim() !== name) a.placeholder = clean(t.placeholder, 60);
    if (t.required) a.required = true;
    if (t.disabled) a.disabled = true;
    if (t.readOnly) a.readonly = true;
  } else if (tag === "select") {
    const s = el as HTMLSelectElement;
    const sel = Array.from(s.selectedOptions).map((o) => clean(o.label || o.text, 40));
    if (sel.length) a.value = sel.join(", ");
    const opts = Array.from(s.options);
    const shown = opts.slice(0, 8).map((o) => clean(o.label || o.text, 30));
    a.options = `${shown.join("|")}${opts.length > 8 ? ` (+${opts.length - 8})` : ""}`;
    if (s.disabled) a.disabled = true;
    if (s.required) a.required = true;
  } else if (tag === "a") {
    const href = el.getAttribute("href");
    if (href && !href.startsWith("javascript:")) {
      let shown = href;
      try {
        const u = new URL(href, location.href);
        shown = u.origin === location.origin ? `${u.pathname}${u.search}${u.hash}` : u.href;
      } catch {
        /* keep raw */
      }
      if (shown.length > 80) shown = `${shown.slice(0, 79)}…`;
      a.href = shown;
    }
  } else if ((el as HTMLElement).isContentEditable && role === "textbox") {
    const v = clean((el as HTMLElement).innerText, 120);
    if (v) a.value = v;
  }
  if (tag === "button" && (el as HTMLButtonElement).disabled) a.disabled = true;
  const lvl = headingLevel(el);
  if (lvl) a.level = lvl;
  const aria = (n: string) => el.getAttribute(n);
  if (aria("aria-disabled") === "true") a.disabled = true;
  if (aria("aria-checked")) a.checked = aria("aria-checked") === "true" ? true : aria("aria-checked") === "mixed" ? "mixed" : false;
  if (aria("aria-selected") === "true") a.selected = true;
  if (aria("aria-expanded")) a.expanded = aria("aria-expanded") === "true";
  if (aria("aria-pressed")) a.pressed = aria("aria-pressed") === "true";
  if (aria("aria-required") === "true") a.required = true;
  if (aria("aria-invalid") === "true") a.invalid = true;
  if (role === "combobox" || role === "textbox" || role === "searchbox") {
    const v = (el as HTMLInputElement).value;
    if (v !== undefined && tag !== "input" && tag !== "textarea" && tag !== "select" && v) a.value = clean(String(v), 80);
  }
  if (role === "slider" || role === "spinbutton") {
    const v = (el as HTMLInputElement).value ?? aria("aria-valuenow");
    if (v) a.value = v;
  }
  if (a.expanded === false) {
    delete a.expanded;
    a.collapsed = true;
  }
  return a;
}

export function buildSnapshot(mode: SnapshotMode, scopeRef?: string): PageSnapshot {
  const t0 = performance.now();
  const root: Element | Document = scopeRef ? resolve({ ref: scopeRef }).el : document;
  const nodes: SnapNode[] = [];
  let truncated = 0;
  let iframeCount = 0;
  const full = mode === "full";
  // landmark depth for indentation in full mode
  const depthOf = new WeakMap<Element, number>();
  const seenText = new Set<string>();

  for (const el of walk(root)) {
    const tag = el.localName;
    if (tag === "script" || tag === "style" || tag === "noscript" || tag === "template" || (tag === "svg" && !isCandidate(el))) continue;
    if (tag === "iframe" || tag === "frame") iframeCount++;
    const parent = el.parentElement;
    const baseDepth = parent ? (depthOf.get(parent) ?? 0) : 0;
    let depth = baseDepth;
    const lm = full ? landmarkRole(el) : null;
    if (lm) {
      if (!isVisible(el)) continue;
      const name = accName(el);
      if (nodes.length < SNAPSHOT_CAP)
        nodes.push({
          role: lm,
          name:
            lm === "main" || lm === "form"
              ? clean(el.getAttribute("aria-label") ?? "", 60)
              : clean(el.getAttribute("aria-label") ?? (lm === "dialog" ? name : ""), 60),
          depth,
        });
      else truncated++;
      depth++;
    }
    depthOf.set(el, depth);

    const lvl = headingLevel(el);
    const cand = isCandidate(el);
    const alert = !cand && (explicitRole(el) === "alert" || explicitRole(el) === "status" || el.getAttribute("aria-live") === "assertive");
    if (cand || lvl) {
      if (!isVisible(el)) continue;
      const role = roleOf(el);
      const name = accName(el);
      if (nodes.length >= SNAPSHOT_CAP) {
        truncated++;
        continue;
      }
      const ref = refFor(el, role, name);
      nodes.push({ ref, role, name, attrs: attrsFor(el, role, name), depth: full ? depth : undefined });
      continue;
    }
    if (alert) {
      const txt = clean((el as HTMLElement).innerText ?? el.textContent, 200);
      if (txt && isVisible(el) && !seenText.has(txt)) {
        seenText.add(txt);
        if (nodes.length < SNAPSHOT_CAP) nodes.push({ role: explicitRole(el) ?? "alert", name: txt, depth: full ? depth : undefined });
        else truncated++;
      }
      continue;
    }
    if (full && (TEXT_TAGS.has(tag) || tag === "img")) {
      if (tag === "img") {
        const alt = clean((el as HTMLImageElement).alt, 80);
        if (alt && isVisible(el) && !el.closest("a,button")) {
          if (nodes.length < SNAPSHOT_CAP) nodes.push({ role: "img", name: alt, depth });
          else truncated++;
        }
        continue;
      }
      const txt = ownText(el);
      if (txt.length < 3) continue;
      if (el.closest("a,button,label,summary,[role=button],[role=link]")) continue;
      const shown = clean(txt, 200);
      if (seenText.has(shown) || !isVisible(el)) continue;
      seenText.add(shown);
      if (nodes.length < SNAPSHOT_CAP) nodes.push({ role: "text", name: shown, depth });
      else truncated++;
    }
  }
  const se = document.scrollingElement ?? document.documentElement;
  return {
    url: location.href,
    title: document.title,
    viewport: { width: innerWidth, height: innerHeight },
    scroll: { x: scrollX, y: scrollY, maxY: Math.max(0, se.scrollHeight - innerHeight) },
    nodes,
    truncated,
    iframeCount,
    ms: Math.round(performance.now() - t0),
  };
}
