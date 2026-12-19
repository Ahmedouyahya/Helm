import type { Settings } from "../../common/types.ts";

/** Apply the panel theme; "system" follows the OS setting live. */
let mql: MediaQueryList | null = null;
export function applyTheme(theme: Settings["theme"]): void {
  const root = document.documentElement;
  const set = (dark: boolean) => {
    root.classList.toggle("dark", dark);
    root.classList.toggle("light", !dark);
  };
  mql?.removeEventListener("change", onSystem);
  if (theme === "system") {
    mql = matchMedia("(prefers-color-scheme: dark)");
    mql.addEventListener("change", onSystem);
    set(mql.matches);
  } else set(theme === "dark");
}
function onSystem(e: MediaQueryListEvent): void {
  document.documentElement.classList.toggle("dark", e.matches);
  document.documentElement.classList.toggle("light", !e.matches);
}
