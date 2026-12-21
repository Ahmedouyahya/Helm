import { ChevronRight, Circle, Hand, Play, Route, SkipForward, Square, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { Flow, FlowPauseView, FlowRecordingView } from "../../common/types.ts";
import { useActiveTab } from "../hooks/useActiveTab.ts";
import { t } from "../i18n/index.ts";
import { req } from "../lib/rpc.ts";
import { useStore } from "../store.ts";

/** Recorded hand-off steps arrive from the worker with this English prefix. */
const HAND = "Hand-off";

import { Button, cx, hostOf, IconButton, SectionTitle, Spinner } from "./ui.tsx";

const steps = (n: number) => (n === 1 ? t("flows.oneStep") : t("flows.steps", { n }));

const field = "h-8 w-full min-w-0 rounded-lg border hairline bg-ink px-2.5 text-[12.5px] outline-none focus:border-[var(--accent)]";

export function FlowsView() {
  const recording = useStore((s) => s.state?.flowRecording ?? null);
  const paused = useStore((s) => s.state?.flowPaused ?? []);
  const tabs = useStore((s) => s.state?.tabs ?? []);
  const toast = useStore((s) => s.toast);
  const [flows, setFlows] = useState<Flow[] | null>(null);
  const reload = useCallback(() => req({ cmd: "flows" }).then(setFlows, () => setFlows([])), []);
  // the list changes when a recording ends or a run finishes
  // biome-ignore lint/correctness/useExhaustiveDependencies: these are the moments to reload, not values the effect reads
  useEffect(() => {
    void reload();
  }, [reload, recording, paused.length]);
  const fail = (e: unknown) => toast((e as Error).message ?? String(e), "error");
  const active = useActiveTab();
  const recordable = Boolean(active && /^https?:/.test(active.url));

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
      {recording ? (
        <Recorder
          tabTitle={
            tabs.find((x) => x.id === recording.tabId)?.title ?? (active?.id === recording.tabId ? active.title : t("flows.thisTab"))
          }
          rec={recording}
          onDone={reload}
        />
      ) : (
        <div className="rounded-[12px] border hairline bg-surface p-3">
          <div className="flex items-start gap-2.5">
            <Route className="mt-0.5 size-4 shrink-0 text-[var(--accent-text)]" />
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-semibold">{t("flows.recordTitle")}</div>
              <p className="mt-0.5 text-[12px] text-muted">{t("flows.recordBody")}</p>
            </div>
          </div>
          <Button
            tone="primary"
            size="sm"
            className="mt-2.5 max-w-full"
            disabled={!recordable}
            onClick={() => active && void req({ cmd: "flowRecord", tabId: active.id }).catch(fail)}
          >
            <Circle className="size-3 fill-current" />{" "}
            <span className="min-w-0 truncate">
              {t("flows.recordOn", { site: recordable && active ? hostOf(active.url) : t("flows.thisTab") })}
            </span>
          </Button>
        </div>
      )}

      {paused.map((p) => (
        <Paused key={p.run} p={p} fail={fail} />
      ))}

      <SectionTitle className="mt-4" title={`${t("flows.saved")}${flows?.length ? ` · ${flows.length}` : ""}`} />
      {flows === null ? null : flows.length === 0 ? (
        <p className="px-1 py-3 text-[12px] text-muted">{t("flows.none")}</p>
      ) : (
        <ul className="mt-1 space-y-1.5">
          {flows.map((f) => (
            <FlowRow key={f.name} f={f} tabId={active?.id} onChange={setFlows} fail={fail} />
          ))}
        </ul>
      )}
    </div>
  );
}

function Recorder({ tabTitle, rec, onDone }: { tabTitle: string; rec: FlowRecordingView; onDone: () => void }) {
  const { says } = rec;
  const mine = rec.by === "you";
  const [name, setName] = useState("");
  const [hand, setHand] = useState("");
  const toast = useStore((s) => s.toast);
  const stop = (save: boolean) =>
    req({ cmd: "flowRecordStop", keep: save, ...(save && name.trim() ? { name: name.trim() } : {}) }).then(
      (f) => {
        toast(save && f ? t("flows.savedToast", { name: f.name }) : t("flows.discarded"), save && f ? "ok" : "warn");
        onDone();
      },
      (e: Error) => toast(e.message, "error"),
    );
  return (
    <div className="rounded-[12px] border border-bad/30 bg-bad/[.05] p-3" role="status">
      <div className="flex items-center gap-2 text-[12.5px] font-semibold">
        <span className="size-2 shrink-0 animate-pulse rounded-full bg-bad" aria-hidden />
        <span className="min-w-0 truncate">{t(mine ? "flows.recording" : "flows.agentRecording", { tab: tabTitle })}</span>
        <span className="ms-auto shrink-0 text-[11.5px] font-normal text-muted">{steps(says.length)}</span>
      </div>
      {says.length > 0 && (
        <ol className="mt-2 max-h-[30vh] space-y-0.5 overflow-y-auto text-[12px] text-muted">
          {says.map((s, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: steps only grow
            <li key={i} className={cx("flex gap-1.5", s.startsWith(HAND) && "text-warn")}>
              <span className="w-5 shrink-0 text-end text-faint">{i + 1}</span>
              <span dir="auto" className="min-w-0 flex-1 truncate" title={s}>
                {s}
              </span>
              {mine && i === says.length - 1 && (
                <button
                  type="button"
                  className="ms-auto shrink-0 text-[11.5px] text-fg hover:underline"
                  onClick={() => void req({ cmd: "flowUndo" })}
                >
                  {t("flows.undo")}
                </button>
              )}
            </li>
          ))}
        </ol>
      )}
      {rec.full && <p className="mt-2 text-[12px] text-warn">{t("flows.full")}</p>}
      {(rec.lost?.length ?? 0) > 0 && <p className="mt-2 text-[12px] text-warn">{t("flows.lost", { what: rec.lost?.join(", ") ?? "" })}</p>}
      {mine && (
        <form
          className="mt-2.5 flex gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (hand.trim()) void req({ cmd: "flowHand", say: hand.trim() }).then(() => setHand(""));
          }}
        >
          <input
            className={field}
            value={hand}
            onChange={(e) => setHand(e.target.value)}
            placeholder={t("flows.handPlaceholder")}
            aria-label={t("flows.addHand")}
          />
          <IconButton label={t("flows.addHand")} type="submit" disabled={!hand.trim()}>
            <Hand className="size-3.5" />
          </IconButton>
        </form>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <input
          className={cx(field, "w-auto flex-1 basis-[140px]")}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={rec.name ?? t("flows.namePlaceholder")}
          aria-label={t("flows.name")}
        />
        <Button size="sm" tone="primary" disabled={!says.length} onClick={() => void stop(true)}>
          <Square className="size-3 fill-current" /> {t("flows.save")}
        </Button>
        <Button size="sm" tone="subtle" onClick={() => void stop(false)}>
          {t("flows.discard")}
        </Button>
      </div>
    </div>
  );
}

function Paused({ p, fail }: { p: FlowPauseView; fail: (e: unknown) => void }) {
  return (
    <div className="mt-3 rounded-[12px] border border-warn/30 bg-warn/[.06] p-3" role="status">
      <div className="flex items-center gap-2 text-[12.5px] font-semibold">
        <Hand className="size-4 shrink-0 text-warn" />
        <span className="min-w-0 truncate">
          {p.failed ? t("flows.failed") : t("flows.yourTurn")} · {p.flow}
        </span>
        <span className="ms-auto shrink-0 text-[11.5px] font-normal text-muted">{t("flows.stepOf", { n: p.step, of: p.of })}</span>
      </div>
      <p className="mt-1 text-[12px] text-fg">{p.failed ?? p.say}</p>
      {p.mine ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          <Button size="sm" tone="primary" onClick={() => void req({ cmd: "flowResume", run: p.run }).catch(fail)}>
            <Play className="size-3" /> {p.failed ? t("flows.tryAgain") : t("flows.continue")}
          </Button>
          <Button size="sm" tone="ghost" onClick={() => void req({ cmd: "flowResume", run: p.run, skip: true }).catch(fail)}>
            <SkipForward className="size-3" /> {t("flows.skip")}
          </Button>
          <Button size="sm" tone="subtle" onClick={() => void req({ cmd: "flowCancel", run: p.run })}>
            <X className="size-3" /> {t("flows.end")}
          </Button>
        </div>
      ) : (
        <p className="mt-1 text-[11.5px] text-muted">{t("flows.agentRun")}</p>
      )}
    </div>
  );
}

function FlowRow({ f, tabId, onChange, fail }: { f: Flow; tabId?: number; onChange: (f: Flow[]) => void; fail: (e: unknown) => void }) {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [sure, setSure] = useState(false);
  const [running, setRunning] = useState(false);
  const [name, setName] = useState(f.name);
  const toast = useStore((s) => s.toast);
  const run = (vars?: Record<string, string>) => {
    setAsking(false);
    setRunning(true);
    void req({ cmd: "flowRun", name: f.name, ...(tabId !== undefined ? { tabId } : {}), ...(vars ? { vars } : {}) })
      .then((text) => toast(outcome(text, f.name)), fail)
      .finally(() => setRunning(false));
  };
  const edit = (what: { rename?: string; removeStep?: number; optional?: number }) =>
    void req({ cmd: "flowEdit", name: f.name, ...what }).then(onChange, fail);
  return (
    <li className="rounded-[10px] border hairline bg-surface">
      <div className="flex items-center gap-1.5 p-2">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-start"
        >
          <ChevronRight
            className={cx("size-3.5 shrink-0 text-faint transition-transform rtl:-scale-x-100", open && "rotate-90 rtl:scale-x-100")}
          />
          <span className="min-w-0">
            <span className="block truncate text-[12.5px] font-semibold">{f.name}</span>
            <span className="block truncate text-[11px] text-faint">
              {hostOf(f.site)} · {steps(f.steps.length)}
              {f.runs ? ` · ${t("flows.ran", { n: f.runs })}` : ""}
              {f.vars.length ? ` · ${t("flows.needs", { vars: f.vars.join(", ") })}` : ""}
            </span>
          </span>
        </button>
        <IconButton label={t("flows.run")} disabled={running} onClick={() => (f.vars.length ? setAsking(!asking) : run())}>
          {running ? <Spinner className="size-3.5" /> : <Play className="size-3.5" />}
        </IconButton>
        {sure ? (
          <Button
            size="sm"
            tone="danger"
            onClick={() => void req({ cmd: "flowDelete", name: f.name }).then(onChange, fail)}
            onBlur={() => setSure(false)}
          >
            {t("flows.delete")}
          </Button>
        ) : (
          <IconButton label={t("flows.delete")} onClick={() => setSure(true)}>
            <Trash2 className="size-3.5" />
          </IconButton>
        )}
      </div>
      {asking && <Values vars={f.vars} onRun={run} />}
      {open && (
        <div className="border-t hairline px-3 py-2 text-[12px] text-muted">
          <form
            className="mb-2 flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim() && name.trim() !== f.name) edit({ rename: name.trim() });
            }}
          >
            <input className={field} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} aria-label={t("flows.name")} />
            {name.trim() !== f.name && name.trim() && (
              <Button size="sm" tone="primary" type="submit">
                {t("flows.rename")}
              </Button>
            )}
          </form>
          {f.description && <p className="pb-1 text-fg">{f.description}</p>}
          <ol className="space-y-0.5">
            {f.steps.map((s, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: saved order
              <li key={i} className={cx("flex items-start gap-1.5", "hand" in s && "text-warn")}>
                <span className="w-5 shrink-0 text-end text-faint">{i + 1}</span>
                <span dir="auto" className="min-w-0 flex-1 break-words">
                  {"hand" in s ? t("flows.handoff", { say: s.hand }) : s.say}
                  {!("hand" in s) && s.optional && <span className="text-faint"> · {t("flows.optional")}</span>}
                </span>
                {!("hand" in s) && (
                  <Small label={t(s.optional ? "flows.makeNeeded" : "flows.makeOptional")} onClick={() => edit({ optional: i })}>
                    <SkipForward className={cx("size-3", s.optional && "text-[var(--accent-text)]")} />
                  </Small>
                )}
                {f.steps.length > 1 && (
                  <Small label={t("flows.removeStep")} onClick={() => edit({ removeStep: i })}>
                    <X className="size-3" />
                  </Small>
                )}
              </li>
            ))}
          </ol>
        </div>
      )}
    </li>
  );
}

/** One line for the toast: how the run ended, not its first step. */
function outcome(text: string, name: string): string {
  return text.split("\n").find((l) => l.startsWith(`Flow "${name}"`)) ?? text.split("\n")[0] ?? "";
}

/** A box per value the flow asks for. They go to this run and are not kept. */
function Values({ vars, onRun }: { vars: string[]; onRun: (v: Record<string, string>) => void }) {
  const [v, setV] = useState<Record<string, string>>({});
  return (
    <form
      className="space-y-1.5 border-t hairline px-3 py-2"
      onSubmit={(e) => {
        e.preventDefault();
        onRun(Object.fromEntries(vars.map((x) => [x, v[x] ?? ""])));
      }}
    >
      {vars.map((x) => (
        <label key={x} className="flex items-center gap-2 text-[12px] text-muted">
          <span className="w-[35%] shrink-0 truncate" title={x}>
            {x}
          </span>
          <input
            className={field}
            type={/pass|pin|secret|code|cvv|token/i.test(x) ? "password" : "text"}
            autoComplete="off"
            value={v[x] ?? ""}
            onChange={(e) => setV({ ...v, [x]: e.target.value })}
          />
        </label>
      ))}
      <Button size="sm" tone="primary" type="submit" disabled={vars.some((x) => !v[x])}>
        <Play className="size-3" /> {t("flows.run")}
      </Button>
    </form>
  );
}

function Small({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="mt-0.5 shrink-0 rounded p-0.5 text-faint hover:text-fg"
    >
      {children}
    </button>
  );
}
