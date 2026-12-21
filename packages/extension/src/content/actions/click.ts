import { HelmError } from "@helm/shared/errors";
import type { Modifier } from "@helm/shared/keys";
import type { Allowed } from "../../common/risk.ts";
import { locateTarget } from "../await.ts";
import { abortCheck } from "../cancel.ts";
import { announce, deepElementFromPoint, describe, type TargetArgs, targetOf } from "../dom.ts";
import { clickEvent } from "../effects.ts";
import { type ActionResult, buttonsMask, center, coveredBy, focusOn, mods, mouse } from "../input.ts";
import { overlay, reveal } from "../overlay.ts";
import { sleep, waitIdle } from "../wait.ts";
import { CONTROL, changedError, still } from "./risk.ts";
import { invalidNote } from "./type.ts";

export async function click(
  t: TargetArgs & {
    button?: "left" | "right" | "middle";
    clickCount?: number;
    modifiers?: Modifier[];
    natural?: boolean;
    allowed?: Allowed;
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
  const count = t.clickCount ?? 1;
  const { taken, clicks } = await dispatchClick(el, x, y, t.button ?? "left", count, t.modifiers, t.natural ? "natural" : "fast", () =>
    still(el, t.allowed),
  );
  overlay.ripple();
  await waitIdle(undefined, undefined, true, taken && elsewhere);
  const notes: string[] = [];
  if (healed) notes.push(healed);
  if (invalid) notes.push(`Form not submitted: ${invalid}`);
  if ((el as HTMLButtonElement).disabled) notes.push("Note: the element is disabled; the click may have had no effect.");
  if (clicks < count) notes.push(CHANGED_NOTE);
  if (cover)
    notes.push(`Note: it was covered by ${describe(cover)} - if nothing happened, close the overlay or use deep mode (trusted clicks).`);
  const verb = t.button === "right" ? "Right-clicked" : clicks > 1 ? "Double-clicked" : "Clicked";
  return { summary: [`${verb} ${desc}`, ...notes].join("\n"), target };
}

const CHANGED_NOTE = "Note: the first click changed what is there, so it was clicked once only.";

/** Is this (in) a link to another page of the site? One the page handles itself is a promise to go there. */
function leadsElsewhere(el: Element): boolean {
  const a = el.closest("a[href]");
  if (!(a instanceof HTMLAnchorElement) || /^_blank$/i.test(a.target) || a.hasAttribute("download")) return false;
  return a.origin === location.origin && a.pathname + a.search !== location.pathname + location.search;
}

/**
 * Click an element the way a mouse does. `taken`: the page cancelled the click to handle it itself. `ok` is asked
 * right before each press: a no to the first is an error, a later one ends a double click early.
 */
export async function dispatchClick(
  el: Element,
  x: number,
  y: number,
  button: "left" | "right" | "middle",
  count: number,
  m?: Modifier[],
  pace: "fast" | "natural" = "fast",
  ok: () => boolean = () => true,
): Promise<{ taken: boolean; clicks: number }> {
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
  for (let i = 1; i <= count; i++) {
    if (!ok()) {
      if (i === 1) throw changedError();
      break;
    }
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
  return { taken, clicks };
}

export async function clickAt(a: {
  x: number;
  y: number;
  button?: "left" | "right" | "middle";
  clickCount?: number;
  modifiers?: Modifier[];
  natural?: boolean;
  allowed?: Allowed;
}): Promise<ActionResult> {
  const el = deepElementFromPoint(a.x, a.y);
  if (!el) throw new HelmError("ELEMENT_NOT_FOUND", `Nothing at ${a.x},${a.y} (viewport is ${innerWidth}×${innerHeight}).`);
  const control = el.closest(CONTROL) ?? el;
  const target = targetOf(control);
  await overlay.pointAt(a.x, a.y, "Click");
  announce(target);
  const count = a.clickCount ?? 1;
  const { clicks } = await dispatchClick(el, a.x, a.y, a.button ?? "left", count, a.modifiers, a.natural ? "natural" : "fast", () =>
    still(el, a.allowed),
  );
  overlay.ripple();
  await waitIdle();
  const note = clicks < count ? `\n${CHANGED_NOTE}` : "";
  return { summary: `Clicked ${describe(el)} at ${Math.round(a.x)},${Math.round(a.y)}${note}`, target };
}
