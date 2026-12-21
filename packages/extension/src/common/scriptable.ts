const RESTRICTED =
  /^(chrome|brave|edge|about|devtools|view-source|chrome-extension|chrome-search|chrome-untrusted|moz-extension|resource):/i;

/** Pages extensions may script: not blank, browser-internal, extension or store pages. */
export function isScriptable(url: string | undefined): boolean {
  if (!url || url === "about:blank") return false;
  if (RESTRICTED.test(url)) return false;
  return !/^https:\/\/(chrome\.google\.com\/webstore|chromewebstore\.google\.com)/.test(url);
}

/** A page of an installed extension (Helm's own panel among them). */
export const isExtensionPage = (url: string | undefined): boolean => /^(chrome|moz)-extension:\/\//i.test(url ?? "");
