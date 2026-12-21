import { HelmError } from "@helm/shared/errors";
import type { Modifier } from "@helm/shared/keys";
import { locateTarget } from "../await.ts";
import { abortCheck } from "../cancel.ts";
import { accName, announce, deepElementFromPoint, describe, type TargetArgs, targetOf } from "../dom.ts";
import { clickEvent } from "../effects.ts";
import { type ActionResult, buttonsMask, center, coveredBy, focusOn, mods, mouse } from "../input.ts";
import { overlay, reveal } from "../overlay.ts";
import { sleep, waitIdle } from "../wait.ts";
import { CONTROL } from "./pointer.ts";
import { invalidNote } from "./type.ts";

export async function click(
  t: TargetArgs & {
    button?: "left" | "right" | "middle";
    clickCount?: number;
    modifiers?: Modifier[];
    natural?: boolean;
    steady?: boolean;
  },
): Promise<ActionResult> {
  const { el, healed } = await locateTarget(t, true);
  await reveal(el);
  const desc = describe(el);
  const target = targetOf(el);
  await overlay.point(el, "Click");
  const { x, y } = center(el);
  const cover = coveredBy(el, x, y);
  const submitter = el.closest("button,input[type=submit],input[type=image]") as HTMLButtonElement | null;
  const invalid = submitter?.type === "submit" && submitter.form && !submitter.formNoValidate ? invalidNote(submitter.form) : "";
  announce(target);
  const elsewhere = leadsElsewhere(el);
  const again = t.steady ? unchanged(el) : undefined;
  const taken = await dispatchClick(
    el,
    x,
    y,
    t.button ?? "left",
    t.clickCount ?? 1,
    t.modifiers,
    t.natural ? "natural" : "fast",
    again?.same,
  );
  overlay.ripple();
  await waitIdle(undefined, undefined, true, taken && elsewhere);
  const notes: string[] = [];
  if (healed) notes.push(healed);
  if (invalid) notes.push(`Form not submitted: ${invalid}`);
  if ((el as HTMLButtonElement).disabled) notes.push("Note: the element is disabled; the click may have had no effect.");
  if (again?.note) notes.push(again.note);
  if (cover)
    notes.push(`Note: it was covered by ${describe(cover)} - if nothing happened, close the overlay or use deep mode (trusted clicks).`);
  const verb = t.button === "right" ? "Right-clicked" : (t.clickCount ?? 1) > 1 ? "Double-clicked" : "Clicked";
  return { summary: [`${verb} ${desc}`, ...notes].join("\n"), target };
}

/** With "Ask before risky clicks" on, the next click of a double click is for what was asked about, not for what the first made of it. */
function unchanged(el: Element): { same: () => boolean; note: string } {
  const control = el.closest(CONTROL) ?? el;
  const name = accName(control);
  const check = {
    note: "",
    same: () => {
      const ok = control.isConnected && accName(control) === name;
      if (!ok) check.note = "Note: the first click changed it, so it was clicked once only.";
      return ok;
    },
  };
  return check;
}

/** Is this (in) a link to another page of the site? One the page handles itself is a promise to go there. */
function leadsElsewhere(el: Element): boolean {
  const a = el.closest("a[href]");
  if (!(a instanceof HTMLAnchorElement) || /^_blank$/i.test(a.target) || a.hasAttribute("download")) return false;
  return a.origin === location.origin && a.pathname + a.search !== location.pathname + location.search;
}

/** Click an element the way a mouse does. Resolves to true when the page cancelled the click to handle it itself. */
export async function dispatchClick(
  el: Element,
  x: number,
  y: number,
  button: "left" | "right" | "middle",
  count: number,
  m?: Modifier[],
  pace: "fast" | "natural" = "fast",
  again: () => boolean = () => true,
): Promise<boolean> {
  let taken = false;
  const natural = pace === "natural";
  const check = abortCheck();
  const b = button === "left" ? 0 : button === "middle" ? 1 : 2;
  const md = mods(m);
  mouse(el, "pointerover", x, y, md);
  mouse(el, "mouseover", x, y, md);
  mouse(el, "pointermove", x, y, md);
  mouse(el, "mousemove", x, y, md);
  if (natural) await sleep(50 + Math.random() * 80);
  let clicks = 0;
  for (let i = 1; i <= count && (i === 1 || again()); i++) {
    clicks = i;
    mouse(el, "pointerdown", x, y, { ...md, button: b, buttons: buttonsMask(b), detail: i });
    mouse(el, "mousedown", x, y, { ...md, button: b, buttons: buttonsMask(b), detail: i });
    if (i === 1 && el instanceof HTMLElement && document.activeElement !== el) {
      const focusable = el.closest("a[href],button,input,select,textarea,[tabindex],[contenteditable]") as HTMLElement | null;
      if (focusable) focusOn(focusable, { preventScroll: true });
    }
    if (natural) await sleep(45 + Math.random() * 70);
    check();
    mouse(el, "pointerup", x, y, { ...md, button: b, detail: i });
    mouse(el, "mouseup", x, y, { ...md, button: b, detail: i });
    if (button === "left") {
      taken = !clickEvent(el, () => mouse(el, "click", x, y, { ...md, button: 0, detail: i }));
    } else if (button === "middle") mouse(el, "auxclick", x, y, { ...md, button: 1, detail: i });
    if (natural && i < count) await sleep(70 + Math.random() * 60);
  }
  if (button === "right") mouse(el, "contextmenu", x, y, { ...md, button: 2 });
  if (clicks >= 2 && button === "left") mouse(el, "dblclick", x, y, { ...md, button: 0, detail: 2 });
  return taken;
}

export async function clickAt(a: {
  x: number;
  y: number;
  button?: "left" | "right" | "middle";
  clickCount?: number;
  modifiers?: Modifier[];
  natural?: boolean;
  steady?: boolean;
}): Promise<ActionResult> {
  const el = deepElementFromPoint(a.x, a.y);
  if (!el) throw new HelmError("ELEMENT_NOT_FOUND", `Nothing at ${a.x},${a.y} (viewport is ${innerWidth}×${innerHeight}).`);
  const control = el.closest(CONTROL) ?? el;
  const target = targetOf(control);
  await overlay.pointAt(a.x, a.y, "Click");
  announce(target);
  const again = a.steady ? unchanged(el) : undefined;
  await dispatchClick(el, a.x, a.y, a.button ?? "left", a.clickCount ?? 1, a.modifiers, a.natural ? "natural" : "fast", again?.same);
  overlay.ripple();
  await waitIdle();
  const note = again?.note ? `\n${again.note}` : "";
  return { summary: `Clicked ${describe(el)} at ${Math.round(a.x)},${Math.round(a.y)}${note}`, target };
}
