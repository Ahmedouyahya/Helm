/** Extension pages and the background page live on this scheme in Firefox; the bridge treats such origins differently. */
export const inFirefox = (): boolean => globalThis.location?.protocol === "moz-extension:";

/** The same for content scripts, whose own address is the page's. */
export const contentInFirefox = (): boolean =>
  (globalThis.chrome?.runtime as typeof chrome.runtime | undefined)?.getURL?.("").startsWith("moz-extension:") ?? false;

/** Firefox is the one that fires beforeinput for document.execCommand. */
export const firesBeforeInput = contentInFirefox;
