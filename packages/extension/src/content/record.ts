import { isSensitiveField, targetOf } from "./dom.ts";
import { overlay } from "./overlay.ts";

/**
 * The user's own clicks and typing while they record a flow from the panel. Only real (trusted)
 * events count, so Helm's own actions are never recorded as the user's. A sensitive field's value
 * is never sent: the worker stores a {{placeholder}} for it.
 */
let recording = false;
const sent = new WeakMap<Element, string>();

const CLICKABLE =
  "a,button,summary,label,[role=button],[role=link],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=option],[role=checkbox],[role=radio],[role=switch],input[type=checkbox],input[type=radio],input[type=submit],input[type=button],input[type=reset],[onclick]";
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

function post(step: Record<string, unknown>): void {
  chrome.runtime.sendMessage({ helmRecord: 1, step }).catch(() => {});
}

const isTextField = (el: Element): el is HTMLInputElement | HTMLTextAreaElement =>
  el.localName === "textarea" || (el.localName === "input" && TEXTY.has((el as HTMLInputElement).type));

function typed(el: HTMLInputElement | HTMLTextAreaElement): void {
  const value = el.value;
  if (sent.get(el) === value) return;
  sent.set(el, value);
  const t = targetOf(el);
  const sensitive = isSensitiveField(el);
  post({ kind: "type", role: t.role, name: t.name, sensitive, ...(sensitive ? {} : { value: value.slice(0, 2000) }) });
}

function onClick(e: MouseEvent): void {
  if (!e.isTrusted || !(e.target instanceof Element)) return;
  const el = e.target.closest(CLICKABLE) ?? e.target;
  // clicking into a field is focus, not a step; the text typed there is
  if (isTextField(el) || el.localName === "select" || el.localName === "option") return;
  const t = targetOf(el);
  if (t.name) post({ kind: "click", role: t.role, name: t.name });
}

function onChange(e: Event): void {
  if (!e.isTrusted || !(e.target instanceof Element)) return;
  const el = e.target;
  if (isTextField(el)) typed(el);
  else if (el.localName === "select") {
    const s = el as HTMLSelectElement;
    post({ kind: "select", role: "combobox", name: targetOf(s).name, value: s.selectedOptions[0]?.textContent?.trim() ?? s.value });
  }
}

function onKey(e: KeyboardEvent): void {
  if (!e.isTrusted || e.key !== "Enter" || !(e.target instanceof Element)) return;
  // Enter submits before the field reports its value: record the value first
  if (isTextField(e.target) && e.target.localName === "input") {
    typed(e.target);
    post({ kind: "press", key: "Enter" });
  }
}

export function recordStart(): { on: boolean } {
  if (!recording) {
    recording = true;
    document.addEventListener("click", onClick, true);
    document.addEventListener("change", onChange, true);
    document.addEventListener("keydown", onKey, true);
  }
  overlay.recording(true);
  return { on: true };
}

export function recordStop(): { on: boolean } {
  recording = false;
  document.removeEventListener("click", onClick, true);
  document.removeEventListener("change", onChange, true);
  document.removeEventListener("keydown", onKey, true);
  overlay.recording(false);
  return { on: false };
}
