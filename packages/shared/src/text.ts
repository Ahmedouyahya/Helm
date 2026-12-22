/** Small text helpers shared by the content script, SW and bridge. */
export function normalizeText(s: string): string {
  return s
    .replace(/\r\n?/g, "\n")
    .replace(/\u00a0/g, " ")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const LOOSE = /^[\u2012-\u2015\-•·|:,;/()[\]]{1,3}$/;
const OPENS = /^[([•]/;
const CLOSES = /^[)\],;:]/;

/** Pages lay out "ann - 21:13" as three boxes, which read as three lines. Marks alone on a line join their neighbours. */
export function joinMarks(s: string): string {
  const out: string[] = [];
  let open = false;
  for (const line of s.split("\n")) {
    const last = out.length - 1;
    const loose = LOOSE.test(line);
    const attach = last >= 0 && out[last] !== "" && line !== "" && (open || (loose && !OPENS.test(line)));
    if (attach) out[last] += CLOSES.test(line) || OPENS.test(out[last]?.slice(-1) ?? "") ? line : ` ${line}`;
    else out.push(line);
    open = loose && !CLOSES.test(line);
  }
  return out.join("\n");
}

export function capText(s: string, max: number): string {
  if (s.length <= max) return s;
  return `${s.slice(0, max)}\n… [truncated ${s.length - max} chars; pass a ref or a higher maxChars to read more]`;
}

/**
 * Labels of buttons that spend money, move money or destroy data ("Sort order" and "Order history" are not risky),
 * in the languages of the panel and a few more. Word edges are spelled out: \b knows only unaccented letters.
 */
const RISKY = new RegExp(
  `(?<![\\p{L}\\p{M}])(?:${[
    "pay|buy|purchase|place (?:your )?order|submit order|order now|complete order|checkout|check out|transfer|send money|wire|delete|remove account|close account|unsubscribe|confirm payment|subscribe",
    // French
    "payer|acheter|(?:passer|valider|confirmer) (?:la |ma |votre )?commande|commander|virer|virement|transférer|supprimer|effacer|résilier|s['’]abonner|se désabonner|confirmer le paiement",
    // Spanish and Portuguese
    "pagar|comprar|realizar (?:el )?pedido|finalizar (?:a )?compra|(?:fazer|finalizar) pedido|transferir|eliminar|borrar|excluir|apagar|suscribirse|darse de baja",
    // German
    "bezahlen|jetzt zahlen|kaufen|bestellen|überweisen|löschen|kündigen|abonnieren",
    // Italian
    "paga|pagare|acquista|compra|(?:invia|conferma) (?:l['’])?ordine|trasferisci|bonifico|elimina|cancella account|abbonati",
    // Arabic
    "(?:ال)?(?:دفع|شراء|تحويل|حذف)|ادفع|اشتر|اشتري|احذف|حذفه|إلغاء الاشتراك|اشترك",
  ].join("|")})(?![\\p{L}\\p{M}])`,
  "iu",
);
export function isRiskyLabel(label: string): boolean {
  return RISKY.test(label.normalize("NFC"));
}

/** Glob-ish host matcher: "*.bank.com", "paypal.com", "1password.com". */
export function hostMatches(host: string, pattern: string): boolean {
  const p = pattern.trim().toLowerCase();
  const h = host.toLowerCase();
  if (!p) return false;
  if (p.startsWith("*.")) return h === p.slice(2) || h.endsWith(p.slice(1));
  return h === p || h.endsWith(`.${p}`);
}

export const DEFAULT_SENSITIVE_SITES = [
  "paypal.com",
  "*.bank",
  "chase.com",
  "bankofamerica.com",
  "wellsfargo.com",
  "1password.com",
  "bitwarden.com",
  "lastpass.com",
  "accounts.google.com",
  "myaccount.google.com",
];

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

/** How many bytes a base64 string stands for. */
export function base64Size(b64: string): number {
  return Math.floor((b64.length * 3) / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);
}

/** Short human summary of a URL for the activity feed. */
export function shortUrl(u: string, max = 60): string {
  try {
    const url = new URL(u);
    const s = `${url.host}${url.pathname === "/" ? "" : url.pathname}${url.search}`;
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
  } catch {
    return u.length > max ? `${u.slice(0, max - 1)}…` : u;
  }
}

/** Compare dotted versions ("0.10.1" vs "0.9"): negative when a is older, positive when newer. A leading "v" is ignored. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) =>
    v
      .trim()
      .replace(/^v/i, "")
      .split(/[.+-]/)
      .map((p) => Number.parseInt(p, 10) || 0);
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length, 3); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

const IP_HOST = /^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\])$/i;

/**
 * Host matching for secrets, stricter than hostMatches. A plain host matches itself and its "www."
 * form only; subdomains need an explicit "*.example.com". An IP address only matches itself (a
 * pattern "1.1" must not match 10.0.1.1), and a pattern must name a real site, not a shared ending.
 */
export function secretHostMatches(host: string, pattern: string): boolean {
  const h = host.toLowerCase();
  const p = pattern.trim().toLowerCase();
  if (!isSecretSite(p)) return false;
  if (IP_HOST.test(h) || IP_HOST.test(p) || p === "localhost") return h === p;
  if (p.startsWith("*.")) return hostMatches(h, p);
  return h === p || h === `www.${p}`;
}

/**
 * Endings shared by many unrelated owners, which "*." must not cover. Not the whole Public Suffix
 * List: the country second levels people meet most, and the big hosting domains where each
 * subdomain is a different person's site.
 */
const SHARED_SECOND_LEVEL = /^(co|com|net|org|gov|edu|ac|ne|or|go|gob|mil|nic|ltd|plc|sch|nom|biz|info)\.[a-z]{2}$/;
const SHARED_HOSTS = new Set([
  "github.io",
  "gitlab.io",
  "pages.dev",
  "workers.dev",
  "vercel.app",
  "netlify.app",
  "herokuapp.com",
  "web.app",
  "firebaseapp.com",
  "appspot.com",
  "blogspot.com",
  "azurewebsites.net",
  "cloudfront.net",
  "s3.amazonaws.com",
  "glitch.me",
  "repl.co",
  "onrender.com",
  "fly.dev",
  "ngrok.io",
  "ngrok-free.app",
]);

/** True for an ending many unrelated sites share ("co.uk", "github.io"), which no secret may span. */
export function isSharedEnding(host: string): boolean {
  const h = host.trim().toLowerCase();
  return SHARED_SECOND_LEVEL.test(h) || SHARED_HOSTS.has(h);
}

/** A site a secret may be bound to: localhost, an IP, or a host with at least two labels ("*.com", "com", "*.co.uk", "co.uk" are refused). */
export function isSecretSite(pattern: string): boolean {
  const p = pattern.trim().toLowerCase();
  if (p === "localhost" || IP_HOST.test(p)) return true;
  const bare = p.startsWith("*.") ? p.slice(2) : p;
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(bare) && !isSharedEnding(bare);
}
