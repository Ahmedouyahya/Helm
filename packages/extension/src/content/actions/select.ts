import { HelmError } from "@helm/shared/errors";
import { locateTarget } from "../await.ts";
import { clean, deepQueryAll, describe, isVisible, type TargetArgs, targetOf } from "../dom.ts";
import { type ActionResult, center } from "../input.ts";
import { overlay, reveal } from "../overlay.ts";
import { sleep, waitIdle } from "../wait.ts";
import { dispatchClick } from "./click.ts";
import { look } from "./risk.ts";

export async function select(t: TargetArgs & { values: string[]; el?: Element; asks?: boolean }): Promise<ActionResult> {
  const el = t.el ?? (await locateTarget(t, true)).el;
  await reveal(el);
  await overlay.point(el, "Select");
  const want = t.values.map((v) => v.trim().toLowerCase());
  const target = targetOf(el);
  if (el instanceof HTMLSelectElement) {
    const picked: string[] = [];
    for (const o of Array.from(el.options)) {
      // a disabled option cannot be chosen by the user either
      const hit = !o.disabled && (want.includes(o.value.toLowerCase()) || want.includes(norm(o.label || o.text)));
      if (el.multiple) o.selected = hit;
      else if (hit && !picked.length) {
        el.value = o.value;
        o.selected = true;
      }
      if (hit) picked.push(o.label || o.text);
    }
    if (!picked.length) {
      const opts = Array.from(el.options)
        .map((o) => `"${o.label || o.text}"`)
        .slice(0, 20)
        .join(", ");
      throw new HelmError("INVALID_ARGS", `No option matches ${t.values.map((v) => `"${v}"`).join(", ")}. Options: ${opts}`);
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    await waitIdle();
    return { summary: `Selected ${picked.map((p) => `"${clean(p, 30)}"`).join(", ")} in ${describe(el)}`, target };
  }
  // custom combobox/listbox: open it, then click the matching option
  if (t.asks) mayPress(el);
  const { x, y } = center(el);
  await dispatchClick(el, x, y, "left", 1);
  await sleep(150);
  const picked: string[] = [];
  const options = visibleOptions(el);
  for (const v of want) {
    const opt = options.find((o) => norm(o.textContent ?? "") === v || o.getAttribute("data-value")?.toLowerCase() === v);
    if (!opt) continue;
    if (t.asks) mayPress(opt);
    const c = center(opt);
    await dispatchClick(opt, c.x, c.y, "left", 1);
    picked.push(clean(opt.textContent, 30));
    await sleep(80);
  }
  if (!picked.length)
    throw new HelmError(
      "ELEMENT_NOT_FOUND",
      `Could not find option(s) ${t.values.join(", ")} after opening ${describe(el)}.`,
      "Click the control, take a snapshot, then click the option ref.",
    );
  await waitIdle();
  return { summary: `Selected ${picked.map((p) => `"${p}"`).join(", ")} in ${describe(el)}`, target };
}

/** The user is asked before a click on something like "Delete", and only browser_click asks. */
function mayPress(el: Element): void {
  const [risk] = look(el).risky;
  if (risk)
    throw new HelmError(
      "DENIED",
      `The user is asked before a click on "${clean(risk.name, 60)}", so browser_select does not click it.`,
      "Click it with browser_click: the user is asked then.",
    );
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

const OPTION = "[role=option],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox]";

/**
 * Options a custom combobox opened: inside the popup it points to (aria-controls / aria-owns) when it
 * says, else any visible option-like element, with plain <li> only inside a listbox or menu, so a
 * navigation list item with the same text is never clicked by mistake.
 */
function visibleOptions(control: Element): Element[] {
  const ids = `${control.getAttribute("aria-controls") ?? ""} ${control.getAttribute("aria-owns") ?? ""}`
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const popups = ids.map((id) => document.getElementById(id)).filter((p): p is HTMLElement => Boolean(p));
  const scoped = popups.flatMap((p) => [...p.querySelectorAll(`${OPTION},li`)]);
  const all = scoped.length ? scoped : deepQueryAll(`${OPTION},[role=listbox] li,[role=menu] li`);
  return all.filter((o) => isVisible(o) && o.getAttribute("aria-disabled") !== "true");
}
