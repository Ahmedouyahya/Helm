import { isTextField } from "../input.ts";

/** The field that text for this element goes into. */
export function editableTarget(el: Element): Element {
  if (isTextField(el) || (el as HTMLElement).isContentEditable || el instanceof HTMLSelectElement) return el;
  // a wrapper/label around the real field
  const inner = el.querySelector("input:not([type=hidden]),textarea,[contenteditable]:not([contenteditable=false])");
  if (inner) return inner;
  if (el instanceof HTMLLabelElement && el.control) return el.control;
  return el;
}

/** The buttons of a form, in the order of the page: also image buttons, and those that name it from outside (form="id"). */
export function buttonsOf(form: HTMLFormElement): HTMLButtonElement[] {
  const all = (form.getRootNode() as Document | ShadowRoot | Element).querySelectorAll<HTMLButtonElement>("button,input");
  return Array.from(all).filter((b) => b.form === form && (b.localName === "button" || /^(submit|image|button)$/.test(b.type)));
}

/** The button Enter in a field of this form presses: its first submit button. */
export function defaultButton(form: HTMLFormElement): HTMLButtonElement | null {
  return buttonsOf(form).find((b) => b.type === "submit" || (b as HTMLElement as HTMLInputElement).type === "image") ?? null;
}
