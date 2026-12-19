import { HelmError } from "@helm/shared";

/**
 * URL patterns shared by network filters and interception rules:
 * - "/regex/flags" is a regular expression,
 * - a pattern with * or ? is a glob over the whole URL,
 * - anything else matches as a substring.
 * Compile once and reuse the matcher; an invalid regex is the agent's error.
 */
export function compileUrlPattern(pattern: string): (url: string) => boolean {
  const re = /^\/(.+)\/([a-z]*)$/.exec(pattern);
  if (re?.[1]) {
    let rx: RegExp;
    try {
      rx = new RegExp(re[1], re[2]);
    } catch (e) {
      throw new HelmError("INVALID_ARGS", `Invalid URL regex ${pattern}: ${(e as Error).message}`);
    }
    return (url) => rx.test(url);
  }
  if (/[*?]/.test(pattern)) {
    const rx = new RegExp(
      `^${pattern
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*/g, ".*")
        .replace(/\?/g, ".")}$`,
    );
    return (url) => rx.test(url);
  }
  return (url) => url.includes(pattern);
}

/** One-off match (filters over a list); prefer compileUrlPattern in loops. Invalid patterns match nothing. */
export function matchUrl(url: string, pattern: string): boolean {
  try {
    return compileUrlPattern(pattern)(url);
  } catch {
    return false;
  }
}
