import { Bug, Info, Plus, ShieldCheck, ShieldOff, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import type { TabView } from "../../common/types.ts";
import { req } from "../lib/rpc.ts";
import { useStore } from "../store.ts";
import { Button, cx, Favicon, hostOf, IconButton, SectionTitle, Tip, Toggle } from "./ui.tsx";

export function TabsView() {
  const tabs = useStore((s) => s.state?.tabs ?? []);
  const [explain, setExplain] = useState(false);
  const helm = tabs.filter((t) => t.granted);
  const others = tabs.filter((t) => !t.granted);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4 pt-2">
      <SectionTitle
        title="Helm tabs"
        right={
          <Button size="sm" tone="subtle" onClick={() => void req({ cmd: "newTab" })}>
            <Plus className="size-3.5" /> New tab
          </Button>
        }
      />
      {helm.length ? (
        <ul className="space-y-1">
          <AnimatePresence initial={false}>
            {helm.map((t) => (
              <TabRow key={t.id} t={t} onExplain={() => setExplain(true)} />
            ))}
          </AnimatePresence>
        </ul>
      ) : (
        <p className="rounded-[10px] border border-dashed hairline px-3 py-4 text-center text-[12px] text-muted">
          No tabs yet. The agent opens its own, or grant one below.
        </p>
      )}

      <AnimatePresence>{explain && <DeepExplainer onClose={() => setExplain(false)} />}</AnimatePresence>

      {others.length > 0 && (
        <>
          <SectionTitle title="Other tabs in this window" className="mt-5" />
          <ul className="space-y-1">
            {others.map((t) => (
              <li key={t.id} className="flex items-center gap-2 rounded-[10px] px-2 py-1.5 hover-bg">
                <Favicon url={t.favIconUrl} />
                <button type="button" className="min-w-0 flex-1 text-start" onClick={() => void req({ cmd: "focusTab", tabId: t.id })}>
                  <div className="truncate text-[12.5px]">{t.title}</div>
                  <div className="truncate text-[11px] text-faint">{hostOf(t.url)}</div>
                </button>
                {canDrive(t.url) ? (
                  <Tip label="Allow the agent on this tab">
                    <Button size="sm" onClick={() => void req({ cmd: "grantTab", tabId: t.id, grant: true })}>
                      <ShieldCheck className="size-3.5" /> Allow
                    </Button>
                  </Tip>
                ) : (
                  <span className="shrink-0 px-2 text-[11px] text-faint">Browser page</span>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function TabRow({ t, onExplain }: { t: TabView; onExplain: () => void }) {
  return (
    <motion.li
      layout
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, height: 0 }}
      className={cx("rounded-[10px] border p-2", t.active ? "border-cyan/25 bg-cyan/[.04]" : "hairline bg-surface")}
    >
      <div className="flex items-center gap-2">
        <Favicon url={t.favIconUrl} />
        <button type="button" className="min-w-0 flex-1 text-start" onClick={() => void req({ cmd: "focusTab", tabId: t.id })}>
          <div className="truncate text-[12.5px] font-medium">{t.label ?? t.title}</div>
          <div className="truncate text-[11px] text-faint">
            {t.url?.startsWith("chrome-extension://") ? "Extension page" : hostOf(t.url)} · #{t.id}
            {t.agent ? ` · ${t.agent}` : ""}
            {t.owned ? " · opened by Helm" : " · granted"}
          </div>
        </button>
        <IconButton label="Revoke access" onClick={() => void req({ cmd: "grantTab", tabId: t.id, grant: false })}>
          <ShieldOff className="size-3.5" />
        </IconButton>
        <IconButton label="Close tab" onClick={() => void req({ cmd: "closeTab", tabId: t.id })}>
          <X className="size-3.5" />
        </IconButton>
      </div>
      <div className="mt-2 flex items-center gap-2 border-t hairline pt-2">
        <Bug className={cx("size-3.5", t.deep ? "text-bad" : "text-faint")} />
        <span className="flex-1 text-[11.5px] text-muted">
          Deep mode {t.deep && <span className="ms-1 rounded bg-bad/15 px-1 text-[9.5px] font-bold uppercase text-bad">on</span>}
        </span>
        <button type="button" onClick={onExplain} className="text-faint hover:text-fg" aria-label="What is deep mode?">
          <Info className="size-3.5" />
        </button>
        <Toggle
          checked={t.deep}
          label="Deep mode"
          onChange={(v) =>
            void req({ cmd: "setDeep", tabId: t.id, enable: v }).catch((e) => useStore.getState().toast(String(e.message), "error"))
          }
        />
      </div>
    </motion.li>
  );
}

function DeepExplainer({ onClose }: { onClose: () => void }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 6 }}
      className="mt-3 rounded-[12px] border border-bad/25 bg-bad/[.05] p-3 text-[12px]"
    >
      <div className="mb-1 flex items-center gap-2 font-semibold">
        <Bug className="size-4 text-bad" /> Deep mode attaches the browser debugger
        <button type="button" onClick={onClose} className="ms-auto text-faint hover:text-fg" aria-label="Close">
          <X className="size-3.5" />
        </button>
      </div>
      <p className="text-muted">
        It unlocks trusted clicks and keys (for sites that ignore synthetic events), full-page and element screenshots, PDF export, network
        bodies, request mocking, throttling, device emulation and raw CDP. While it's on, the browser shows a "started debugging this
        browser" banner - that's expected. Closing the banner turns deep mode off. It stays per-tab and off by default.
      </p>
    </motion.div>
  );
}

/** Pages extensions may script: not blank, browser-internal or store pages. Allow would do nothing there. */
function canDrive(url: string): boolean {
  if (!url || url === "about:blank") return false;
  if (/^(chrome|brave|edge|about|devtools|view-source|chrome-extension|chrome-search|chrome-untrusted):/i.test(url)) return false;
  return !/^https:\/\/(chrome\.google\.com\/webstore|chromewebstore\.google\.com)/.test(url);
}
