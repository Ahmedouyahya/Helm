import { HelmError } from "@helm/shared/errors";
import { contentInFirefox } from "../../common/browser.ts";
import type { Allowed } from "../../common/risk.ts";
import { locateTarget } from "../await.ts";
import { isFileInput, takeChooser } from "../chooser.ts";
import { accName, announce, describe, isVisible, roleOf, type TargetArgs } from "../dom.ts";
import { type ActionResult, center } from "../input.ts";
import { overlay } from "../overlay.ts";
import { sleep, waitIdle } from "../wait.ts";
import { dispatchClick } from "./click.ts";
import { still } from "./risk.ts";

export interface UploadFile {
  name: string;
  mimeType?: string;
  base64: string;
}

/** How far up from a button its file field is looked for. */
const NEAR_LEVELS = 4;
/** A page may ask its server something before it opens the chooser. */
const CHOOSER_WAIT_MS = 1_500;

/**
 * Attach files the way the page expects them. Few pages show their file field: most hide it behind a
 * button, make one when the button is clicked, or take a drop. Each way ends in something that can be
 * checked, so this never says a file was attached when the page took nothing.
 */
export async function upload(t: TargetArgs & { files: UploadFile[]; allowed?: Allowed }): Promise<ActionResult> {
  const { el } = await locateTarget(t);
  const files = t.files.map((f) => new File([bytes(f.base64)], f.name, { type: f.mimeType ?? "application/octet-stream" }));
  const names = files.map((f) => f.name).join(", ");

  const direct = fieldOf(el);
  await overlay.point(direct && isVisible(direct) ? direct : el, "Upload");
  let field = direct;
  const button = isButton(el);
  let near = field ? undefined : fieldNear(el);
  // next to a drop area, a field the user can see is another way to upload, not this one
  if (near && !button && isVisible(near)) near = undefined;
  // next to a button, it is where the files go; the button sends them
  if (near && (isVisible(near) || submits(el))) field = near;
  // something to click is clicked first: many pages accept a drop anywhere only to ignore it
  const click = button || Boolean(near) || getComputedStyle(el).cursor === "pointer";
  if (!field && !click && drop(el, files)) return dropped(el, names);
  if (!field && !submits(el)) field = await chooserOf(el, t.allowed);
  field ??= near;
  if (field) {
    attach(field, files);
    await waitIdle();
    const wrong = files.filter((f) => !accepts(field.accept, f)).map((f) => f.name);
    return {
      summary: [
        `Attached ${names} to ${fieldName(field)}`,
        ...(wrong.length ? [`Note: this field asks for ${field.accept}; ${wrong.join(", ")} may be refused.`] : []),
      ].join("\n"),
    };
  }
  if (click && drop(el, files)) return dropped(el, names);
  const fields = [...document.querySelectorAll<HTMLInputElement>('input[type="file"]')].slice(0, 5);
  throw new HelmError(
    "INVALID_ARGS",
    `Nothing was attached: ${describe(el)} opens no file chooser and takes no dropped files.`,
    fields.length
      ? `File fields on this page: ${fields.map((f) => `${fieldName(f)}${f.id ? ` (selector "#${CSS.escape(f.id)}")` : ""}`).join(", ")}.`
      : "If the click opened a menu, take a browser_snapshot and name its upload entry. Otherwise name the page's upload button or drop area.",
  );
}

async function dropped(el: Element, names: string): Promise<ActionResult> {
  await waitIdle();
  return {
    summary: `Dropped ${names} on ${describe(el)}\nIf the page shows no sign of it, it ignored the drop: name its upload button instead.`,
  };
}

/** Large files make this the slow part, so the browser decodes them where it can. */
function bytes(base64: string): Uint8Array<ArrayBuffer> {
  const native = (Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array<ArrayBuffer> }).fromBase64;
  if (native) return native.call(Uint8Array, base64);
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The field the target is, labels or contains. */
function fieldOf(el: Element): HTMLInputElement | undefined {
  if (isFileInput(el)) return el;
  const label = el.closest("label");
  if (label && isFileInput(label.control)) return label.control;
  const inside = el.querySelector('input[type="file"]');
  return isFileInput(inside) ? inside : undefined;
}

/** The one file field in the target's surroundings; two would be a guess. */
function fieldNear(el: Element): HTMLInputElement | undefined {
  let box = el.parentElement;
  for (let i = 0; box && box !== document.documentElement && i < NEAR_LEVELS; i++, box = box.parentElement) {
    const found = box.querySelectorAll<HTMLInputElement>('input[type="file"]');
    if (found.length) return found.length === 1 ? found[0] : undefined;
  }
  return undefined;
}

const isButton = (el: Element): boolean => /^(button|link|menuitem|tab|option)$/.test(roleOf(el));

/** Would a click send a form? Then it is not tried: the form would go without its files. */
function submits(el: Element): boolean {
  const b = el.closest<HTMLButtonElement | HTMLInputElement>("button,input");
  return Boolean(b?.form && /^(submit|image)$/.test(b.type));
}

/** Click the target and see which field the page opens a chooser for. */
async function chooserOf(el: Element, allowed?: Allowed): Promise<HTMLInputElement | undefined> {
  takeChooser();
  const { x, y } = center(el);
  await dispatchClick(el, x, y, "left", 1, undefined, "fast", () => still(el, allowed));
  const until = Date.now() + CHOOSER_WAIT_MS;
  for (;;) {
    const field = takeChooser();
    if (field || Date.now() > until) return field;
    await sleep(50);
  }
}

function transfer(files: File[]): DataTransfer {
  const dt = new DataTransfer();
  for (const f of files) dt.items.add(f);
  return dt;
}

function attach(field: HTMLInputElement, files: File[]): void {
  if (field.disabled) throw new HelmError("INVALID_ARGS", `${fieldName(field)} is disabled, so it takes no files.`);
  if (!field.multiple && files.length > 1)
    throw new HelmError("INVALID_ARGS", `${fieldName(field)} takes one file, not ${files.length}.`, "Attach them one at a time.");
  field.files = transfer(files).files;
  if (field.files?.length !== files.length) throw new HelmError("UNSUPPORTED", `${fieldName(field)} did not take the files.`);
  // a page may leave as soon as it has the file, and take this script's answer with it
  announce({ role: "file field", name: fieldName(field) });
  field.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  field.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
}

/** Drop files on an element, as a drag from the desktop would. True when the page took them. */
function drop(el: Element, files: File[]): boolean {
  const { x, y } = center(el);
  if (contentInFirefox()) return dropFromPage(el, files, x, y);
  const at = { bubbles: true, cancelable: true, composed: true, dataTransfer: transfer(files), clientX: x, clientY: y };
  el.dispatchEvent(new DragEvent("dragenter", at));
  // a page that takes a drop says so by cancelling dragover; without that no browser would deliver one
  const willing = !el.dispatchEvent(new DragEvent("dragover", at));
  if (!willing) {
    el.dispatchEvent(new DragEvent("dragleave", at));
    return false;
  }
  el.dispatchEvent(new DragEvent("drop", at));
  return true;
}

/**
 * Firefox hides files in a drag made by an extension from the page, but not files in a field. So they are
 * handed over in one, and the hook in the page's world makes the drag (background/services/page-hooks.ts).
 */
function dropFromPage(el: Element, files: File[], x: number, y: number): boolean {
  const field = document.createElement("input");
  field.type = "file";
  field.multiple = true;
  field.style.display = "none";
  field.setAttribute("data-helm-files", "");
  let taken = false;
  const answer = (e: Event) => {
    taken = (e as CustomEvent).detail === "1";
  };
  document.addEventListener("__helm_dropped", answer);
  document.documentElement.append(field);
  try {
    field.files = transfer(files).files;
    el.dispatchEvent(new CustomEvent("__helm_drop", { bubbles: true, composed: true, detail: `${x} ${y}` }));
  } finally {
    field.remove();
    document.removeEventListener("__helm_dropped", answer);
  }
  return taken;
}

function accepts(accept: string, f: File): boolean {
  const wanted = accept
    .toLowerCase()
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const name = f.name.toLowerCase();
  const type = f.type.toLowerCase();
  return (
    !wanted.length ||
    wanted.some((w) =>
      w.startsWith(".") ? name.endsWith(w) : w.endsWith("/*") ? type.startsWith(w.slice(0, -1)) : w === "*" || w === type,
    )
  );
}

const fieldName = (f: HTMLInputElement): string => {
  const name = accName(f) || f.name || f.id;
  return name ? `file field "${name.slice(0, 50)}"` : "the page's file field";
};
