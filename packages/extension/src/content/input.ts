import type { Modifier } from "@helm/shared/keys";
import { deepElementFromPoint, isVisible, walk } from "./dom.ts";

export interface ActionResult {
  summary: string;
  /** the element acted on (role and accessible name) */
  target?: { role: string; name: string };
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
  const hit = deepElementFromPoint(x, y);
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
  const ev = new KeyboardEvent(type, { key: k.key, code: k.code, bubbles: true, cancelable: true, composed: true, ...m });
  // legacy listeners still read keyCode/which
  Object.defineProperty(ev, "keyCode", { get: () => k.keyCode });
  Object.defineProperty(ev, "which", { get: () => k.keyCode });
  if (type === "keypress") Object.defineProperty(ev, "charCode", { get: () => (k.key.length === 1 ? k.key.charCodeAt(0) : k.keyCode) });
  return el.dispatchEvent(ev);
}

export function isTextField(el: Element): el is HTMLInputElement | HTMLTextAreaElement {
  if (el instanceof HTMLTextAreaElement) return true;
  if (!(el instanceof HTMLInputElement)) return false;
  return !["checkbox", "radio", "submit", "button", "reset", "image", "file", "range", "color", "hidden"].includes(el.type);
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
  const candidates = [...walk(document)].filter(
    (e): e is HTMLElement => e instanceof HTMLElement && e.matches(FOCUSABLE) && (e === from || isVisible(e)),
  );
  if (!candidates.length) return;
  const tabIndex = (e: HTMLElement) => Math.max(0, e.tabIndex);
  const positive = candidates.filter((e) => tabIndex(e) > 0).sort((a, b) => tabIndex(a) - tabIndex(b));
  const order = [...positive, ...candidates.filter((e) => tabIndex(e) === 0)];
  const i = from ? order.indexOf(from as HTMLElement) : -1;
  const next = i < 0 ? order[back ? order.length - 1 : 0] : order[(i + (back ? -1 : 1) + order.length) % order.length];
  next?.focus();
}

/** The mouse button bit in MouseEvent.buttons: left 1, right 2, middle 4 (not 1 << button). */
export function buttonsMask(button: number): number {
  return button === 0 ? 1 : button === 1 ? 4 : button === 2 ? 2 : 0;
}
