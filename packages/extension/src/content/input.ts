import type { Modifier } from "@helm/shared/keys";
import { controls, deepActiveElement, deepElementFromPoint, isVisible, OVERLAY_TAG, type Target } from "./dom.ts";

export interface ActionResult {
  summary: string;
  /** the element acted on (role and accessible name) */
  target?: Target;
  [k: string]: unknown;
}

export function center(el: Element): { x: number; y: number } {
  const r = el.getBoundingClientRect();
  // clamp into the viewport so coordinates are usable for trusted input
  const x = Math.min(Math.max(r.left + r.width / 2, 1), innerWidth - 1);
  const y = Math.min(Math.max(r.top + Math.min(r.height / 2, 20), 1), innerHeight - 1);
  return { x, y };
}

export function mods(m: Modifier[] | undefined) {
  const s = new Set(m ?? []);
  return { altKey: s.has("Alt"), ctrlKey: s.has("Control"), metaKey: s.has("Meta"), shiftKey: s.has("Shift") };
}

export function mouse(el: Element, type: string, x: number, y: number, extra: MouseEventInit = {}): boolean {
  const Ctor = type.startsWith("pointer") ? PointerEvent : MouseEvent;
  const init: PointerEventInit = {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: x,
    clientY: y,
    view: window,
    ...(type.startsWith("pointer") ? { pointerId: 1, pointerType: "mouse", isPrimary: true } : {}),
    ...extra,
  };
  return el.dispatchEvent(new Ctor(type, init));
}

export function coveredBy(el: Element, x: number, y: number): Element | null {
  let hit = deepElementFromPoint(x, y);
  // Helm's own pill and cards cover nothing of the page's: look at what is under them
  if (hit?.localName === OVERLAY_TAG) {
    const { style } = hit as HTMLElement;
    const was = style.getPropertyValue("display");
    style.setProperty("display", "none", "important");
    hit = deepElementFromPoint(x, y);
    style.setProperty("display", was, "important");
  }
  if (!hit || hit === el || el.contains(hit) || hit.contains(el)) return null;
  // a label for this control is not "covering" it
  if (hit.localName === "label" && (hit as HTMLLabelElement).control === el) return null;
  return hit;
}

export function nativeSetValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
}

export function key(
  el: Element,
  type: "keydown" | "keypress" | "keyup",
  k: { key: string; code: string; keyCode: number },
  m: ReturnType<typeof mods>,
): boolean {
  // legacy listeners still read keyCode/which. They go in through the constructor: a property defined on
  // the event here, in the extension's world, is not there in the page's
  const char = type === "keypress" ? (k.key.length === 1 ? k.key.charCodeAt(0) : k.keyCode) : 0;
  const code = char || k.keyCode;
  return el.dispatchEvent(
    new KeyboardEvent(type, {
      key: k.key,
      code: k.code,
      keyCode: code,
      which: code,
      charCode: char,
      bubbles: true,
      cancelable: true,
      composed: true,
      ...m,
    }),
  );
}

export function isTextField(el: Element): el is HTMLInputElement | HTMLTextAreaElement {
  if (el instanceof HTMLTextAreaElement) return true;
  if (!(el instanceof HTMLInputElement)) return false;
  return !["checkbox", "radio", "submit", "button", "reset", "image", "file", "range", "color", "hidden"].includes(el.type);
}

/**
 * Focus an element and make sure the page hears of it. A window that is not in front moves
 * document.activeElement but holds the focus events back, so a list that opens on focus stayed shut in
 * the background tabs Helm works in.
 */
export function focusOn(el: HTMLElement, options?: FocusOptions): void {
  const from = deepActiveElement();
  let told = false;
  const note = () => {
    told = true;
  };
  el.addEventListener("focus", note, true);
  el.focus?.(options);
  el.removeEventListener("focus", note, true);
  if (told || from === el || deepActiveElement() !== el) return;
  const send = (to: Element, type: string, relatedTarget: Element | null) =>
    to.dispatchEvent(new FocusEvent(type, { bubbles: /(in|out)$/.test(type), composed: true, relatedTarget }));
  if (from && from !== document.body) {
    send(from, "blur", el);
    send(from, "focusout", el);
  }
  send(el, "focus", from);
  send(el, "focusin", from);
}

/** Scroll, and make sure the page hears of it: hidden tabs are not drawn, and scroll events come with drawing. */
export function scrolling(el: Element | null, run: () => void): void {
  if (!document.hidden) return run();
  const boxes: Element[] = [];
  for (let n = el; n; n = n.parentElement ?? ((n.getRootNode() as ShadowRoot).host as Element | undefined) ?? null) boxes.push(n);
  const at = () => [...boxes.map((b) => b.scrollTop + b.scrollLeft), scrollX + scrollY];
  const before = at();
  run();
  const page = document.scrollingElement;
  at().forEach((now, i) => {
    const box = boxes[i];
    if (now === before[i] || box === page) return;
    if (box) box.dispatchEvent(new Event("scroll"));
    else document.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
}

/** What each input whose value has a fixed form takes, as an agent should write it. */
const VALUE_FORMS: Record<string, string> = {
  date: "a date as YYYY-MM-DD",
  time: "a time as HH:MM (24-hour)",
  "datetime-local": "a date and time as YYYY-MM-DDTHH:MM",
  month: "a month as YYYY-MM",
  week: "a week as YYYY-Www, like 2026-W07",
  color: "a color as #rrggbb",
  range: "a number",
  number: "a number like 12 or 3.5",
};

/** Inputs with a picker or a slider instead of a caret: their value is set whole, never typed key by key. */
export function isPickerField(el: Element): el is HTMLInputElement {
  return el instanceof HTMLInputElement && el.type !== "number" && Object.hasOwn(VALUE_FORMS, el.type);
}

/**
 * Why an input would drop this value, or "" when it takes it. Browsers silently empty (or, for colors
 * and sliders, replace) a value in the wrong form, so it is tried on a spare input first.
 */
export function badValue(el: HTMLInputElement, value: string): string {
  const form = VALUE_FORMS[el.type];
  if (!form || !value) return "";
  const spare = document.createElement("input");
  // a slider and a color always hold some value; the same text is judged as a number, or by its form
  spare.type = el.type === "range" ? "number" : el.type;
  spare.value = value;
  const ok = el.type === "color" ? /^#[0-9a-f]{6}$/i.test(value.trim()) : spare.value !== "";
  return ok ? "" : `takes ${form}`;
}

/**
 * Insert text at the caret the way the browser would: beforeinput first (a page may cancel it),
 * then the value, respecting maxlength, then input. Returns how many characters went in.
 */
export function insertText(field: HTMLInputElement | HTMLTextAreaElement, text: string): number {
  const s = field.selectionStart ?? field.value.length;
  const e = field.selectionEnd ?? s;
  const room = field.maxLength >= 0 ? Math.max(0, field.maxLength - (field.value.length - (e - s))) : text.length;
  const data = text.slice(0, room);
  if (!data && text) return 0;
  const go = field.dispatchEvent(
    new InputEvent("beforeinput", { bubbles: true, cancelable: true, composed: true, inputType: "insertText", data }),
  );
  if (!go) return 0;
  nativeSetValue(field, field.value.slice(0, s) + data + field.value.slice(e));
  try {
    field.setSelectionRange(s + data.length, s + data.length);
  } catch {
    /* email/number inputs have no selection API */
  }
  field.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data }));
  return data.length;
}

/** Put the caret at the end of a field (typing without clear appends, like clicking after the text). */
export function caretToEnd(field: HTMLInputElement | HTMLTextAreaElement): void {
  try {
    field.setSelectionRange(field.value.length, field.value.length);
  } catch {
    /* email/number inputs have no selection API */
  }
}

export const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"]),[contenteditable]:not([contenteditable=false])';

/**
 * Tab / Shift+Tab: the browser's sequential focus order. Elements with a positive tabindex come
 * first (ascending), then the rest in document order, including shadow trees; fixed-position
 * elements count (offsetParent is null for them, which is why it is not used here).
 */
export function moveFocus(from: Element | null, back: boolean): void {
  const candidates = Array.from(controls()).filter(
    (e): e is HTMLElement => e instanceof HTMLElement && e.matches(FOCUSABLE) && (e === from || isVisible(e)),
  );
  if (!candidates.length) return;
  const tabIndex = (e: HTMLElement) => Math.max(0, e.tabIndex);
  const positive = candidates.filter((e) => tabIndex(e) > 0).sort((a, b) => tabIndex(a) - tabIndex(b));
  const order = [...positive, ...candidates.filter((e) => tabIndex(e) === 0)];
  const i = from ? order.indexOf(from as HTMLElement) : -1;
  const next = i < 0 ? order[back ? order.length - 1 : 0] : order[(i + (back ? -1 : 1) + order.length) % order.length];
  if (next) focusOn(next);
}

/** The mouse button bit in MouseEvent.buttons: left 1, right 2, middle 4 (not 1 << button). */
export function buttonsMask(button: number): number {
  return button === 0 ? 1 : button === 1 ? 4 : button === 2 ? 2 : 0;
}
