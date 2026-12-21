import { accName, clean, controls, deepQueryAll, isCandidate, isSensitiveField, isVisible, roleOf } from "./dom.ts";

/** What site memory keeps of a page's shape: names only, never a value. */
export interface PageOutline {
  /** names of the form fields, in page order */
  fields: string[];
  /** entries of the site's own menu, with where they lead */
  menu: { name: string; url: string }[];
  /** HTTP status of the page, when the browser tells */
  status?: number;
  title: string;
  url: string;
}

const MENU = 'nav a[href],[role="navigation"] a[href],[role="menubar"] a[href],header a[href]';
const FIELD_ROLES = new Set(["textbox", "searchbox", "combobox", "listbox", "spinbutton", "slider", "checkbox", "radio", "switch"]);
const FIELDS_MAX = 12;
const MENU_MAX = 60;

export function pageOutline(): PageOutline {
  const fields: string[] = [];
  for (const el of controls()) {
    if (fields.length >= FIELDS_MAX) break;
    if (!isCandidate(el) || !FIELD_ROLES.has(roleOf(el)) || !isVisible(el)) continue;
    const name = accName(el);
    // a field without a name of its own may be named by what is in it
    if (name && !("value" in el && (el as HTMLInputElement).value === name) && !fields.includes(name)) fields.push(name);
    else if (!name && isSensitiveField(el)) fields.push("password");
  }
  const menu: PageOutline["menu"] = [];
  for (const el of deepQueryAll(MENU).slice(0, MENU_MAX)) {
    const url = (el as HTMLAnchorElement).href;
    // a menu that opens on hover is still the site's menu, so what is hidden counts too
    const name = clean(accName(el) || el.textContent, 60);
    if (name && /^https?:/.test(url) && !/log-?out|sign-?out|délog|déconn/i.test(`${name} ${url}`)) menu.push({ name, url });
  }
  const nav = performance.getEntriesByType?.("navigation")[0] as (PerformanceEntry & { responseStatus?: number }) | undefined;
  return { fields, menu, title: document.title, url: location.href, ...(nav?.responseStatus ? { status: nav.responseStatus } : {}) };
}
