import { HelmError, isSecretSite, secretHostMatches } from "@helm/shared";
import type { SecretInfo } from "../../common/types.ts";

/**
 * Values the user lets the agent type without letting it read them (passwords, card numbers,
 * addresses). A secret is bound to the sites it may be typed on, and every tool result is scrubbed
 * of the values before it leaves the extension.
 */
interface Secret extends SecretInfo {
  value: string;
}

const KEY = "secrets";
export const SECRET_LIMITS = { count: 50, nameChars: 40, valueChars: 2000, noteChars: 120, sites: 12 } as const;
/** Shorter values are not scrubbed from results: "1234" would blank out half of every page. */
const REDACT_MIN_CHARS = 4;

let secrets: Secret[] = [];
/** set when the saved secrets could not be read: nothing can be scrubbed, so nothing may be typed */
let unreadable = false;

/** Loaded once at startup; the executor waits for it before any call runs. */
export const secretsReady: Promise<void> = chrome.storage.local
  .get(KEY)
  .then((got) => {
    const stored = got[KEY];
    if (Array.isArray(stored))
      secrets = stored.filter((s): s is Secret => Boolean(s && typeof s.name === "string" && typeof s.value === "string"));
  })
  .catch(() => {
    unreadable = true;
  });

const info = (s: Secret): SecretInfo => ({ name: s.name, sites: s.sites, ...(s.note ? { note: s.note } : {}) });

/** Names, purposes and sites. Values never leave this module except into a page. */
export function listSecrets(): SecretInfo[] {
  return secrets.map(info);
}

function normalSites(sites: string[]): string[] {
  const out = new Set<string>();
  for (const raw of sites) {
    let s = raw.trim().toLowerCase();
    if (!s) continue;
    // accept a pasted URL as well as a host
    try {
      if (s.includes("://")) s = new URL(s).hostname;
    } catch {
      /* keep as typed; validated below */
    }
    if (!isSecretSite(s))
      throw new HelmError(
        "INVALID_ARGS",
        `"${raw}" is not a site. Use a host like shop.example.com, or *.example.com for its subdomains (not a shared ending like "com" or "co.uk").`,
      );
    out.add(s);
  }
  return [...out].slice(0, SECRET_LIMITS.sites);
}

export async function saveSecret(s: { name: string; value?: string; sites: string[]; note?: string }): Promise<SecretInfo[]> {
  const name = s.name.trim();
  if (!/^[\w .@-]{1,40}$/.test(name)) throw new HelmError("INVALID_ARGS", "Use a short name: letters, digits, spaces, dots, dashes.");
  const sites = normalSites(s.sites);
  if (!sites.length) throw new HelmError("INVALID_ARGS", "Name at least one site this secret may be typed on.");
  const old = secrets.find((x) => x.name.toLowerCase() === name.toLowerCase());
  const value = s.value || old?.value;
  if (!value) throw new HelmError("INVALID_ARGS", "Enter the value.");
  if (value.length > SECRET_LIMITS.valueChars) throw new HelmError("INVALID_ARGS", "That value is too long.");
  if (value.length < REDACT_MIN_CHARS)
    throw new HelmError(
      "INVALID_ARGS",
      `Use at least ${REDACT_MIN_CHARS} characters. Helm cannot hide a shorter value in what it sends back.`,
    );
  if (!old && secrets.length >= SECRET_LIMITS.count) throw new HelmError("INVALID_ARGS", "Too many secrets; delete one first.");
  const next: Secret = { name, value, sites, ...(s.note?.trim() ? { note: s.note.trim().slice(0, SECRET_LIMITS.noteChars) } : {}) };
  secrets = old ? secrets.map((x) => (x === old ? next : x)) : [...secrets, next];
  await chrome.storage.local.set({ [KEY]: secrets });
  return listSecrets();
}

export async function deleteSecret(name: string): Promise<SecretInfo[]> {
  secrets = secrets.filter((s) => s.name !== name);
  await chrome.storage.local.set({ [KEY]: secrets });
  return listSecrets();
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The host of a page a secret could go to: https only, plain http just on this machine. */
const hostOf = (url: string | undefined): string => {
  try {
    const u = new URL(url ?? "");
    return u.protocol === "https:" || (u.protocol === "http:" && LOOPBACK.has(u.hostname)) ? u.hostname : "";
  } catch {
    return "";
  }
};

/**
 * The value of a secret, for typing into a page at `urls` (the tab, and the frame when the field
 * is inside one). Refused unless every one of them is a site the user allowed for this secret, so
 * a page cannot talk the agent into typing a password somewhere else.
 */
export function secretFor(name: string, urls: (string | undefined)[]): { value: string; sites: string[] } {
  if (unreadable)
    throw new HelmError("INTERNAL", "The saved secrets could not be read, so none can be used.", "Reload the Helm extension.");
  const s = secrets.find((x) => x.name.toLowerCase() === name.trim().toLowerCase());
  if (!s) {
    const have = secrets.map((x) => `"${x.name}"`).join(", ");
    throw new HelmError(
      "INVALID_ARGS",
      `There is no secret named "${name}".`,
      have ? `Saved secrets: ${have}.` : "The user has not saved any secrets. They can add one in the Helm panel under Settings.",
    );
  }
  // saved before the minimum existed: it would not be scrubbed from results
  if (s.value.length < REDACT_MIN_CHARS)
    throw new HelmError(
      "DENIED",
      `The secret "${s.name}" is too short for Helm to hide in results.`,
      `Ask the user to save it again with at least ${REDACT_MIN_CHARS} characters, or to type it themselves.`,
    );
  for (const url of urls) {
    const host = hostOf(url);
    if (!host || !s.sites.some((p) => secretHostMatches(host, p)))
      throw new HelmError(
        "DENIED",
        `The secret "${s.name}" may not be typed on ${host || "this page"}.`,
        `The user allowed it on: ${s.sites.join(", ")} (a plain host covers only itself and its www form; *.example.com covers subdomains). Only they can change that, in the Helm panel under Settings.`,
      );
  }
  return { value: s.value, sites: s.sites };
}

/** The ways a value is commonly written out: as is, URL- and form-encoded (either hex case), JSON- and HTML-escaped. */
function encodings(v: string): Set<string> {
  const url = encodeURIComponent(v);
  const every = Array.from(new TextEncoder().encode(v), (b) =>
    /[A-Za-z0-9]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : `%${b.toString(16).toUpperCase().padStart(2, "0")}`,
  ).join("");
  const form = new URLSearchParams({ x: v }).toString().slice(2);
  const lower = (s: string) => s.replace(/%[0-9A-F]{2}/g, (h) => h.toLowerCase());
  const html = v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  return new Set([v, url, lower(url), every, lower(every), form, lower(form), JSON.stringify(v).slice(1, -1), html]);
}

/** True when a value (already decoded) is one of the saved secrets. */
export function isSecretValue(v: string): boolean {
  return v.length >= REDACT_MIN_CHARS && secrets.some((s) => s.value === v);
}

/** Pages shorten long names and cells with "…": hide the start of a value left in front of one. */
function scrubCut(text: string, form: string, mark: string): string {
  return text
    .split("…")
    .map((piece, i, all) => {
      if (i === all.length - 1) return piece;
      for (let n = Math.min(form.length - 1, piece.length); n >= REDACT_MIN_CHARS; n--)
        if (piece.endsWith(form.slice(0, n))) return piece.slice(0, -n) + mark;
      return piece;
    })
    .join("…");
}

/** Replace every saved value that appears in a result with a placeholder naming its secret. */
export function scrubSecrets(text: string): string {
  if (!secrets.length || !text) return text;
  let out = text;
  // longest first, so a short secret inside a longer one does not break up the longer match
  for (const s of [...secrets].sort((a, b) => b.value.length - a.value.length)) {
    if (s.value.length < REDACT_MIN_CHARS) continue;
    const mark = `[secret:${s.name}]`;
    for (const form of encodings(s.value)) {
      if (out.includes(form)) out = out.split(form).join(mark);
      if (out.includes("…")) out = scrubCut(out, form, mark);
    }
  }
  return out;
}
