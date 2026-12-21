import { type Modifier, modifierMask, parseChord } from "@helm/shared";
import { laneSignal, sleep, throwIfCancelled } from "../../core/cancellation.ts";
import { cdp } from "../cdp.ts";

/**
 * Trusted input: real mouse and keyboard events through CDP (deep mode).
 * Every event checks the tab's cancellation lane first, so Stop ends a click path or a typing
 * burst mid-sequence instead of after it.
 */

/** A human-paced gap that ends early (with the abort reason) when the call holding the tab is stopped. */
function pause(tabId: number, ms: number): Promise<void> {
  return sleep(ms, laneSignal(tabId));
}

/** Send one input event, unless the call driving the tab was stopped: input must stop mid-sequence. */
function input(tabId: number, method: "Input.dispatchMouseEvent" | "Input.dispatchKeyEvent" | "Input.insertText", params: object) {
  throwIfCancelled(tabId);
  return cdp(tabId, method, params);
}

/** A page on screen takes a move within a frame or two. */
const MOVE_MS = 80;

/**
 * Move the mouse. A tab that is not on screen draws no frames, so Chromium holds the move back and answers
 * after about 5 s; the next press lets it through at once. So wait only as long as a page on screen needs.
 * Returns whether the page has had the move.
 */
async function move(tabId: number, params: object): Promise<boolean> {
  const sent = input(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", ...params }).then(() => true);
  sent.catch(() => {});
  return Promise.race([sent, pause(tabId, MOVE_MS).then(() => false)]);
}

/** Hovers and drags are made of moves: when the first one is held back, the page counts as on screen until the rest is done. */
async function moveThen(tabId: number, first: object, rest?: () => Promise<void>): Promise<void> {
  const asleep = !(await move(tabId, first));
  const awake = (enabled: boolean) => cdp(tabId, "Emulation.setFocusEmulationEnabled", { enabled });
  try {
    if (asleep) {
      await awake(true);
      await move(tabId, first);
    }
    await rest?.();
  } finally {
    if (asleep) await awake(false).catch(() => {});
  }
}

export interface ClickOpts {
  button?: "left" | "right" | "middle";
  clickCount?: number;
  modifiers?: Modifier[];
  pace?: "fast" | "natural";
  /** runs when the pointer is there, right before each press: a last look at what is under it. It may throw. */
  before?: () => Promise<void>;
}

export async function trustedClick(tabId: number, x: number, y: number, o: ClickOpts = {}): Promise<void> {
  const button = o.button ?? "left";
  const modifiers = modifierMask(o.modifiers ?? []);
  const count = o.clickCount ?? 1;
  const natural = o.pace === "natural";
  if (natural) {
    // Approach along a short, slightly curved path instead of teleporting.
    const fromX = x - 40 - Math.random() * 40;
    const fromY = y - 12 + Math.random() * 24;
    const steps = 4;
    for (let i = 1; i <= steps; i++) {
      const p = i / steps;
      const bx = fromX + (x - fromX) * p + Math.sin(p * Math.PI) * (Math.random() * 8 - 4);
      const by = fromY + (y - fromY) * p + (Math.random() * 6 - 3);
      await move(tabId, { x: bx, y: by, modifiers });
      await pause(tabId, 16 + Math.random() * 28);
    }
    await pause(tabId, 50 + Math.random() * 90);
  } else if (!o.before) {
    await move(tabId, { x, y, modifiers });
  }
  const press = async () => {
    for (let i = 1; i <= count; i++) {
      await o.before?.();
      await input(tabId, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button, clickCount: i, modifiers });
      if (natural) await pause(tabId, 45 + Math.random() * 65);
      await input(tabId, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button, clickCount: i, modifiers });
      if (natural && i < count) await pause(tabId, 70 + Math.random() * 60);
    }
  };
  // a last look is worth something only once the page has had the move, also in a tab that is not on screen
  await (o.before ? moveThen(tabId, { x, y, modifiers }, press) : press());
}

export async function trustedMove(tabId: number, x: number, y: number): Promise<void> {
  await moveThen(tabId, { x, y });
}

export async function trustedDrag(
  tabId: number,
  from: { x: number; y: number },
  to: { x: number; y: number },
  before?: ClickOpts["before"],
): Promise<void> {
  await moveThen(tabId, { x: from.x, y: from.y }, async () => {
    await before?.();
    await input(tabId, "Input.dispatchMouseEvent", { type: "mousePressed", x: from.x, y: from.y, button: "left", clickCount: 1 });
    const steps = 8;
    for (let i = 1; i <= steps; i++) {
      const x = from.x + ((to.x - from.x) * i) / steps;
      const y = from.y + ((to.y - from.y) * i) / steps;
      await move(tabId, { x, y, button: "left", buttons: 1 });
    }
    await input(tabId, "Input.dispatchMouseEvent", { type: "mouseReleased", x: to.x, y: to.y, button: "left", clickCount: 1 });
  });
}

export async function trustedText(tabId: number, text: string, pace: "fast" | "natural" = "fast"): Promise<void> {
  if (pace !== "natural" || text.length > 400) {
    await input(tabId, "Input.insertText", { text });
    return;
  }
  // Human pace: insert in small bursts with uneven gaps and the odd pause.
  let i = 0;
  while (i < text.length) {
    const size = 1 + Math.floor(Math.random() * 3);
    const chunk = text.slice(i, i + size);
    await input(tabId, "Input.insertText", { text: chunk });
    i += size;
    await pause(tabId, 26 + Math.random() * 64);
    if (Math.random() < 0.05) await pause(tabId, 140 + Math.random() * 220);
  }
}

export async function trustedKey(tabId: number, chordText: string): Promise<void> {
  const chord = parseChord(chordText);
  const modifiers = modifierMask(chord.modifiers);
  for (const mod of chord.modifiers) {
    const k = parseChord(mod).key;
    await input(tabId, "Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key: k.key,
      code: k.code,
      windowsVirtualKeyCode: k.keyCode,
      modifiers,
    });
  }
  const k = chord.key;
  await input(tabId, "Input.dispatchKeyEvent", {
    type: k.text ? "keyDown" : "rawKeyDown",
    key: k.key,
    code: k.code,
    windowsVirtualKeyCode: k.keyCode,
    text: k.text,
    unmodifiedText: k.text,
    modifiers,
  });
  await input(tabId, "Input.dispatchKeyEvent", { type: "keyUp", key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, modifiers });
  for (const mod of [...chord.modifiers].reverse()) {
    const mk = parseChord(mod).key;
    await input(tabId, "Input.dispatchKeyEvent", { type: "keyUp", key: mk.key, code: mk.code, windowsVirtualKeyCode: mk.keyCode });
  }
}
