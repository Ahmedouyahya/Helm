import { HelmError } from "@helm/shared/errors";
import { isRiskyLabel } from "@helm/shared/text";
import { type Allowed, covers } from "../../common/risk.ts";
import { accName, clean, deepActiveElement, parentOf, refFor, roleOf, shadowRootOf } from "../dom.ts";
import { buttonsOf, defaultButton, editableTarget } from "./forms.ts";

/** What a click there counts as a click on: the control itself, also when the target is the icon or text in it. */
export const CONTROL = "a[href],button,summary,label,input,select,textarea,[role],[onclick],[tabindex]";

const ROLES = "button,link,menuitem,menuitemcheckbox,menuitemradio,option,treeitem,tab,switch,checkbox,radio";
const EDITOR = '[contenteditable]:not([contenteditable="false"])';
/** What does something when it, or anything drawn in it, is clicked. */
const PRESSABLE = `a[href],button,summary,label,input,select,textarea,${EDITOR},${ROLES.split(",")
  .map((r) => `[role=${r}]`)
  .join()}`;
/** What may do something, without saying what it is. */
const BOX = '[onclick],[tabindex]:not([tabindex^="-"])';

type Part = [el: Element, name: string];

const isGiven = (el: Element): boolean => el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby");
/** What an element is called. The text in an editor is what somebody wrote, not its name. */
const nameOf = (el: Element): string => (el.matches(EDITOR) && !isGiven(el) ? "" : accName(el));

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
  let box: Element | null = null;
  const parts: Part[] = [];
  const boxes: Part[] = [];
  for (let n: Element | null = el; n && n !== document.body && n !== document.documentElement; n = n.assignedSlot ?? parentOf(n)) {
    const given = isGiven(n);
    if (n.matches(PRESSABLE)) {
      parts.push([n, control && !given ? ownText(n) : nameOf(n)]);
      control ??= n;
      const labelled = n.localName === "label" ? (n as HTMLLabelElement).control : null;
      if (labelled) parts.push([labelled, nameOf(labelled)]);
    } else if (control) {
      if (given && (n.matches(BOX) || shadowRootOf(control)?.host === n)) boxes.push([n, accName(n)]);
    } else if (n.matches(BOX) || getComputedStyle(n).cursor === "pointer") {
      boxes.push([n, given ? accName(n) : ownText(n)]);
      box = n;
    }
  }
  const page = el === document.body || el === document.documentElement;
  if (!page && !(control?.matches(EDITOR) && control !== el)) boxes.push([el, nameOf(el)]);
  return { control: control ?? box ?? (page ? null : el), parts: [...parts, ...boxes] };
}

/** What Enter in this element presses: the form's default button. A form without one may do anything, so all its buttons. */
function sentWith(el: Element): Part[] {
  const form = (el as HTMLInputElement).form ?? el.closest("form");
  if (!form) return [];
  const button = defaultButton(form);
  return (button ? [button] : buttonsOf(form)).map((b) => [b, accName(b)]);
}

export interface Looked extends Allowed {
  role: string;
  name: string;
  /** every name of what the action presses */
  names: string[];
  frame?: boolean;
}

/**
 * What acting on this element presses: with `sends` (a key) also the button its form is sent with, and with
 * `types` that of the field the text goes to. `aimed`: a key goes to what has the focus inside the element.
 */
export function look(el: Element, o: { sends?: boolean; types?: boolean; aimed?: boolean } = {}): Looked {
  let { control, parts } = pressedBy(el);
  if (o.sends) {
    const active = deepActiveElement();
    const gets = o.types ? editableTarget(el) : o.aimed && active && el.contains(active) ? active : el;
    if (gets !== el) {
      const inner = pressedBy(gets);
      control = inner.control;
      parts = [...parts, ...inner.parts];
    }
    parts = [...parts, ...sentWith(el), ...(gets === el ? [] : sentWith(gets))];
  }
  // a part inside another says nothing new when the name of that one has its words already; a risky one
  // only when that one is risky too ("Pay" in "Pay now", but not "Pay" in "PayPal")
  const says = (other: string, name: string) => other.includes(name) && (!isRiskyLabel(name) || isRiskyLabel(other));
  const named = parts.filter(
    ([p, name], i) => name && !parts.some(([q, other], j) => (q === p ? other === name && j < i : q.contains(p) && says(other, name))),
  );
  const risky = named.filter(([, name]) => isRiskyLabel(name)).map(([p, name]) => ({ name, ref: refFor(p) }));
  // a real click or key goes on into the frame, and what it meets there cannot be told from out here
  const frame = /^i?frame$/i.test(el.tagName);
  if (frame && !risky.length) risky.push({ name: "something inside a frame", ref: refFor(el) });
  return {
    role: roleOf(control ?? el),
    name: nameOf(el),
    names: named.map(([, name]) => name),
    risky,
    control: control ? refFor(control) : "",
    ...(frame ? { frame } : {}),
  };
}

/** Right before a press: is what is there still what was looked at, or allowed by the user? Without `allowed` nobody asks. */
export function still(el: Element, allowed: Allowed | undefined, o: Parameters<typeof look>[1] = {}): boolean {
  return !allowed || covers(allowed, look(el, o));
}

export function changedError(): HelmError {
  return new HelmError(
    "DENIED",
    "What is there changed after it was looked at, so nothing was pressed.",
    "Look at the page and do it again: the user is asked if it needs a yes.",
  );
}
