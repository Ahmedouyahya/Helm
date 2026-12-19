// Panel translations. English is the source and the fallback: a key missing from a language shows
// in English, so a partial translation is still usable. A language is one JSON file in this folder;
// `npm run i18n -- --add <code>` creates it and `npm run i18n -- --check` keeps every file in step.
import en from "./en.json";

export type Key = Exclude<keyof typeof en, "_name" | "_dir">;
type Dict = Record<string, string>;

declare global {
  // the one Vite feature the panel uses: language files loaded on demand
  interface ImportMeta {
    glob<T>(patterns: string | string[], options: { import: "default" }): Record<string, () => Promise<T>>;
  }
}

/** Every language file, loaded only when chosen. */
const files = import.meta.glob<Dict>(["./*.json", "!./en.json"], { import: "default" });

export const LANGS: { code: string; name: string }[] = [{ code: "en", name: en._name }];
/** Names come from each file's _name; filled in by listLanguages(). */
let dict: Dict = en;
let current = "en";

const STORE_KEY = "lang";

/** The codes that have a file, so the picker offers them. */
export function codes(): string[] {
  return ["en", ...Object.keys(files).map((p) => p.slice(2, -5))];
}

/** The best language for this browser among the ones Helm has. */
export function match(wanted: readonly string[], have: readonly string[]): string {
  for (const w of wanted) {
    const l = w.toLowerCase();
    const exact = have.find((c) => c.toLowerCase() === l);
    if (exact) return exact;
    const base = have.find((c) => c.toLowerCase() === l.split("-")[0]);
    if (base) return base;
  }
  return "en";
}

/** Load the chosen language before the first render. Never throws: English always works. */
export async function initLang(): Promise<void> {
  let pick = "auto";
  try {
    pick = ((await chrome.storage.local.get(STORE_KEY))[STORE_KEY] as string | undefined) ?? "auto";
  } catch {}
  const code = pick === "auto" ? match(navigator.languages ?? [navigator.language], codes()) : pick;
  const load = files[`./${code}.json`];
  if (code !== "en" && load) {
    try {
      dict = { ...en, ...(await load()) };
      current = code;
    } catch {}
  }
  document.documentElement.lang = current;
  document.documentElement.dir = dict._dir === "rtl" ? "rtl" : "ltr";
}

/** Names of every language, for the picker (reads each small file once). */
export async function listLanguages(): Promise<{ code: string; name: string }[]> {
  const rest = await Promise.all(
    Object.entries(files).map(async ([p, load]) => ({ code: p.slice(2, -5), name: (await load())._name ?? p.slice(2, -5) })),
  );
  return [...LANGS, ...rest.sort((a, b) => a.name.localeCompare(b.name))];
}

export async function chosenLang(): Promise<string> {
  return ((await chrome.storage.local.get(STORE_KEY))[STORE_KEY] as string | undefined) ?? "auto";
}

/** Switch language: the panel reloads, which is cheaper than keeping every view reactive to it. */
export async function setLang(code: string): Promise<void> {
  await chrome.storage.local.set({ [STORE_KEY]: code });
  location.reload();
}

export function lang(): string {
  return current;
}

/** The text for a key, with {name} placeholders filled in. */
export function t(key: Key, vars?: Record<string, string | number>): string {
  const s = dict[key] ?? (en as Dict)[key] ?? key;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;
}
