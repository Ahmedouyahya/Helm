import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { initLang } from "./i18n/index.ts";
import { link } from "./lib/rpc.ts";
import { applyTheme } from "./lib/theme.ts";
import "./styles.css";

// paint in the right theme before the first frame
chrome.storage.local
  .get("settings")
  .then((r) => applyTheme((r.settings as { theme?: "dark" | "light" | "system" } | undefined)?.theme ?? "dark"));
link();
const root = document.getElementById("root");
// the language loads first (one small file, only when it is not English) so nothing renders twice
void initLang().then(() => {
  if (root)
    createRoot(root).render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
});
