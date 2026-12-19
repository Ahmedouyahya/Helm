/**
 * Pixels cannot be scrubbed after the fact, so they are masked before: every picture Helm takes
 * (screenshots in every mode, the per-step glance, PDFs) is taken with password, card, one-time
 * code and secret-holding fields painted over in every frame, and the paint removed right after.
 */

import { isSecretValue, scrubSecrets } from "./secrets.ts";

/** Runs in each frame, in the extension's isolated world (the content script's, when it is there). */
function maskFields(attr: string, on: boolean): number {
  const G = globalThis as unknown as { __helmIsSensitive?: (el: Element) => boolean };
  const styleId = `${attr}-style`;
  if (!on) {
    for (const el of document.querySelectorAll(`[${attr}]`)) el.removeAttribute(attr);
    document.getElementById(styleId)?.remove();
    return 0;
  }
  const SENSITIVE_NAME = /passw|pwd|cvv|cvc|csc|secret|token|otp|pin(code)?$|iban|ssn/i;
  const sensitive = (el: Element): boolean => {
    if (G.__helmIsSensitive?.(el)) return true;
    if (el.localName !== "input" && el.localName !== "textarea") return false;
    const i = el as HTMLInputElement;
    const ac = (i.autocomplete || "").toLowerCase();
    return (
      i.type === "password" ||
      ac.includes("cc-") ||
      ac.includes("password") ||
      ac === "one-time-code" ||
      SENSITIVE_NAME.test(i.name || "") ||
      SENSITIVE_NAME.test(i.id || "")
    );
  };
  let n = 0;
  const visit = (root: Document | ShadowRoot, depth: number): void => {
    for (const el of root.querySelectorAll("input, textarea")) {
      if (sensitive(el)) {
        el.setAttribute(attr, "");
        n++;
      }
    }
    if (depth > 4) return;
    for (const host of root.querySelectorAll("*")) if (host.shadowRoot) visit(host.shadowRoot, depth + 1);
  };
  visit(document, 0);
  if (!n) return 0;
  const style = document.createElement("style");
  style.id = styleId;
  // the field keeps its box (layout does not move), its text and caret become invisible, and a hatch shows it was hidden
  style.textContent = `[${attr}]{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important;caret-color:transparent!important;background:repeating-linear-gradient(135deg,#2a2f36 0 6px,#353b44 6px 12px)!important;}[${attr}]::placeholder{color:transparent!important}[${attr}]::selection{background:transparent!important}`;
  (document.head ?? document.documentElement).appendChild(style);
  return n;
}

/** Wait for a frame to be painted with the mask (bounded: background tabs may never paint). */
function painted(): Promise<boolean> {
  return new Promise((resolve) => {
    const done = () => resolve(true);
    setTimeout(done, 60);
    requestAnimationFrame(() => requestAnimationFrame(done));
  });
}

/** Take a picture with sensitive fields masked in every frame of the tab. */
export async function withMasks<T>(tabId: number, take: () => Promise<T>): Promise<T> {
  const attr = `data-helm-m${Math.random().toString(36).slice(2, 8)}`;
  let masked = 0;
  try {
    const res = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: maskFields, args: [attr, true] });
    masked = res.reduce((n, r) => n + (typeof r.result === "number" ? r.result : 0), 0);
    if (masked) await chrome.scripting.executeScript({ target: { tabId }, func: painted }).catch(() => {});
  } catch {
    // a page scripts cannot reach (the PDF viewer, an error page) has no fields to mask
  }
  try {
    return await take();
  } finally {
    if (masked)
      await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: maskFields, args: [attr, false] }).catch(() => {});
  }
}

const SENSITIVE_KEY =
  /passw|pwd|passcode|secret|token|otp|one.?time|cvv|cvc|csc|card.?(number|no)|ccnum|iban|ssn|pin$|^pin|auth|api.?key|private.?key/i;
const HIDDEN = "(redacted by Helm)";

/**
 * Request bodies of captured requests, with credential fields replaced: a login form's body is
 * username=ada&password=..., and the password must not reach the agent through the network log.
 */
export function redactBody(body: string | undefined): string | undefined {
  if (!body) return body;
  // by value as well as by name: a saved secret sent under any field name is hidden after decoding
  return scrubSecrets(redactByName(body));
}

function redactByName(body: string): string {
  const t = body.trim();
  if (t.startsWith("{") || t.startsWith("[")) {
    try {
      const walk = (v: unknown, key = ""): unknown => {
        if (SENSITIVE_KEY.test(key) && (typeof v === "string" || typeof v === "number")) return HIDDEN;
        if (typeof v === "string" && isSecretValue(v)) return HIDDEN;
        if (Array.isArray(v)) return v.map((x) => walk(x, key));
        if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
        return v;
      };
      return JSON.stringify(walk(JSON.parse(t)));
    } catch {
      // cut off at the capture limit, or not JSON after all: fall through to the key=value form
    }
  }
  if (/^[^=&\s]+=[^&]*(&[^=&\s]+=[^&]*)*$/.test(t)) {
    return t
      .split("&")
      .map((pair) => {
        const k = pair.slice(0, pair.indexOf("="));
        let name = k;
        let value = pair.slice(k.length + 1);
        try {
          name = decodeURIComponent(k.replace(/\+/g, " "));
          value = decodeURIComponent(value.replace(/\+/g, " "));
        } catch {}
        return SENSITIVE_KEY.test(name) || isSecretValue(value) ? `${k}=${encodeURIComponent(HIDDEN)}` : pair;
      })
      .join("&");
  }
  // anything else (multipart, partial JSON): hide the value after any credential-looking key
  return body.replace(
    /((?:"|\b)(?:password|passwd|pwd|secret|token|otp|cvv|cvc|api_?key)(?:"|\b)\s*[:=]\s*"?)([^"&\s,}]+)/gi,
    (_m, k: string) => `${k}${HIDDEN}`,
  );
}
