import { READ_CAP } from "@helm/shared/constants";
import { HelmError } from "@helm/shared/errors";
import { joinMarks, normalizeText } from "@helm/shared/text";
import {
  accName,
  clean,
  controls,
  cssPath,
  deepQueryAll,
  describe,
  inViewport,
  isCandidate,
  isSensitiveField,
  isVisible,
  refFor,
  resolve,
  roleOf,
  type TargetArgs,
  withText,
} from "./dom.ts";
import { attrsFor } from "./snapshot.ts";

function mainRoot(): { el: Element; source: string } {
  const main = document.querySelector("main,[role=main]");
  if (main && (main as HTMLElement).innerText?.trim().length > 200)
    return { el: main, source: main.localName === "main" ? "<main>" : "[role=main]" };
  const articles = document.querySelectorAll("article");
  if (articles.length === 1 && (articles[0] as HTMLElement).innerText.trim().length > 200)
    return { el: articles[0] as Element, source: "<article>" };
  return { el: document.body ?? document.documentElement, source: "document body" };
}

/** Longest text a regular expression is tried on. */
const MATCH_CAP = 100_000;

export function read(a: TargetArgs & { maxChars?: number; offset?: number; match?: string; value?: boolean }): {
  text: string;
  source: string;
  url: string;
  title: string;
  /** the browser's PDF viewer: the document holds no text of the file */
  pdf: boolean;
  /** asked for: what `match` found, or all of the text, and where that is for the next time */
  value?: string;
  place?: string;
} {
  let el: Element;
  let source: string;
  if (a.ref || a.selector) {
    el = resolve(a).el;
    source = describe(el);
  } else ({ el, source } = mainRoot());
  const raw = (el as HTMLElement).innerText ?? el.textContent ?? "";
  // redact password values that may appear in text (rare, but never echo them)
  const whole = joinMarks(normalizeText(raw));
  const from = a.offset ?? 0;
  const max = a.maxChars ?? READ_CAP;
  const left = whole.length - from - max;
  const text =
    left > 0 ? `${whole.slice(from, from + max)}\n… [truncated ${left} chars; read on with offset:${from + max}]` : whole.slice(from);
  return {
    text: text || "(no readable text)",
    source,
    url: location.href,
    title: document.title,
    pdf: document.contentType === "application/pdf",
    ...(a.value ? { value: picked(normalizeText(raw), a.match), place: a.ref ? cssPath(el) : undefined } : {}),
  };
}

/** Runs in the page, so an expression that never ends hangs that page alone. */
function picked(text: string, match: string | undefined): string {
  if (match === undefined) return text.trim();
  const m = new RegExp(match).exec(text.slice(0, MATCH_CAP));
  return (m?.[1] ?? m?.[0] ?? "").trim();
}

export function find(a: { text: string; exact?: boolean; limit?: number }): { text: string; count: number } {
  const want = a.text.toLowerCase();
  const limit = a.limit ?? 20;
  const seen = new Set<Element>();
  const out: string[] = [];
  let count = 0;
  const hits: { el: Element; matched: string }[] = [];
  const show = ({ el, matched }: { el: Element; matched: string }) => {
    const target =
      el.closest(
        "a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[tabindex],label,h1,h2,h3,h4,h5,h6",
      ) ?? el;
    if (seen.has(target) || !isVisible(target)) return;
    seen.add(target);
    count++;
    if (out.length >= limit) return;
    const role = isCandidate(target) ? roleOf(target) : target.localName.match(/^h\d$/) ? "heading" : "text";
    const ref = refFor(target, role, accName(target));
    const ctx = clean(matched, 120);
    out.push(
      `[${ref}] ${role} "${clean(accName(target) || ctx, 60)}"${inViewport(target) ? "" : " (offscreen)"}${ctx && ctx !== accName(target) ? ` · …${ctx}…` : ""}`,
    );
  };
  const match = (s: string) => (a.exact ? s.toLowerCase() === want : s.toLowerCase().includes(want));
  for (const el of withText(want)) {
    for (let n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType !== 3) continue;
      const t = (n.nodeValue ?? "").trim();
      if (!t) continue;
      if (match(t)) hits.push({ el, matched: t });
    }
  }
  // controls named by something else than their text (placeholder, aria-label, value)
  const named = Array.from(controls(document.body ?? document))
    .filter(isCandidate)
    .map((el) => ({ el, matched: accName(el) }))
    .filter((h) => match(h.matched));
  // both lists are in page order: take whichever comes first
  for (let i = 0, j = 0; i < hits.length || j < named.length; ) {
    const [x, y] = [hits[i], named[j]];
    const second = !x || (y && x.el !== y.el && Boolean(y.el.compareDocumentPosition(x.el) & Node.DOCUMENT_POSITION_FOLLOWING));
    if (second && y) {
      show(y);
      j++;
    } else if (x) {
      show(x);
      i++;
    }
  }
  if (!count) return { text: `No visible text matches "${a.text}".`, count: 0 };
  return {
    text: `${count} match${count === 1 ? "" : "es"}${count > out.length ? ` (showing ${out.length})` : ""}:\n${out.join("\n")}`,
    count,
  };
}

// ───────── extract ─────────

function tables(root: Element): { text: string; count: number } {
  const list = Array.from(root.querySelectorAll("table")).filter(isVisible).slice(0, 20);
  const out = list.map((t, i) => {
    const rows = Array.from(t.rows);
    let headers: string[] = [];
    const headRow = t.tHead?.rows[0] ?? (rows[0] && Array.from(rows[0].cells).every((c) => c.localName === "th") ? rows[0] : undefined);
    if (headRow) headers = uniqueHeaders(Array.from(headRow.cells).map((c, j) => clean(c.innerText, 60) || `col${j + 1}`));
    const bodyRows = rows.filter((r) => r !== headRow);
    const body = bodyRows.slice(0, 200);
    const data = body.map((r) => {
      const cells = Array.from(r.cells).map((c) => clean(c.innerText, 200));
      if (!headers.length) return cells;
      const o: Record<string, string> = {};
      cells.forEach((v, j) => {
        o[headers[j] ?? `col${j + 1}`] = v;
      });
      return o;
    });
    const caption = clean(t.caption?.innerText ?? t.getAttribute("aria-label") ?? "", 80);
    return `Table ${i + 1}${caption ? ` "${caption}"` : ""} (${body.length} rows${bodyRows.length > body.length ? `, first ${body.length} of ${bodyRows.length}` : ""}):\n${JSON.stringify(data, null, 1)}`;
  });
  return { text: out.length ? out.join("\n\n") : "No tables on the page.", count: out.length };
}

function links(root: Element): { text: string; count: number } {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const a of Array.from(root.querySelectorAll("a[href]")) as HTMLAnchorElement[]) {
    if (!isVisible(a) || a.href.startsWith("javascript:")) continue;
    const key = `${a.href}|${accName(a)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(`[${refFor(a, "link", accName(a))}] ${clean(accName(a), 70)} - ${a.href}`);
    if (out.length >= 500) break;
  }
  return { text: out.length ? out.join("\n") : "No links.", count: out.length };
}

function forms(root: Element): { text: string; count: number } {
  const blocks: string[] = [];
  const formEls = Array.from(root.querySelectorAll("form"));
  const describeField = (f: Element) => {
    const role = roleOf(f);
    const name = accName(f);
    const attrs = attrsFor(f, role, name);
    const fieldName = f.getAttribute("name");
    const parts = [`[${refFor(f, role, name)}] ${role} "${clean(name, 50)}"`];
    if (fieldName) parts.push(`name=${fieldName}`);
    for (const [k, v] of Object.entries(attrs)) if (v !== false && v !== "") parts.push(v === true ? k : `${k}="${v}"`);
    return `  ${parts.join(" ")}`;
  };
  const FIELDS = "input:not([type=hidden]),select,textarea,button,[contenteditable]:not([contenteditable=false])";
  for (const [i, f] of formEls.entries()) {
    const fields = Array.from(f.querySelectorAll(FIELDS)).filter(isVisible);
    const hidden = Array.from(f.querySelectorAll("input[type=hidden]"))
      .map((h) => (h as HTMLInputElement).name)
      .filter(Boolean);
    blocks.push(
      `Form ${i + 1}${f.getAttribute("name") ? ` "${f.getAttribute("name")}"` : ""} · ${(f.getAttribute("method") ?? "get").toUpperCase()} ${f.getAttribute("action") ?? location.pathname}\n${fields.map(describeField).join("\n")}${hidden.length ? `\n  hidden: ${hidden.join(", ")}` : ""}`,
    );
  }
  const loose = Array.from(root.querySelectorAll(FIELDS))
    .filter((e) => !e.closest("form") && isVisible(e) && e.localName !== "button")
    .slice(0, 60);
  if (loose.length) blocks.push(`Fields outside forms:\n${loose.map(describeField).join("\n")}`);
  return { text: blocks.length ? blocks.join("\n\n") : "No forms or fields.", count: formEls.length + (loose.length ? 1 : 0) };
}

function meta(): { text: string; count: number } {
  const lines: string[] = [`title: ${document.title}`, `url: ${location.href}`, `lang: ${document.documentElement.lang || "(none)"}`];
  const canon = document.querySelector('link[rel="canonical"]')?.getAttribute("href");
  if (canon) lines.push(`canonical: ${canon}`);
  for (const m of Array.from(document.querySelectorAll("meta[name],meta[property]"))) {
    const k = m.getAttribute("name") ?? m.getAttribute("property") ?? "";
    if (!/^(description|keywords|author|robots|viewport|og:|twitter:|article:|theme-color|generator)/i.test(k)) continue;
    lines.push(`${k}: ${clean(m.getAttribute("content"), 300)}`);
  }
  const h1 = document.querySelector("h1");
  if (h1) lines.push(`h1: ${clean((h1 as HTMLElement).innerText, 200)}`);
  for (const s of Array.from(document.querySelectorAll('script[type="application/ld+json"]')).slice(0, 3))
    lines.push(`ld+json: ${clean(s.textContent, 1500)}`);
  return { text: lines.join("\n"), count: lines.length };
}

function images(root: Element): { text: string; count: number } {
  const out: string[] = [];
  for (const img of Array.from(root.querySelectorAll("img")) as HTMLImageElement[]) {
    if (!isVisible(img)) continue;
    out.push(`${clean(img.alt, 60) || "(no alt)"} - ${img.currentSrc || img.src} · ${img.naturalWidth}×${img.naturalHeight}`);
    if (out.length >= 200) break;
  }
  return { text: out.length ? out.join("\n") : "No images.", count: out.length };
}

/** Compact HTML → Markdown for reading/copying. */
export function toMarkdown(root: Element): string {
  const SKIP = new Set([
    "script",
    "style",
    "noscript",
    "template",
    "svg",
    "canvas",
    "iframe",
    "nav",
    "footer",
    "aside",
    "form",
    "button",
    "select",
    "input",
    "textarea",
    "helm-overlay",
  ]);
  const out: string[] = [];
  const inline = (el: Node): string => {
    if (el.nodeType === 3) return (el.textContent ?? "").replace(/\s+/g, " ");
    if (el.nodeType !== 1) return "";
    const e = el as HTMLElement;
    if (SKIP.has(e.localName) || e.hidden || e.getAttribute("aria-hidden") === "true") return "";
    const inner = () => Array.from(e.childNodes).map(inline).join("");
    switch (e.localName) {
      case "a": {
        const t = inner().trim();
        const href = (e as HTMLAnchorElement).href;
        return t ? (href && !href.startsWith("javascript:") ? `[${t}](${href})` : t) : "";
      }
      case "strong":
      case "b":
        return `**${inner().trim()}**`;
      case "em":
      case "i":
        return `*${inner().trim()}*`;
      case "code":
        return `\`${e.textContent ?? ""}\``;
      case "br":
        return "\n";
      case "img":
        return (e as HTMLImageElement).alt ? `![${(e as HTMLImageElement).alt}](${(e as HTMLImageElement).src})` : "";
      default:
        return inner();
    }
  };
  const block = (el: Element, depth: number) => {
    const e = el as HTMLElement;
    const tag = e.localName;
    if (SKIP.has(tag) || e.hidden || e.getAttribute("aria-hidden") === "true") return;
    if (e.style?.display === "none") return;
    const h = /^h([1-6])$/.exec(tag);
    if (h) return void out.push(`${"#".repeat(Number(h[1]))} ${inline(e).trim()}`, "");
    if (tag === "p" || tag === "figcaption") {
      const t = inline(e).trim();
      if (t) out.push(t, "");
      return;
    }
    if (tag === "pre") return void out.push("```", e.innerText.replace(/\n$/, ""), "```", "");
    if (tag === "blockquote")
      return void out.push(
        ...inline(e)
          .trim()
          .split("\n")
          .map((l) => `> ${l}`),
        "",
      );
    if (tag === "ul" || tag === "ol") {
      let n = 1;
      for (const li of Array.from(e.children)) {
        if (li.localName !== "li") continue;
        const text = Array.from(li.childNodes)
          .filter((c) => !(c.nodeType === 1 && /^(ul|ol)$/.test((c as Element).localName)))
          .map(inline)
          .join("")
          .trim();
        out.push(`${"  ".repeat(depth)}${tag === "ol" ? `${n++}.` : "-"} ${text}`);
        for (const sub of Array.from(li.children)) if (/^(ul|ol)$/.test(sub.localName)) block(sub, depth + 1);
      }
      if (depth === 0) out.push("");
      return;
    }
    if (tag === "table") {
      const rows = Array.from((e as HTMLTableElement).rows).slice(0, 100);
      rows.forEach((r, i) => {
        out.push(
          `| ${Array.from(r.cells)
            .map((c) => clean(c.innerText, 80).replace(/\|/g, "\\|"))
            .join(" | ")} |`,
        );
        if (i === 0)
          out.push(
            `|${Array.from(r.cells)
              .map(() => " --- ")
              .join("|")}|`,
          );
      });
      out.push("");
      return;
    }
    if (tag === "hr") return void out.push("---", "");
    // generic container: recurse, but treat loose inline text as a paragraph
    let buf = "";
    for (const c of Array.from(e.childNodes)) {
      if (
        c.nodeType === 3 ||
        (c.nodeType === 1 && /^(a|span|strong|b|em|i|code|img|br|small|sup|sub|mark|abbr|time|label)$/.test((c as Element).localName))
      ) {
        buf += inline(c);
      } else if (c.nodeType === 1) {
        if (buf.trim()) out.push(buf.trim(), "");
        buf = "";
        block(c as Element, depth);
      }
    }
    if (buf.trim()) out.push(buf.trim(), "");
  };
  block(root, 0);
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function extract(a: TargetArgs & { kind: string }): { text: string; count: number } {
  const root = a.ref || a.selector ? resolve(a).el : (document.body ?? document.documentElement);
  switch (a.kind) {
    case "tables":
      return tables(root);
    case "links":
      return links(root);
    case "forms":
      return forms(root);
    case "meta":
      return meta();
    case "images":
      return images(root);
    case "markdown": {
      const r = a.ref || a.selector ? root : mainRoot().el;
      const md = toMarkdown(r);
      return { text: `# ${document.title}\n\n${md}`, count: md.split("\n").length };
    }
  }
  throw new HelmError("INVALID_ARGS", `Unknown kind ${a.kind}`);
}

// ───────── inspect ─────────

export function inspect(t: TargetArgs): { text: string; name: string } {
  const { el } = resolve(t);
  const he = el as HTMLElement;
  const cs = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  const role = roleOf(el);
  const name = accName(el);
  const ref = refFor(el, role, name);
  const attrs = Array.from(el.attributes)
    .filter((x) => x.name !== "data-helm-ref" && x.name !== "style")
    .map((x) => `  ${x.name}="${clean(isSensitiveField(el) && x.name === "value" ? "***" : x.value, 200)}"`);
  const px = (v: string) => v.replace(/px/g, "");
  const box = (p: string) =>
    `${px(cs.getPropertyValue(`${p}-top`))} ${px(cs.getPropertyValue(`${p}-right`))} ${px(cs.getPropertyValue(`${p}-bottom`))} ${px(cs.getPropertyValue(`${p}-left`))}`;
  const styles = [
    "display",
    "position",
    "visibility",
    "opacity",
    "z-index",
    "color",
    "background-color",
    "font-family",
    "font-size",
    "font-weight",
    "cursor",
    "overflow",
    "pointer-events",
  ].map((p) => `  ${p}: ${clean(cs.getPropertyValue(p), 80)}`);
  const lines = [
    `[${ref}] ${role} "${name}" <${el.localName}>`,
    `selector: ${cssPath(el)}`,
    `visible: ${isVisible(el)} · in viewport: ${inViewport(el)}${he.isContentEditable ? " · contenteditable" : ""}${el.getRootNode() instanceof ShadowRoot ? " · inside shadow DOM" : ""}`,
    `box: x=${Math.round(r.left)} y=${Math.round(r.top)} w=${Math.round(r.width)} h=${Math.round(r.height)} · margin ${box("margin")} · padding ${box("padding")} · border ${px(cs.borderTopWidth)}`,
    "attributes:",
    ...(attrs.length ? attrs : ["  (none)"]),
    "styles:",
    ...styles,
  ];
  if ("value" in el && typeof (el as HTMLInputElement).value === "string")
    lines.push(`value: "${isSensitiveField(el) ? "***" : clean((el as HTMLInputElement).value, 300)}"`);
  const text = clean(he.innerText ?? el.textContent, 500);
  if (text) lines.push(`text: ${text}`);
  return { text: lines.join("\n"), name: `${role} "${clean(name, 40)}"` };
}

// ───────── conditions ─────────

export function bodyText(): string {
  return (document.body?.innerText ?? document.documentElement.textContent ?? "").toLowerCase();
}

export function urlMatches(pattern: string): boolean {
  const m = /^\/(.+)\/([a-z]*)$/.exec(pattern);
  if (m?.[1]) {
    try {
      return new RegExp(m[1], m[2]).test(location.href);
    } catch {
      return false;
    }
  }
  return location.href.includes(pattern);
}

/** Any element matching `selector` (shadow DOM included) is visible: one rule for wait_for and expect. */
function anyVisible(selector: string): boolean {
  return deepQueryAll(selector).some((el) => isVisible(el));
}

export interface Assertion {
  type: "text" | "no_text" | "selector" | "no_selector" | "url" | "title" | "value" | "count";
  value?: string;
  ref?: string;
  selector?: string;
  count?: number;
}

export function expect(list: Assertion[]): { results: { ok: boolean; msg: string }[] } {
  const body = bodyText();
  const results = list.map((a) => {
    const v = a.value ?? "";
    switch (a.type) {
      case "text":
        return { ok: body.includes(v.toLowerCase()), msg: `text "${v}" is on the page` };
      case "no_text":
        return { ok: !body.includes(v.toLowerCase()), msg: `text "${v}" is not on the page` };
      case "selector": {
        const sel = a.selector ?? v;
        return { ok: anyVisible(sel), msg: `${sel} is visible` };
      }
      case "no_selector": {
        const sel = a.selector ?? v;
        return { ok: !anyVisible(sel), msg: `${sel} is absent` };
      }
      case "url":
        return { ok: urlMatches(v), msg: `url matches ${v} (is ${location.href})` };
      case "title":
        return { ok: document.title.toLowerCase().includes(v.toLowerCase()), msg: `title contains "${v}" (is "${document.title}")` };
      case "value": {
        let el: Element;
        try {
          el = resolve({ ref: a.ref, selector: a.selector }).el;
        } catch (e) {
          return { ok: false, msg: `value of ${a.ref ?? a.selector}: ${(e as Error).message}` };
        }
        // only form controls have a value; <li value>, <button value> and <progress> report their text
        const actual = isFormControl(el) ? String(el.value) : clean((el as HTMLElement).innerText, 500);
        return {
          ok: actual === v,
          msg: `value of ${a.ref ?? a.selector} is "${v}" (is "${isSensitiveField(el) ? "***" : clean(actual, 80)}")`,
        };
      }
      case "count": {
        const sel = a.selector ?? v;
        const n = deepQueryAll(sel).filter(isVisible).length;
        return { ok: n === (a.count ?? 0), msg: `${sel} count is ${a.count} (is ${n})` };
      }
    }
    return { ok: false, msg: `unknown assertion ${String((a as { type: string }).type)}` };
  });
  return { results };
}

function isFormControl(el: Element): el is HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement {
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
}

/** Repeated column headers become "Name", "Name_2", … so no column overwrites another. */
export function uniqueHeaders(headers: string[]): string[] {
  const seen = new Map<string, number>();
  return headers.map((h) => {
    const n = (seen.get(h) ?? 0) + 1;
    seen.set(h, n);
    return n === 1 ? h : `${h}_${n}`;
  });
}
