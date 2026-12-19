#!/usr/bin/env node
// Panel languages. English (en.json) is the source; every other file mirrors its keys.
//
//   npm run i18n -- --list                       languages and how complete each is
//   npm run i18n -- --check                      fail on broken files (CI runs this)
//   npm run i18n -- --add de --name Deutsch      start a language: copies English to translate
//   npm run i18n -- --add ur --name اردو --rtl   right-to-left languages take --rtl
//   npm run i18n -- --todo de                    keys still in English, as JSON to translate
//
// An agent adding a language: run --add, translate every value in the new file (keep {placeholders}
// and the keys as they are), run --check, then npm run verify. No code change is needed: the panel
// finds language files on its own.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "../packages/extension/src/panel/i18n");
const META = new Set(["_name", "_dir"]);
const EM_DASH = "\u2014";

const read = (code) => JSON.parse(readFileSync(join(DIR, `${code}.json`), "utf8"));
const codes = () =>
  readdirSync(DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -5))
    .sort((a, b) => (a === "en" ? -1 : b === "en" ? 1 : a.localeCompare(b)));
const holes = (s) =>
  [...String(s).matchAll(/\{(\w+)\}/g)]
    .map((m) => m[1])
    .sort()
    .join(",");

/** Problems in one language file against English. Errors break the panel or the rules; warnings do not. */
export function audit(en, other) {
  const errors = [];
  const warnings = [];
  const keys = Object.keys(en).filter((k) => !META.has(k));
  if (typeof other._name !== "string" || !other._name.trim()) errors.push("_name is missing");
  if (other._dir !== "ltr" && other._dir !== "rtl") errors.push('_dir must be "ltr" or "rtl"');
  const missing = keys.filter((k) => !(k in other));
  const extra = Object.keys(other).filter((k) => !META.has(k) && !(k in en));
  if (missing.length)
    warnings.push(`${missing.length} missing (shown in English): ${missing.slice(0, 6).join(", ")}${missing.length > 6 ? ", …" : ""}`);
  if (extra.length) errors.push(`keys English does not have: ${extra.join(", ")}`);
  let same = 0;
  for (const k of keys) {
    if (!(k in other)) continue;
    const v = other[k];
    if (typeof v !== "string") errors.push(`${k}: not a string`);
    else {
      if (holes(v) !== holes(en[k])) errors.push(`${k}: placeholders differ from English (${holes(en[k]) || "none"})`);
      if (v.includes(EM_DASH)) errors.push(`${k}: uses an em dash; use a comma, colon or hyphen`);
      if (v === en[k] && /[a-z]{3}/i.test(v)) same++;
    }
  }
  const done = keys.length ? Math.round(((keys.length - missing.length - same) / keys.length) * 100) : 100;
  return { errors, warnings, missing, same, done };
}

function main(argv) {
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const en = read("en");
  for (const [k, v] of Object.entries(en)) if (String(v).includes(EM_DASH)) throw new Error(`en.json ${k}: em dash`);

  if (argv.includes("--add")) {
    const code = arg("--add");
    if (!code || !/^[a-z]{2,3}(-[A-Z]{2})?$/.test(code)) throw new Error("--add takes a language code such as de, pt-BR or ar");
    if (existsSync(join(DIR, `${code}.json`))) throw new Error(`${code}.json already exists; use --todo ${code} to see what is left`);
    const name = arg("--name") ?? code;
    const out = { _name: name, _dir: argv.includes("--rtl") ? "rtl" : "ltr" };
    for (const [k, v] of Object.entries(en)) if (!META.has(k)) out[k] = v;
    writeFileSync(join(DIR, `${code}.json`), `${JSON.stringify(out, null, 2)}\n`);
    console.log(`Created packages/extension/src/panel/i18n/${code}.json with the English text.`);
    console.log("Translate every value (keep the keys and {placeholders}), then run: npm run i18n -- --check");
    return 0;
  }
  if (argv.includes("--todo")) {
    const code = arg("--todo");
    const other = read(code);
    const todo = {};
    for (const [k, v] of Object.entries(en)) if (!META.has(k) && (!(k in other) || other[k] === v)) todo[k] = v;
    console.log(JSON.stringify(todo, null, 2));
    return 0;
  }
  let failed = false;
  for (const code of codes()) {
    if (code === "en") {
      console.log(`en  ${en._name}: source, ${Object.keys(en).length - META.size} keys`);
      continue;
    }
    const r = audit(en, read(code));
    const head = `${code}  ${read(code)._name ?? "?"}: ${r.done}% translated`;
    console.log(r.same ? `${head} (${r.same} still in English)` : head);
    for (const w of r.warnings) console.log(`    note: ${w}`);
    for (const e of r.errors) console.log(`    error: ${e}`);
    if (r.errors.length) failed = true;
  }
  if (argv.includes("--check") && failed) return 1;
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
