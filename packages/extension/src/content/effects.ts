import { firesBeforeInput } from "../common/browser.ts";

/**
 * New tabs and copies the browser refuses because the agent's click is not a real one: passed to the
 * worker, which does them only while a call acts on this tab (background/services/effects.ts).
 */

const send = (message: object): Promise<unknown> => {
  try {
    return chrome.runtime.sendMessage(message);
  } catch {
    return Promise.resolve(); // extension reloaded
  }
};
const openTab = (url: string): void => void send({ helmOpen: 1, url }).catch(() => {});

/** Reports from the hook in the page's own world (background/services/page-hooks.ts). */
export function listenForEffects(): void {
  document.addEventListener("__helm_open", (e) => openTab(String((e as CustomEvent).detail)));
  document.addEventListener("__helm_copy", (e) => {
    let id = "";
    let text = "";
    try {
      const d = JSON.parse(String((e as CustomEvent).detail)) as { id?: unknown; text?: unknown };
      id = String(d.id);
      text = String(d.text ?? "");
    } catch {
      return; // page noise
    }
    const answer = (ok: boolean) => document.dispatchEvent(new CustomEvent("__helm_copied", { detail: `${id} ${ok ? 1 : 0}` }));
    send({ helmCopy: 1, text }).then(
      (r) => answer(r === true),
      () => answer(false),
    );
  });
}

/** Does this target name open a new tab? Not when it names this tab, or a frame that is on the page. */
function opensNewTab(target: string): boolean {
  const t = (target || (document.querySelector("base[target]")?.getAttribute("target") ?? "")).trim();
  if (!t || /^_(self|top|parent)$/i.test(t)) return false;
  return (
    t.startsWith("_") || (t !== window.name && !document.querySelector(`iframe[name="${CSS.escape(t)}"],frame[name="${CSS.escape(t)}"]`))
  );
}

const webUrl = (url: string): boolean => /^https?:\/\//i.test(url);

/** The web address a click event would open in a new tab, or null. */
function newTabUrl(e: MouseEvent): string | null {
  const a = e.composedPath().find((n): n is HTMLAnchorElement => n instanceof HTMLAnchorElement && n.hasAttribute("href"));
  if (!a || a.hasAttribute("download") || !webUrl(a.href)) return null;
  const asked = e.type === "auxclick" ? e.button === 1 : e.ctrlKey || e.metaKey || opensNewTab(a.target);
  return asked ? a.href : null;
}

/** Runs after the page's own listeners, so a link the page handles itself (preventDefault) is left alone. */
function onClick(e: Event): void {
  // a real click is the user's: the browser opens it as always
  if (e.isTrusted || e.defaultPrevented) return;
  const url = newTabUrl(e as MouseEvent);
  if (!url) return;
  e.preventDefault();
  openTab(url);
}

/** A search form that answers in a new tab. One that posts cannot be repeated by address and is left to the browser. */
function onSubmit(e: SubmitEvent): void {
  const form = e.target;
  // sent by a real click or key: the browser opens the tab itself
  if (e.defaultPrevented || navigator.userActivation?.isActive || !(form instanceof HTMLFormElement)) return;
  const by = e.submitter;
  const attr = (name: string) => by?.getAttribute(`form${name}`) ?? form.getAttribute(name) ?? "";
  if (attr("method").toLowerCase() === "post" || attr("method").toLowerCase() === "dialog" || !opensNewTab(attr("target"))) return;
  const url = new URL(attr("action") || location.href, document.baseURI);
  if (!webUrl(url.href)) return;
  const fields = new FormData(form, by as HTMLElement | null);
  url.search = new URLSearchParams([...fields].map(([k, v]) => [k, typeof v === "string" ? v : v.name])).toString();
  e.preventDefault();
  openTab(url.href);
}

let disarm: ReturnType<typeof setTimeout> | undefined;
/** Longest an action may take to get to the click or submit that opens the tab. */
const ARMED_MS = 10_000;

/** Watch for new tabs from here on: an agent action is starting. Registered anew each time, so it runs after the page's listeners. */
export function armNewTabs(): void {
  removeEventListener("click", onClick);
  removeEventListener("auxclick", onClick);
  removeEventListener("submit", onSubmit);
  addEventListener("click", onClick);
  addEventListener("auxclick", onClick);
  addEventListener("submit", onSubmit);
  clearTimeout(disarm);
  disarm = setTimeout(() => {
    removeEventListener("click", onClick);
    removeEventListener("auxclick", onClick);
    removeEventListener("submit", onSubmit);
  }, ARMED_MS);
}

/**
 * Click a link whose page stops the event before it gets to the window. Firefox then blocks the new tab
 * in silence, so it is opened here; Chromium opens it itself. Returns false when the page cancelled the click.
 */
export function clickEvent(el: Element, dispatch: () => boolean): boolean {
  let reached = false;
  const note = () => {
    reached = true;
  };
  let url: string | null = null;
  const look = (e: Event) => {
    url = newTabUrl(e as MouseEvent);
  };
  addEventListener("click", note);
  addEventListener("click", look, true);
  const go = dispatch();
  removeEventListener("click", note);
  removeEventListener("click", look, true);
  if (go && !reached && url && el.isConnected && firesBeforeInput()) openTab(url);
  return go;
}
