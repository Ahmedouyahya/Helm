import { isSensitiveField, targetOf } from "./dom.ts";
import { overlay } from "./overlay.ts";

/**
 * The user's own clicks and typing while they record a flow from the panel. Only real (trusted)
 * events count, so Helm's own actions are never recorded as the user's. A sensitive field's value
 * is never sent: the worker stores a {{placeholder}} for it. Runs in every frame of the tab.
 */
let recording = false;
/** What each field held when it was last reported. */
const sent = new WeakMap<Element, string>();
/** The browser answers Enter in a form with a click on its button; that click is the same step. */
let enterAt = 0;
const ENTER_CLICK_MS = 100;

const CLICKABLE =
  "a,button,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=treeitem],[role=checkbox],[role=radio],[role=switch],[role=combobox],input[type=checkbox],input[type=radio],input[type=submit],input[type=button],input[type=reset],input[type=image],[onclick],[tabindex]";
const TEXTY = new Set([
  "text",
  "email",
  "search",
  "url",
  "tel",
  "number",
  "password",
  "date",
  "time",
  "datetime-local",
  "month",
  "week",
  "",
]);
/** Fields set with the pointer: their value is the step, not the clicks. */
const PICKED = new Set(["range", "color"]);
/** Keys that do something on a page by themselves, outside a text field. */
const KEYS = new Set(["Escape", "Enter", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "PageDown", "PageUp"]);

function post(step: Record<string, unknown>): void {
  try {
    chrome.runtime.sendMessage({ helmRecord: 1, step }).catch(() => {});
  } catch {
    recordStop();
  }
}

type Field = HTMLInputElement | HTMLTextAreaElement;
const isTextField = (el: Element): el is Field =>
  el.localName === "textarea" || (el.localName === "input" && TEXTY.has((el as HTMLInputElement).type));
const isPicked = (el: Element): el is HTMLInputElement => el.localName === "input" && PICKED.has((el as HTMLInputElement).type);
/** The whole editable region an element is in, or null. */
function editorOf(el: Element): HTMLElement | null {
  let e = el as HTMLElement | null;
  if (!e?.isContentEditable) return null;
  while (e.parentElement?.isContentEditable) e = e.parentElement;
  return e;
}

/** The element an event is really about: inside a shadow root the event only names the root's host. */
function source(e: Event): Element | null {
  const at = e.composedPath()[0];
  return e.isTrusted && at instanceof Element && !at.closest("helm-overlay") ? at : null;
}

const textOf = (el: Element): string =>
  ("value" in el ? (el as Field).value : ((el as HTMLElement).innerText ?? el.textContent ?? "")).trim();

function typed(el: Element): void {
  const value = textOf(el);
  if (sent.get(el) === value) return;
  sent.set(el, value);
  const sensitive = isSensitiveField(el);
  post({ kind: "type", ...targetOf(el), sensitive, ...(sensitive ? {} : { value: value.slice(0, 2000) }) });
}

/** What was typed but not reported yet, before a step that may read it. */
function flush(): void {
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  if (!el) return;
  const field = isTextField(el) ? el : editorOf(el);
  if (field && dirty.has(field)) typed(field);
}
const dirty = new WeakSet<Element>();
function onInput(e: Event): void {
  const el = source(e);
  if (!el) return;
  dirty.add(isTextField(el) ? el : (editorOf(el) ?? el));
}
function onBlur(e: FocusEvent): void {
  const el = source(e);
  const editor = el && editorOf(el);
  if (editor && dirty.has(editor)) typed(editor);
}

function onClick(e: MouseEvent): void {
  const at = source(e);
  if (!at) return;
  // a click the browser made of a key press in a field, or of a click on a label: the other half is the step
  if (e.detail === 0 && Date.now() - enterAt < ENTER_CLICK_MS) return;
  const el = at.closest(CLICKABLE) ?? at;
  const label = at.closest("label");
  if (label?.control && label.control !== el && (el === label || !el.matches(CLICKABLE))) return;
  // clicking into a field is focus, not a step; the text typed there is
  if (isTextField(el) || isPicked(el) || editorOf(el) || el.localName === "select" || el.localName === "option") return;
  if (el.localName === "input" && (el as HTMLInputElement).type === "file") return;
  // a click on bare page (to close a menu, to select text) is not aimed at anything
  if (el === document.body || el === document.documentElement || (el === at && !el.matches(CLICKABLE) && textOf(el).length > 120)) return;
  flush();
  post({ kind: "click", ...targetOf(el) });
}

function onChange(e: Event): void {
  const el = source(e);
  if (!el) return;
  if (isTextField(el) || isPicked(el)) typed(el);
  else if (el.localName === "select") {
    const values = Array.from((el as HTMLSelectElement).selectedOptions).map((o) => o.textContent?.trim() || o.value);
    post({ kind: "select", ...targetOf(el), values });
  } else if (el.localName === "input" && (el as HTMLInputElement).type === "file") post({ kind: "file", ...targetOf(el) });
}

function onKey(e: KeyboardEvent): void {
  const el = source(e);
  if (!el || e.isComposing || e.repeat) return;
  const editor = editorOf(el);
  const field = isTextField(el) ? el : editor;
  const command = (e.ctrlKey || e.metaKey) && !e.altKey;
  if (field && e.key === "Enter" && !command && !e.shiftKey) {
    if (field.localName === "input") {
      // Enter submits before the field reports its value: record the value first
      enterAt = Date.now();
      typed(field);
      post({ kind: "press", key: "Enter", ...targetOf(field) });
      return;
    }
    // in an editor Enter is a new line, unless the page takes it (a chat that sends)
    const before = textOf(field);
    setTimeout(() => {
      if (!e.defaultPrevented) return;
      if (before && sent.get(field) !== before) {
        sent.set(field, before);
        post({ kind: "type", ...targetOf(field), value: before.slice(0, 2000) });
      }
      post({ kind: "press", key: "Enter", ...targetOf(field) });
    }, 0);
    return;
  }
  // Enter and Space on a button come back as a click
  if (e.key === "Enter" && el.closest("a,button,summary,input")) return;
  const plain = !command && !e.altKey && KEYS.has(e.key) && (!field || e.key === "Escape");
  // shortcuts of the page (Ctrl+K), not those that edit text
  const shortcut = command && /^[a-z0-9/]$/i.test(e.key) && !/^[acvxz]$/i.test(e.key);
  if (!plain && !shortcut) return;
  flush();
  const chord = shortcut ? `${e.ctrlKey ? "Control" : "Meta"}+${e.shiftKey ? "Shift+" : ""}${e.key.toLowerCase()}` : e.key;
  post({ kind: "press", key: chord });
}

const EVENTS: [string, (e: never) => void][] = [
  ["click", onClick],
  ["change", onChange],
  ["input", onInput],
  ["focusout", onBlur],
  ["keydown", onKey],
];

export function recordStart(): { on: boolean } {
  if (!recording) {
    recording = true;
    for (const [type, fn] of EVENTS) document.addEventListener(type, fn as EventListener, true);
  }
  if (window.top === window) overlay.recording(true);
  return { on: true };
}

export function recordStop(): { on: boolean } {
  // what is still in the field when the user presses Save belongs to the flow
  if (recording) flush();
  recording = false;
  for (const [type, fn] of EVENTS) document.removeEventListener(type, fn as EventListener, true);
  overlay.recording(false);
  return { on: false };
}
