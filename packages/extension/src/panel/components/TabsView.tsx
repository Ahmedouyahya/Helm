import { formatBytes } from "@helm/shared/text";
import { Bug, FileText, FolderOpen, Info, Pin, Plus, RotateCcw, ShieldCheck, ShieldOff, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { isExtensionPage, isScriptable } from "../../common/scriptable.ts";
import type { TabView } from "../../common/types.ts";
import { t as tr } from "../i18n/index.ts";
import { req } from "../lib/rpc.ts";
import { useStore } from "../store.ts";
import { Button, cx, Favicon, hostOf, IconButton, SectionTitle, Tip, Toggle } from "./ui.tsx";

const say = (e: unknown) => useStore.getState().toast(String((e as Error)?.message ?? e), "error");

export function TabsView() {
  const tabs = useStore((s) => s.state?.tabs ?? []);
  const idle = useStore((s) => s.state?.settings.tabIdleMin ?? 0);
  const setView = useStore((s) => s.setView);
  const [explain, setExplain] = useState(false);
  const helm = tabs.filter((t) => t.granted);
  const others = tabs.filter((t) => !t.granted);
  const byAgent = new Map<string, TabView[]>();
  for (const t of helm) byAgent.set(t.agent ?? "", [...(byAgent.get(t.agent ?? "") ?? []), t]);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4 pt-2">
      <SectionTitle
        title={tr("tabs.helm")}
        right={
          <Button size="sm" tone="subtle" onClick={() => void req({ cmd: "newTab" }).catch(say)}>
            <Plus className="size-3.5" /> {tr("tabs.new")}
          </Button>
        }
      />
      {helm.length ? (
        [...byAgent].map(([agent, list]) => (
          <section key={agent} aria-label={agent || tr("tabs.allowed")} className="mb-2">
            <div className="flex h-7 items-center gap-1.5 text-[11.5px] text-muted">
              <span className="min-w-0 truncate font-medium text-fg">{agent || tr("tabs.anyAgent")}</span>
              <span>{list.length === 1 ? tr("tabs.one") : tr("tabs.count", { n: list.length })}</span>
              {list.length > 1 && (
                <Button
                  size="sm"
                  tone="subtle"
                  className="ms-auto"
                  onClick={() =>
                    void req({ cmd: "closeAgentTabs", ...(agent ? { agent } : {}) }).then(
                      (n) => useStore.getState().toast(n ? tr("tabs.closed", { n }) : tr("tabs.tookBack")),
                      say,
                    )
                  }
                >
                  <X className="size-3.5" /> {tr("tabs.closeAll")}
                </Button>
              )}
            </div>
            <ul className="space-y-1">
              <AnimatePresence initial={false}>
                {list.map((t) => (
                  <TabRow key={t.id} t={t} onExplain={() => setExplain(true)} />
                ))}
              </AnimatePresence>
            </ul>
          </section>
        ))
      ) : (
        <p className="rounded-[10px] border border-dashed hairline px-3 py-4 text-center text-[12px] text-muted">{tr("tabs.none")}</p>
      )}
      {helm.length > 0 && (
        <p className="text-[11.5px] leading-snug text-faint">
          {idle ? (idle < 120 ? tr("tabs.idleMin", { n: idle }) : tr("tabs.idleHours", { n: Math.round(idle / 60) })) : tr("tabs.idleOff")}{" "}
          <button type="button" className="text-muted underline-offset-2 hover:underline" onClick={() => setView("settings")}>
            {tr("tabs.change")}
          </button>
        </p>
      )}
      <ClosedTabs />
      <Downloads />

      <AnimatePresence>{explain && <DeepExplainer onClose={() => setExplain(false)} />}</AnimatePresence>

      {others.length > 0 && (
        <>
          <SectionTitle title={tr("tabs.others")} className="mt-5" />
          <ul className="space-y-1">
            {others.map((t) => (
              <li key={t.id} className="flex items-center gap-2 rounded-[10px] px-2 py-1.5 hover-bg">
                <Favicon url={t.favIconUrl} />
                <button
                  type="button"
                  className="min-w-0 flex-1 text-start"
                  onClick={() => void req({ cmd: "focusTab", tabId: t.id }).catch(say)}
                >
                  <div className="truncate text-[12.5px]">{t.title}</div>
                  <div className="truncate text-[11px] text-faint">{hostOf(t.url)}</div>
                </button>
                {isScriptable(t.url) ? (
                  <Tip label={tr("tabs.allowTip")}>
                    <Button size="sm" onClick={() => void req({ cmd: "grantTab", tabId: t.id, grant: true }).catch(say)}>
                      <ShieldCheck className="size-3.5" /> {tr("set.allow")}
                    </Button>
                  </Tip>
                ) : (
                  <span className="shrink-0 px-2 text-[11px] text-faint">{tr("tabs.browserPage")}</span>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** Tabs Helm or an agent closed: one click brings one back. */
function ClosedTabs() {
  const closed = useStore((s) => s.state?.closedTabs ?? []);
  if (!closed.length) return null;
  return (
    <>
      <SectionTitle title={tr("tabs.closedLately")} className="mt-5" />
      <ul className="space-y-1">
        {closed.slice(0, 5).map((c) => (
          <li key={c.id} className="flex items-center gap-2 rounded-[10px] px-2 py-1.5 hover-bg">
            <Favicon url={c.favIconUrl} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[12.5px]">{c.title}</div>
              <div className="truncate text-[11px] text-faint">
                {hostOf(c.url)} · {tr(`tabs.why.${c.why}`, { agent: c.agent ?? tr("tabs.theAgent") })}
              </div>
            </div>
            <Button size="sm" onClick={() => void req({ cmd: "reopenTab", id: c.id }).catch(say)}>
              <RotateCcw className="size-3.5" /> {tr("tabs.reopen")}
            </Button>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Files that came from the agent's work. */
function Downloads() {
  const files = useStore((s) => s.state?.downloads ?? []);
  if (!files.length) return null;
  return (
    <>
      <SectionTitle
        title={tr("tabs.files")}
        className="mt-5"
        right={
          <Button size="sm" tone="subtle" onClick={() => void req({ cmd: "clearDownloads" }).catch(say)}>
            {tr("tabs.clearList")}
          </Button>
        }
      />
      <ul className="space-y-1">
        {files.map((d) => {
          const live = d.state === "running" || d.state === "asking";
          const size =
            d.total && live ? tr("file.of", { a: formatBytes(d.bytes), b: formatBytes(d.total) }) : d.bytes ? formatBytes(d.bytes) : "";
          const about = [d.state === "done" ? "" : tr(`file.${d.state}`), d.state === "failed" ? d.error : "", size, d.from]
            .filter(Boolean)
            .join(" · ");
          return (
            <li key={d.id} className="rounded-[10px] px-2 py-1.5 hover-bg">
              <div className="flex items-center gap-2">
                <FileText className={cx("size-3.5 shrink-0", d.state === "done" ? "text-muted" : "text-faint")} aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12.5px]" title={d.path ?? d.name}>
                    {d.name}
                  </div>
                  <div className="truncate text-[11px] text-faint" title={about}>
                    {about}
                  </div>
                </div>
                {d.state === "done" && (
                  <IconButton
                    label={tr("tabs.showFolder")}
                    className="size-7"
                    onClick={() => void req({ cmd: "showDownload", id: d.id }).catch(say)}
                  >
                    <FolderOpen className="size-3.5" />
                  </IconButton>
                )}
                {live && (
                  <IconButton
                    label={tr("tabs.cancelFile")}
                    className="size-7"
                    onClick={() => void req({ cmd: "cancelDownload", id: d.id }).catch(say)}
                  >
                    <X className="size-3.5" />
                  </IconButton>
                )}
              </div>
              {d.state === "running" && d.total ? (
                <div className="mt-1 h-[2px] overflow-hidden rounded bg-[var(--line)]">
                  <div
                    className="accent-grad h-full transition-[width] duration-500 ease-linear"
                    style={{ width: `${Math.min(100, (d.bytes / d.total) * 100)}%` }}
                  />
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </>
  );
}

function TabRow({ t, onExplain }: { t: TabView; onExplain: () => void }) {
  const deepSupported = useStore((s) => s.state?.deepSupported ?? true);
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
        <button type="button" className="min-w-0 flex-1 text-start" onClick={() => void req({ cmd: "focusTab", tabId: t.id }).catch(say)}>
          <div className="truncate text-[12.5px] font-medium">{t.label ?? t.title}</div>
          <div className="truncate text-[11px] text-faint">
            {t.owned ? "" : `${tr("tabs.yours")} · `}
            {t.keep ? `${tr("tabs.stays")} · ` : ""}
            {isExtensionPage(t.url) ? tr("tabs.extPage") : hostOf(t.url)} · #{t.id}
          </div>
        </button>
        {t.owned && (
          <IconButton
            label={t.keep ? tr("tabs.letClose") : tr("tabs.keep")}
            className="size-7"
            active={t.keep}
            onClick={() => void req({ cmd: "keepTab", tabId: t.id, keep: !t.keep }).catch(say)}
          >
            <Pin className="size-3.5" />
          </IconButton>
        )}
        <IconButton
          label={t.owned ? tr("tabs.take") : tr("tabs.revoke")}
          className="size-7"
          onClick={() => void req({ cmd: "grantTab", tabId: t.id, grant: false }).catch(say)}
        >
          <ShieldOff className="size-3.5" />
        </IconButton>
        <IconButton label={tr("tabs.close")} className="size-7" onClick={() => void req({ cmd: "closeTab", tabId: t.id }).catch(say)}>
          <X className="size-3.5" />
        </IconButton>
      </div>
      {deepSupported && (
        <div className="mt-2 flex items-center gap-2 border-t hairline pt-2">
          <Bug className={cx("size-3.5", t.deep ? "text-bad" : "text-faint")} />
          <span className="flex-1 text-[11.5px] text-muted">
            {tr("tabs.deep")}{" "}
            {t.deep && <span className="ms-1 rounded bg-bad/15 px-1 text-[9.5px] font-bold uppercase text-bad">{tr("tabs.deepOn")}</span>}
          </span>
          <button type="button" onClick={onExplain} className="text-faint hover:text-fg" aria-label={tr("tabs.deepWhat")}>
            <Info className="size-3.5" />
          </button>
          <Toggle
            checked={t.deep}
            label={tr("tabs.deep")}
            onChange={(v) =>
              void req({ cmd: "setDeep", tabId: t.id, enable: v }).catch((e) => useStore.getState().toast(String(e.message), "error"))
            }
          />
        </div>
      )}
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
        <Bug className="size-4 text-bad" /> {tr("tabs.deepTitle")}
        <button type="button" onClick={onClose} className="ms-auto text-faint hover:text-fg" aria-label={tr("common.close")}>
          <X className="size-3.5" />
        </button>
      </div>
      <p className="text-muted">{tr("tabs.deepBody")}</p>
    </motion.div>
  );
}
