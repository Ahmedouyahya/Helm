/** Key chord parsing and key definitions (used for synthetic + CDP trusted key events). */
import { HelmError } from "./errors.ts";

export type Modifier = "Alt" | "Control" | "Meta" | "Shift";

export interface KeyDef {
  key: string;
  code: string;
  keyCode: number;
  /** printable text produced by the key, if any */
  text?: string;
}

export interface Chord {
  modifiers: Modifier[];
  key: KeyDef;
}

const ALIASES: Record<string, string> = {
  ctrl: "Control",
  control: "Control",
  cmd: "Meta",
  command: "Meta",
  meta: "Meta",
  super: "Meta",
  win: "Meta",
  alt: "Alt",
  option: "Alt",
  opt: "Alt",
  shift: "Shift",
  esc: "Escape",
  escape: "Escape",
  return: "Enter",
  enter: "Enter",
  del: "Delete",
  delete: "Delete",
  backspace: "Backspace",
  tab: "Tab",
  space: " ",
  spacebar: " ",
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
  arrowup: "ArrowUp",
  arrowdown: "ArrowDown",
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
  pageup: "PageUp",
  pagedown: "PageDown",
  pgup: "PageUp",
  pgdn: "PageDown",
  home: "Home",
  end: "End",
  insert: "Insert",
};

const NAMED: Record<string, Omit<KeyDef, "key">> = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" },
  Tab: { code: "Tab", keyCode: 9 },
  Escape: { code: "Escape", keyCode: 27 },
  Backspace: { code: "Backspace", keyCode: 8 },
  Delete: { code: "Delete", keyCode: 46 },
  " ": { code: "Space", keyCode: 32, text: " " },
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
  PageUp: { code: "PageUp", keyCode: 33 },
  PageDown: { code: "PageDown", keyCode: 34 },
  Home: { code: "Home", keyCode: 36 },
  End: { code: "End", keyCode: 35 },
  Insert: { code: "Insert", keyCode: 45 },
  Control: { code: "ControlLeft", keyCode: 17 },
  Shift: { code: "ShiftLeft", keyCode: 16 },
  Alt: { code: "AltLeft", keyCode: 18 },
  Meta: { code: "MetaLeft", keyCode: 91 },
};

const PUNCT: Record<string, [string, number]> = {
  "-": ["Minus", 189],
  "=": ["Equal", 187],
  "[": ["BracketLeft", 219],
  "]": ["BracketRight", 221],
  "\\": ["Backslash", 220],
  ";": ["Semicolon", 186],
  "'": ["Quote", 222],
  ",": ["Comma", 188],
  ".": ["Period", 190],
  "/": ["Slash", 191],
  "`": ["Backquote", 192],
};

/** Characters typed with Shift on a US layout, keyed by the shifted character: [code, keyCode]. */
const SHIFTED: Record<string, [string, number]> = {
  "!": ["Digit1", 49],
  "@": ["Digit2", 50],
  "#": ["Digit3", 51],
  $: ["Digit4", 52],
  "%": ["Digit5", 53],
  "^": ["Digit6", 54],
  "&": ["Digit7", 55],
  "*": ["Digit8", 56],
  "(": ["Digit9", 57],
  ")": ["Digit0", 48],
  _: ["Minus", 189],
  "+": ["Equal", 187],
  "{": ["BracketLeft", 219],
  "}": ["BracketRight", 221],
  "|": ["Backslash", 220],
  ":": ["Semicolon", 186],
  '"': ["Quote", 222],
  "<": ["Comma", 188],
  ">": ["Period", 190],
  "?": ["Slash", 191],
  "~": ["Backquote", 192],
};

/** What Shift turns an unshifted character into (US layout). */
const SHIFT_OF: Record<string, string> = Object.fromEntries(
  Object.entries(SHIFTED).map(([shifted, [code]]) => {
    const base = code.startsWith("Digit") ? code.slice(5) : (Object.entries(PUNCT).find(([, [c]]) => c === code)?.[0] ?? "");
    return [base, shifted];
  }),
);

const MODIFIERS: ReadonlySet<string> = new Set<Modifier>(["Alt", "Control", "Meta", "Shift"]);
const isModifier = (k: string): k is Modifier => MODIFIERS.has(k);

export function keyDef(name: string): KeyDef {
  const alias = ALIASES[name.toLowerCase()];
  const key = alias ?? name;
  const named = NAMED[key];
  if (named) return { key, ...named };
  const fn = /^F([1-9]|1\d|2[0-4])$/i.exec(key);
  if (fn) {
    const n = Number(fn[1]);
    return { key: `F${n}`, code: `F${n}`, keyCode: 111 + n };
  }
  if (key.length === 1) {
    const ch = key;
    if (/[a-z]/i.test(ch)) return { key: ch, code: `Key${ch.toUpperCase()}`, keyCode: ch.toUpperCase().charCodeAt(0), text: ch };
    if (/[0-9]/.test(ch)) return { key: ch, code: `Digit${ch}`, keyCode: ch.charCodeAt(0), text: ch };
    const p = PUNCT[ch] ?? SHIFTED[ch];
    if (p) return { key: ch, code: p[0], keyCode: p[1], text: ch };
    return { key: ch, code: "", keyCode: 0, text: ch };
  }
  return { key, code: key, keyCode: 0 };
}

/** Split a chord string into parts. A trailing "+" (after a modifier or alone) is the plus key. */
function chordParts(raw: string): string[] {
  if (raw === "+") return ["+"];
  if (!raw.endsWith("+")) return raw.split("+");
  let head = raw.slice(0, -1);
  if (head.endsWith("+")) head = head.slice(0, -1);
  return head ? [...head.split("+"), "+"] : ["+"];
}

/**
 * Parse "Control+Shift+K", "Meta+a", "Enter", "ctrl+enter", "Shift+1", "Control++".
 * Throws INVALID_ARGS for an empty chord or an unknown modifier.
 */
export function parseChord(input: string): Chord {
  const raw = input.trim();
  if (!raw) throw new HelmError("INVALID_ARGS", 'Empty key. Give a key such as "Enter" or a chord such as "Control+a".');
  const parts = chordParts(raw);
  const mods: Modifier[] = [];
  for (const p of parts.slice(0, -1)) {
    const norm = ALIASES[p.toLowerCase()] ?? p;
    if (!isModifier(norm)) throw new HelmError("INVALID_ARGS", `Unknown modifier "${p}" in "${input}". Use Alt, Control, Meta or Shift.`);
    if (!mods.includes(norm)) mods.push(norm);
  }
  const main = parts[parts.length - 1];
  if (!main) throw new HelmError("INVALID_ARGS", `No key in "${input}".`);
  let def = keyDef(main);
  if (mods.includes("Shift") && def.text) {
    if (/^[a-z]$/.test(def.key)) def = { ...def, key: def.key.toUpperCase(), text: def.key.toUpperCase() };
    else {
      const shifted = SHIFT_OF[def.key];
      if (shifted) def = { ...def, key: shifted, text: shifted };
    }
  }
  // with Control/Meta/Alt the key does not produce text
  if (mods.some((m) => m !== "Shift")) def = { ...def, text: undefined };
  return { modifiers: mods, key: def };
}

/** CDP modifier bitmask: Alt=1, Ctrl=2, Meta=4, Shift=8 */
export function modifierMask(mods: readonly Modifier[]): number {
  let m = 0;
  if (mods.includes("Alt")) m |= 1;
  if (mods.includes("Control")) m |= 2;
  if (mods.includes("Meta")) m |= 4;
  if (mods.includes("Shift")) m |= 8;
  return m;
}
