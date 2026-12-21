import { HelmError } from "@helm/shared/errors";
import { locateTarget } from "../await.ts";
import {
  accName,
  clean,
  deepActiveElement,
  deepElementFromPoint,
  describe,
  parentOf,
  refFor,
  resolve,
  roleOf,
  shadowRootOf,
  type Target,
  type TargetArgs,
  targetOf,
} from "../dom.ts";
import { type ActionResult, center, focusOn, mouse } from "../input.ts";
import { overlay, reveal } from "../overlay.ts";
import { waitIdle } from "../wait.ts";
import { buttonsOf, defaultButton, editableTarget } from "./type.ts";

/** The element the last synthetic hover entered; the next hover leaves it first, as a real pointer would. */
let hovered: Element | null = null;

export async function hover(t: TargetArgs): Promise<ActionResult> {
  const { el } = await locateTarget(t);
  await reveal(el);
  await overlay.point(el, "Hover");
  const { x, y } = center(el);
  const prev = hovered?.isConnected && hovered !== el ? hovered : null;
  if (prev) {
    for (const type of ["pointerout", "mouseout"]) mouse(prev, type, x, y, { relatedTarget: el });
    // leave events fire on every ancestor the pointer leaves, without bubbling
    for (let n: Element | null = prev; n && !n.contains(el); n = n.parentElement)
      for (const type of ["pointerleave", "mouseleave"]) mouse(n, type, x, y, { bubbles: false, relatedTarget: el });
  }
  for (const type of ["pointerover", "mouseover"]) mouse(el, type, x, y, { relatedTarget: prev });
  // enter events fire on every ancestor the pointer enters, outermost first
  const entered: Element[] = [];
  for (let n: Element | null = el; n && !(prev && n.contains(prev)); n = n.parentElement) entered.unshift(n);
  for (const n of entered) for (const type of ["pointerenter", "mouseenter"]) mouse(n, type, x, y, { bubbles: false, relatedTarget: prev });
  for (const type of ["pointermove", "mousemove"]) mouse(el, type, x, y);
  hovered = el;
  await waitIdle(200, 1500);
  return { summary: `Hovered ${describe(el)}`, target: targetOf(el) };
}

export async function focus(t: TargetArgs): Promise<ActionResult> {
  const { el } = await locateTarget(t);
  await reveal(el);
  focusOn(el as HTMLElement);
  await overlay.point(el, "Focus");
  return { summary: `Focused ${describe(el)}${deepActiveElement() === el ? "" : " (it may not be focusable)"}`, target: targetOf(el) };
}

export async function drag(a: { from: string; to?: string; toX?: number; toY?: number }): Promise<ActionResult> {
  const src = resolve({ ref: a.from }).el;
  await reveal(src);
  const p1 = center(src);
  if (!a.to && (a.toX === undefined || a.toY === undefined)) throw new HelmError("INVALID_ARGS", "Give to (a ref) or toX + toY.");
  const dst = a.to ? resolve({ ref: a.to }).el : deepElementFromPoint(a.toX ?? 0, a.toY ?? 0);
  if (!dst) throw new HelmError("ELEMENT_NOT_FOUND", "Nothing at the drop point.");
  const p2 = a.to ? center(dst) : { x: a.toX ?? 0, y: a.toY ?? 0 };
  await overlay.point(src, "Drag");
  const dt = new DataTransfer();
  mouse(src, "pointerdown", p1.x, p1.y, { buttons: 1 });
  mouse(src, "mousedown", p1.x, p1.y, { buttons: 1 });
  src.dispatchEvent(
    new DragEvent("dragstart", { bubbles: true, cancelable: true, composed: true, dataTransfer: dt, clientX: p1.x, clientY: p1.y }),
  );
  src.dispatchEvent(new DragEvent("drag", { bubbles: true, composed: true, dataTransfer: dt, clientX: p1.x, clientY: p1.y }));
  for (let i = 1; i <= 5; i++) {
    const x = p1.x + ((p2.x - p1.x) * i) / 5;
    const y = p1.y + ((p2.y - p1.y) * i) / 5;
    const over = deepElementFromPoint(x, y) ?? dst;
    mouse(over, "pointermove", x, y, { buttons: 1 });
    mouse(over, "mousemove", x, y, { buttons: 1 });
  }
  await overlay.point(dst, "Drop");
  dst.dispatchEvent(
    new DragEvent("dragenter", { bubbles: true, cancelable: true, composed: true, dataTransfer: dt, clientX: p2.x, clientY: p2.y }),
  );
  dst.dispatchEvent(
    new DragEvent("dragover", { bubbles: true, cancelable: true, composed: true, dataTransfer: dt, clientX: p2.x, clientY: p2.y }),
  );
  dst.dispatchEvent(
    new DragEvent("drop", { bubbles: true, cancelable: true, composed: true, dataTransfer: dt, clientX: p2.x, clientY: p2.y }),
  );
  src.dispatchEvent(new DragEvent("dragend", { bubbles: true, composed: true, dataTransfer: dt, clientX: p2.x, clientY: p2.y }));
  mouse(dst, "pointerup", p2.x, p2.y);
  mouse(dst, "mouseup", p2.x, p2.y);
  await waitIdle();
  return { summary: `Dragged ${describe(src)} to ${describe(dst)}` };
}

/** What a click there counts as a click on: the control itself, also when the target is the icon or text in it. */
export const CONTROL = "a[href],button,summary,label,input,select,textarea,[role],[onclick],[tabindex]";

/** What does something when it, or anything drawn in it, is clicked. */
const PRESSABLE = `a[href],button,summary,label,input,select,textarea,${[
  "button",
  "link",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "treeitem",
  "tab",
  "switch",
  "checkbox",
  "radio",
]
  .map((r) => `[role=${r}]`)
  .join()}`;
/** What may do something, without saying what it is. */
const BOX = '[onclick],[tabindex]:not([tabindex^="-"])';

type Part = [el: Element, name: string];

/** The text of an element without that of the controls in it. */
function ownText(el: Element): string {
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let text = "";
  for (let i = 0; i < 300 && text.length < 300 && walk.nextNode(); i++) {
    const holder = walk.currentNode.parentElement;
    if (holder?.matches("script,style")) continue;
    const inner = holder?.closest(PRESSABLE);
    if (!inner || inner === el || !el.contains(inner)) text += ` ${walk.currentNode.textContent}`;
  }
  return clean(text);
}

/**
 * What a click on this element presses: the nearest control, also from inside a component, and everything around
 * it that reacts to the click as well. Of what is around a control only its own words count, so that "Cancel" in
 * a box about deleting is still a plain button.
 */
function pressedBy(el: Element): { control: Element | null; parts: Part[] } {
  let control: Element | null = null;
  const parts: Part[] = [];
  const boxes: Part[] = [];
  for (let n: Element | null = el; n && n !== document.body; n = n.assignedSlot ?? parentOf(n)) {
    const given = n.hasAttribute("aria-label") || n.hasAttribute("aria-labelledby");
    if (n.matches(PRESSABLE)) {
      parts.push([n, control && !given ? ownText(n) : accName(n)]);
      control ??= n;
      const labelled = n.localName === "label" ? (n as HTMLLabelElement).control : null;
      if (labelled) parts.push([labelled, accName(labelled)]);
    } else if (control) {
      if (given && (n.matches(BOX) || shadowRootOf(control)?.host === n)) boxes.push([n, accName(n)]);
    } else if (n.matches(BOX) || getComputedStyle(n).cursor === "pointer") boxes.push([n, given ? accName(n) : ownText(n)]);
  }
  return { control, parts: [...parts, ...boxes] };
}

/** What Enter in this element presses: the form's default button. A form without one may do anything, so all its buttons. */
function sentWith(el: Element): Element[] {
  const form = (el as HTMLInputElement).form ?? el.closest("form");
  if (!form) return [];
  const button = defaultButton(form);
  return button ? [button] : buttonsOf(form);
}

/**
 * What an action is about to act on, asked before it does: the element, the control it is part of and, with
 * `sends`, the button a form is sent with. With `types` that is the form of the field the text goes to.
 * Without a target it is the point, else the element with the focus.
 */
export async function whatIs(
  t: TargetArgs & { x?: number; y?: number; sends?: boolean; types?: boolean },
): Promise<{ role: string; name: string; names: string[]; refs: string[]; control: string; frame?: boolean }> {
  const aimed = t.ref || t.selector || t.label;
  const at = t.x === undefined || t.y === undefined ? deepActiveElement() : deepElementFromPoint(t.x, t.y);
  const el = aimed ? (await locateTarget(t)).el : at;
  if (!el) return { role: "", name: "", names: [], refs: [], control: "" };
  const pressed = pressedBy(el);
  const parts: Part[] = [...pressed.parts, [el, accName(el)]];
  let control = pressed.control;
  if (t.sends) {
    // text goes to the field in the target, and keys to what has the focus in it
    const active = deepActiveElement();
    const gets = t.types ? editableTarget(el) : aimed && active && el.contains(active) ? active : el;
    if (gets !== el) {
      const inner = pressedBy(gets);
      control = inner.control;
      parts.push(...inner.parts, [gets, accName(gets)]);
    }
    for (const b of [...sentWith(el), ...sentWith(gets)]) parts.push([b, accName(b)]);
  }
  const named = parts.filter(([p, name], i) => name && parts.findIndex(([q, other]) => q === p && other === name) === i);
  // a real click or key goes on into the frame, and what it meets there cannot be told from out here
  const frame = /^i?frame$/i.test(el.tagName);
  const holds = control ?? (frame ? el : null);
  return {
    role: roleOf(control ?? el.closest(CONTROL) ?? el),
    name: accName(el),
    names: named.map(([, name]) => name),
    refs: named.map(([p]) => refFor(p)),
    control: holds ? refFor(holds) : "",
    ...(frame ? { frame } : {}),
  };
}

/** For trusted input and element screenshots: scroll, highlight, return the viewport point. */
/** Where an element is, for trusted (CDP) input and element screenshots. */
export interface Located {
  x: number;
  y: number;
  /** the element's box, clipped to the viewport */
  rect: { x: number; y: number; width: number; height: number };
  dpr: number;
  name: string;
  role: string;
  /** set for an action, which is remembered by what it was aimed at */
  target?: Target;
}

export async function locate(t: TargetArgs & { fx?: string; noScroll?: boolean; quiet?: boolean }): Promise<Located> {
  const { el } = await locateTarget(t, true);
  if (!t.noScroll) await reveal(el);
  if (t.fx) await overlay.point(el, t.fx);
  const r = el.getBoundingClientRect();
  return {
    ...center(el),
    rect: clipToViewport(r),
    dpr: devicePixelRatio,
    name: accName(el),
    role: roleOf(el),
    ...(t.fx ? { target: targetOf(el) } : {}),
  };
}

/** The visible part of a box: an element half off-screen gets the on-screen half, not a shifted full-size box. */
export function clipToViewport(r: { left: number; top: number; right: number; bottom: number }): Located["rect"] {
  const x = Math.max(0, r.left);
  const y = Math.max(0, r.top);
  return { x, y, width: Math.max(0, Math.min(r.right, innerWidth) - x), height: Math.max(0, Math.min(r.bottom, innerHeight) - y) };
}
