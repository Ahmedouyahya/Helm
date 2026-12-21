import { parseChord } from "@helm/shared/keys";
import type { Allowed } from "../../common/risk.ts";
import { locateTarget } from "../await.ts";
import { deepActiveElement, describe, type TargetArgs, targetOf } from "../dom.ts";
import { type ActionResult, focusOn, insertText, isTextField, key, mods, moveFocus, nativeSetValue, scrolling } from "../input.ts";
import { waitIdle } from "../wait.ts";
import { changedError, still } from "./risk.ts";
import { scrollTarget } from "./scroll.ts";
import { submitForm } from "./type.ts";

export async function press(a: TargetArgs & { key: string; repeat?: number; allowed?: Allowed }): Promise<ActionResult> {
  const chord = parseChord(a.key);
  let el: Element = document.body;
  let pinned = false;
  const aimed = Boolean(a.ref || a.selector || a.label);
  if (aimed) {
    el = (await locateTarget(a)).el;
    focusOn(el as HTMLElement);
    // a ref that cannot take focus still gets the keys (a canvas, a key-handling div), not <body>
    const active = deepActiveElement();
    pinned = !active || (active !== el && !el.contains(active));
  } else el = deepActiveElement() ?? document.body;
  const target = aimed ? targetOf(el) : undefined;
  const m = mods(chord.modifiers);
  const k = chord.key;
  const plain = chord.modifiers.length === 0 || (chord.modifiers.length === 1 && chord.modifiers[0] === "Shift");
  for (let i = 0; i < (a.repeat ?? 1); i++) {
    // keys go where focus is now (a key may move it), unless the ref could not take focus
    const at = pinned ? el : (deepActiveElement() ?? el);
    if (!still(at, a.allowed, { sends: true })) throw changedError();
    const go = key(at, "keydown", k, m);
    if (go && (k.text || k.key === "Enter")) key(at, "keypress", k, m);
    if (go) defaultKeyAction(at, k.key, k.text, plain, m);
    key(at, "keyup", k, m);
  }
  await waitIdle();
  return { summary: `Pressed ${a.key}${(a.repeat ?? 1) > 1 ? ` ×${a.repeat}` : ""} on ${describe(el)}`, ...(target ? { target } : {}) };
}

/** Synthetic key events do not trigger browser defaults; emulate the common ones. */
export function defaultKeyAction(el: Element, key: string, text: string | undefined, plain: boolean, m: ReturnType<typeof mods>): void {
  const field = isTextField(el) ? el : null;
  if (key === "Tab") return moveFocus(el, m.shiftKey);
  if (key === "Enter") {
    if (el.localName === "textarea" && field) return void insertText(field, "\n");
    if (field) {
      if (field.form) submitForm(field.form);
      return;
    }
    if (el instanceof HTMLElement && (el.localName === "a" || el.localName === "button" || el.getAttribute("role") === "button"))
      el.click();
    return;
  }
  if (
    key === " " &&
    el instanceof HTMLElement &&
    !field &&
    (el.localName === "button" ||
      el.getAttribute("role") === "button" ||
      (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")))
  ) {
    el.click();
    return;
  }
  if ((m.ctrlKey || m.metaKey) && key.toLowerCase() === "a" && field) {
    field.select();
    return;
  }
  if (field && plain && text && text !== "\r") return void insertText(field, text);
  if (field && (key === "Backspace" || key === "Delete")) {
    const s = field.selectionStart ?? field.value.length;
    const e = field.selectionEnd ?? s;
    const v = field.value;
    let nv: string;
    let caret: number;
    if (s !== e) {
      nv = v.slice(0, s) + v.slice(e);
      caret = s;
    } else if (key === "Backspace") {
      nv = v.slice(0, Math.max(0, s - 1)) + v.slice(s);
      caret = Math.max(0, s - 1);
    } else {
      nv = v.slice(0, s) + v.slice(s + 1);
      caret = s;
    }
    nativeSetValue(field, nv);
    try {
      field.setSelectionRange(caret, caret);
    } catch {
      /* some input types */
    }
    field.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        composed: true,
        inputType: key === "Backspace" ? "deleteContentBackward" : "deleteContentForward",
      }),
    );
    return;
  }
  if (el instanceof HTMLSelectElement && (key === "ArrowDown" || key === "ArrowUp")) {
    const idx = Math.min(el.options.length - 1, Math.max(0, el.selectedIndex + (key === "ArrowDown" ? 1 : -1)));
    if (idx !== el.selectedIndex) {
      el.selectedIndex = idx;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }
    return;
  }
  if (!field && !(el as HTMLElement).isContentEditable) {
    const page = innerHeight * 0.85;
    const by: Record<string, [number, number]> = {
      ArrowDown: [0, 40],
      ArrowUp: [0, -40],
      ArrowLeft: [-40, 0],
      ArrowRight: [40, 0],
      PageDown: [0, page],
      PageUp: [0, -page],
      " ": [0, m.shiftKey ? -page : page],
    };
    const d = by[key];
    const to = scrollTarget();
    const instant = "instant" as ScrollBehavior;
    scrolling(to instanceof Element ? to : null, () => {
      if (d) to.scrollBy({ left: d[0], top: d[1], behavior: instant });
      else if (key === "Home") to.scrollTo({ top: 0, behavior: instant });
      else if (key === "End") to.scrollTo({ top: 1e9, behavior: instant });
    });
  }
}
