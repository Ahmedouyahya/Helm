import { HelmError } from "@helm/shared/errors";
import { parseChord } from "@helm/shared/keys";
import { secretHostMatches } from "@helm/shared/text";
import { abortCheck } from "../cancel.ts";
import {
  accName,
  announce,
  clean,
  deepActiveElement,
  describe,
  isSensitiveField,
  markSecretField,
  resolve,
  roleOf,
  type TargetArgs,
  targetOf,
} from "../dom.ts";
import { type ActionResult, caretToEnd, center, insertText, isTextField, key, mods, nativeSetValue } from "../input.ts";
import { overlay, reveal } from "../overlay.ts";
import { sleep, waitIdle } from "../wait.ts";
import { select } from "./select.ts";

export function editableTarget(el: Element): Element {
  if (isTextField(el) || (el as HTMLElement).isContentEditable || el instanceof HTMLSelectElement) return el;
  // a wrapper/label around the real field
  const inner = el.querySelector("input:not([type=hidden]),textarea,[contenteditable]:not([contenteditable=false])");
  if (inner) return inner;
  if (el instanceof HTMLLabelElement && el.control) return el.control;
  return el;
}

export function insertIntoContentEditable(el: HTMLElement, text: string, clear: boolean): void {
  el.focus();
  const sel = getSelection();
  if (clear) {
    const range = document.createRange();
    range.selectNodeContents(el);
    sel?.removeAllRanges();
    sel?.addRange(range);
    if (!document.execCommand("delete")) el.textContent = "";
  } else {
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    sel?.removeAllRanges();
    sel?.addRange(range);
  }
  if (!document.execCommand("insertText", false, text)) {
    el.textContent = (clear ? "" : (el.textContent ?? "")) + text;
    el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: text }));
  }
}

/**
 * Last check before a saved secret goes into a field, made by the document that receives it: the
 * worker checked the tab's address earlier, and the tab may have gone somewhere else since. The
 * field is then marked, so snapshots and reads show it as *** from now on.
 */
function acceptSecret(el: Element, sites: string[]): void {
  const host = location.hostname;
  const local = host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  if ((location.protocol !== "https:" && !local) || !sites.some((p) => secretHostMatches(host, p)))
    throw new HelmError(
      "DENIED",
      `This secret may not be typed on ${host || "this page"}.`,
      `The user allowed it on: ${sites.join(", ")}.`,
    );
  if (!isTextField(el))
    throw new HelmError("INVALID_ARGS", "A secret can only be typed into a text field.", "Pick the input or textarea itself.");
  markSecretField(el);
}

export async function type(
  t: TargetArgs & { text: string; clear: boolean; submit: boolean; natural?: boolean; shownAs?: string; secretSites?: string[] },
): Promise<ActionResult> {
  const { el: raw, healed } = resolve(t);
  const el = editableTarget(raw);
  if (t.secretSites) acceptSecret(el, t.secretSites);
  await reveal(el);
  await overlay.point(el, "Type");
  const sensitive = isSensitiveField(el);
  const shown = t.shownAs ?? (sensitive ? "•••" : `"${clean(t.text, 40)}"`);
  const desc = describe(el);
  const target = targetOf(el);
  if (el instanceof HTMLSelectElement) {
    const r = await select({ ref: undefined, el, values: [t.text] } as unknown as TargetArgs & { values: string[] });
    return { summary: r.summary, sensitive, target };
  }
  const paced = t.natural && t.text.length <= 400;
  // key events to wrap the insertion in; whitespace other than space has no chord (and must not throw)
  const perKey = (ch: string) => {
    if (!ch) return null;
    try {
      return parseChord(ch === " " ? "Space" : ch).key;
    } catch {
      return null;
    }
  };
  const notes: string[] = [];
  if (isTextField(el)) {
    if (el.disabled || el.readOnly) throw new HelmError("INVALID_ARGS", `${desc} is ${el.disabled ? "disabled" : "read-only"}.`);
    const wasFocused = deepActiveElement() === el;
    el.focus();
    if (t.clear) nativeSetValue(el, "");
    // without clear, type where the caret is if the field already had focus, else append
    else if (!wasFocused) caretToEnd(el);
    // a page may cancel keydown or beforeinput (input masks, length limits): then nothing is inserted
    const typeChunk = (chunk: string, k: ReturnType<typeof perKey>) => {
      const go = k ? key(el, "keydown", k, mods([])) : true;
      const n = go ? insertText(el, chunk) : 0;
      if (k) key(el, "keyup", k, mods([]));
      return n;
    };
    let typed = 0;
    if (paced) {
      const check = abortCheck();
      for (const ch of t.text) {
        check();
        typed += typeChunk(ch, perKey(ch));
        await sleep(overlay.pace(28 + Math.random() * 62));
        if (Math.random() < 0.04) await sleep(overlay.pace(120 + Math.random() * 180));
      }
    } else typed = typeChunk(t.text, perKey(t.text.slice(-1)));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    if (typed < t.text.length)
      notes.push(
        typed === 0
          ? "Note: the page blocked the input (it cancelled the key or input event); the field did not change."
          : `Note: only ${typed} of ${t.text.length} characters went in (maxlength or an input mask).`,
      );
  } else if ((el as HTMLElement).isContentEditable) {
    if (paced) {
      (el as HTMLElement).focus();
      if (t.clear) insertIntoContentEditable(el as HTMLElement, "", true);
      const check = abortCheck();
      for (const ch of t.text) {
        check();
        insertIntoContentEditable(el as HTMLElement, ch, false);
        await sleep(overlay.pace(28 + Math.random() * 62));
      }
    } else insertIntoContentEditable(el as HTMLElement, t.text, t.clear);
  } else {
    throw new HelmError("INVALID_ARGS", `${desc} is not a text field.`, "Pick a textbox/searchbox/contenteditable ref from the snapshot.");
  }
  if (paced) await sleep(80 + Math.random() * 120);
  let submitted = "";
  if (t.submit) {
    announce(target);
    submitted = submitFrom(el);
  }
  await waitIdle();
  return {
    summary: [`Typed ${shown} into ${desc}${submitted ? ` and ${submitted}` : ""}`, ...(healed ? [healed] : []), ...notes].join("\n"),
    sensitive,
    target,
  };
}

/** Why the browser would refuse to submit this form, if it would. */
export function invalidNote(form: HTMLFormElement): string {
  if (form.noValidate || form.checkValidity()) return "";
  const bad = Array.from(form.elements).find((e) => !(e as HTMLInputElement).validity?.valid) as HTMLInputElement | undefined;
  return bad ? `${describe(bad)} is invalid: ${bad.validationMessage}` : "the form is invalid";
}

export function submitFrom(el: Element): string {
  const enter = parseChord("Enter").key;
  const notCancelled = key(el, "keydown", enter, mods([]));
  key(el, "keypress", enter, mods([]));
  key(el, "keyup", enter, mods([]));
  if (!notCancelled) return "pressed Enter";
  const form = (el as HTMLInputElement).form ?? el.closest("form");
  if (form && el.localName !== "textarea") return submitForm(form);
  return "pressed Enter";
}

/**
 * Submit a form the way Enter in one of its fields does: through its default submit button (so the
 * button's name/value is sent and its click handlers run), and not at all when it is invalid.
 */
export function submitForm(form: HTMLFormElement): string {
  const invalid = invalidNote(form);
  if (invalid) return `did not submit - ${invalid}`;
  const submitter = form.querySelector("button[type=submit],input[type=submit],button:not([type])") as HTMLButtonElement | null;
  try {
    form.requestSubmit(submitter && submitter.form === form ? submitter : undefined);
  } catch {
    form.requestSubmit();
  }
  return "submitted the form";
}

/** Typing setup for trusted (CDP) input: focus the field and clear it. */
export async function typeFocus(
  t: TargetArgs & { clear: boolean; secretSites?: string[] },
): Promise<{ x: number; y: number; name: string; role: string; sensitive: boolean; target: { role: string; name: string } }> {
  const { el: raw } = resolve(t);
  const el = editableTarget(raw);
  if (t.secretSites) acceptSecret(el, t.secretSites);
  await reveal(el);
  await overlay.point(el, "Type");
  (el as HTMLElement).focus();
  if (t.clear) {
    if (isTextField(el)) {
      nativeSetValue(el, "");
      el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "deleteContentBackward" }));
    } else if ((el as HTMLElement).isContentEditable) {
      const range = document.createRange();
      range.selectNodeContents(el);
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(range);
      document.execCommand("delete");
    }
  }
  return { ...center(el), name: accName(el), role: roleOf(el), sensitive: isSensitiveField(el), target: targetOf(el) };
}
