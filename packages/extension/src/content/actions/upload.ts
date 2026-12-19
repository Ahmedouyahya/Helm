import { HelmError } from "@helm/shared/errors";
import { describe, resolve, type TargetArgs } from "../dom.ts";
import { type ActionResult, center } from "../input.ts";
import { overlay } from "../overlay.ts";
import { waitIdle } from "../wait.ts";

export async function upload(t: TargetArgs & { files: { name: string; mimeType?: string; base64: string }[] }): Promise<ActionResult> {
  const { el } = resolve(t);
  let input: HTMLInputElement | null = null;
  if (el instanceof HTMLInputElement && el.type === "file") input = el;
  else if (el instanceof HTMLLabelElement && el.control instanceof HTMLInputElement && el.control.type === "file") input = el.control;
  else input = el.querySelector('input[type="file"]');
  const files = t.files.map((f) => {
    const bin = Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0));
    return new File([bin], f.name, { type: f.mimeType ?? "application/octet-stream" });
  });
  const dt = new DataTransfer();
  for (const f of files) dt.items.add(f);
  await overlay.point(input ?? el, "Upload");
  if (input) {
    if (!input.multiple && files.length > 1) throw new HelmError("INVALID_ARGS", "This file input accepts a single file.");
    input.files = dt.files;
    input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    input.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  } else {
    // a drop zone
    const { x, y } = center(el);
    for (const type of ["dragenter", "dragover", "drop"]) {
      el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, dataTransfer: dt, clientX: x, clientY: y }));
    }
  }
  await waitIdle();
  return { summary: `Attached ${files.map((f) => f.name).join(", ")} to ${describe(input ?? el)}${input ? "" : " (dropped)"}` };
}
