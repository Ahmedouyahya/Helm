import { ArrowDown, Check, ChevronRight, Copy, Image as ImageIcon, OctagonX, ShieldAlert, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Activity } from "../../common/types.ts";
import { t } from "../i18n/index.ts";
import { copy } from "../lib/clipboard.ts";
import { useStore } from "../store.ts";
import { Sea } from "./Sea.tsx";
import { Button, cx, fmtMs, Spinner, shortTool, toolIcon } from "./ui.tsx";

const RENDER_CAP = 200;

export function ActivityFeed() {
  const activity = useStore((s) => s.activity);
  const added = useStore((s) => s.added);
  const list = useMemo(() => activity.slice(-RENDER_CAP), [activity]);
  const scroller = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(true);
  const [unseen, setUnseen] = useState(0);
  // counted from `added`, not the list length: the list stops growing once it is capped
  const lastAdded = useRef(added);

  // stick to the bottom unless the user scrolled up
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const fresh = added - lastAdded.current;
    lastAdded.current = added;
    if (stuck) el.scrollTop = el.scrollHeight;
    else if (fresh > 0) setUnseen((n) => n + fresh);
  }, [added, stuck]);

  // Cards above the feed (a running call, an approval) change its height without a scroll event:
  // keep a feed that was at the bottom at the bottom.
  const stuckRef = useRef(stuck);
  stuckRef.current = stuck;
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      if (stuckRef.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, []);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    setStuck(atBottom);
    if (atBottom) setUnseen(0);
  };

  if (!list.length) return <EmptyFeed />;

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scroller}
        onScroll={onScroll}
        className="h-full overflow-y-auto px-3 pb-3"
        role="log"
        aria-label={t("act.label")}
        aria-live="polite"
      >
        <div className="sticky top-0 z-10 -mx-3 mb-1 flex items-center justify-between bg-ink px-3 pb-1.5 pt-2.5">
          <span className="text-[11px] font-medium text-muted">{t("nav.activity")}</span>
          <span className="text-[11px] tabular-nums text-faint">
            {activity.length === 1 ? t("act.one") : t("act.calls", { n: activity.length })}
          </span>
        </div>
        <ol className="flex flex-col gap-1">
          {list.map((a) => (
            <Row key={a.id} a={a} />
          ))}
        </ol>
      </div>
      <AnimatePresence>
        {!stuck && (
          <motion.button
            type="button"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            transition={{ duration: 0.15 }}
            onClick={() => {
              setStuck(true);
              setUnseen(0);
            }}
            className="absolute bottom-3 left-1/2 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-[10px] border hairline bg-surface px-3 py-1.5 text-[11.5px] font-semibold text-fg shadow-soft"
          >
            <ArrowDown className="size-3.5" />
            Jump to latest{unseen ? ` · ${unseen} new` : ""}
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  );
}

const Row = memo(function Row({ a }: { a: Activity }) {
  const [open, setOpen] = useState(false);
  const Icon = toolIcon(a.tool);
  const err = a.status === "error";
  return (
    <motion.li
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.16, ease: [0.2, 0.8, 0.2, 1] }}
      className={cx(
        "rounded-[10px] border transition-colors",
        err ? "border-bad/25 bg-bad/[.05]" : "border-transparent hover:border-[var(--line)] hover:bg-surface",
        a.parent && "ms-5",
      )}
    >
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-start gap-2.5 px-2 py-1.5 text-start"
      >
        <span
          className={cx(
            "mt-px grid size-6 shrink-0 place-items-center rounded-md",
            a.status === "running" && "bg-cyan/12 text-cyan",
            a.status === "ok" && "bg-[var(--hover)] text-muted",
            err && "bg-bad/14 text-bad",
            a.status === "cancelled" && "bg-warn/12 text-warn",
          )}
        >
          {a.status === "running" ? <Spinner className="size-3" /> : <Icon className="size-3.5" />}
        </span>
        <span className="min-w-0 flex-1">
          <span dir="auto" className="block truncate text-[12.5px] leading-snug text-fg" title={a.summary}>
            {a.summary}
          </span>
          <span className="flex items-center gap-1.5 text-[11px] text-faint">
            <span className="font-mono">{shortTool(a.tool)}</span>
            {a.duration !== undefined && (
              <>
                <span>·</span>
                <span className="shrink-0 whitespace-nowrap tabular-nums">{fmtMs(a.duration)}</span>
              </>
            )}
            {a.hasImage && <ImageIcon className="size-3" aria-label="returned an image" />}
            {a.guard && (
              <span
                title={`Helm guard: ${a.guard.why}`}
                className={cx("inline-flex items-center gap-0.5", a.guard.level === "blocked" ? "text-bad" : "text-warn")}
              >
                <ShieldAlert className="size-3" aria-label="Helm guard" />
                {a.guard.level === "blocked" ? "blocked" : a.guard.level === "allowed" ? "you allowed" : "flagged"}
              </span>
            )}
            {err && a.error && <span className="truncate text-bad">· {a.error.code}</span>}
            {a.status === "cancelled" && <span className="text-warn">· stopped</span>}
          </span>
        </span>
        <span className="mt-1 shrink-0 text-faint">
          {a.status === "ok" ? (
            <Check className="size-3.5 text-ok/80" />
          ) : err ? (
            <X className="size-3.5 text-bad" />
          ) : a.status === "cancelled" ? (
            <OctagonX className="size-3.5 text-warn" aria-label="stopped" />
          ) : null}
        </span>
        <ChevronRight
          className={cx(
            "mt-1 size-3.5 shrink-0 text-faint transition-transform duration-150 rtl:-scale-x-100",
            open && "rotate-90 rtl:scale-x-100",
          )}
        />
      </button>
      <AnimatePresence initial={false}>{open && <Details a={a} />}</AnimatePresence>
    </motion.li>
  );
});

function Details({ a }: { a: Activity }) {
  const args = a.args && Object.keys(a.args as object).length ? JSON.stringify(a.args, null, 2) : "";
  return (
    <motion.div
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: "auto", opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      transition={{ duration: 0.16 }}
      className="overflow-hidden"
    >
      <div className="space-y-2 px-2 pb-2 ps-[42px]">
        {a.error && (
          <div className="rounded-lg border border-bad/25 bg-bad/[.06] p-2">
            <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-bad">
              <OctagonX className="size-3.5" /> {a.error.code}
              <button
                type="button"
                className="ms-auto text-faint hover:text-fg"
                aria-label={t("act.copyError")}
                onClick={() => void copy(`${a.error?.code}: ${a.error?.message}\n${a.error?.hint ?? ""}`, t("act.errorCopied"))}
              >
                <Copy className="size-3.5" />
              </button>
            </div>
            <div className="mt-1 whitespace-pre-wrap break-words text-[12px] text-fg">{a.error.message}</div>
            {a.error.hint && <div className="mt-1 text-[11.5px] text-muted">{a.error.hint}</div>}
          </div>
        )}
        {args && <Block label={t("act.args")} text={args} />}
        {a.result && <Block label={t("act.result")} text={a.result} />}
        <div className="text-[11px] text-faint">
          {new Date(a.started).toLocaleTimeString()} {a.agent ? `· ${a.agent}` : ""}{" "}
          {a.tabId !== undefined ? `· ${t("act.tab", { n: a.tabId })}` : ""}
        </div>
      </div>
    </motion.div>
  );
}

function Block({ label, text }: { label: string; text: string }) {
  return (
    <div className="group relative">
      <div className="mb-0.5 text-[11px] font-medium text-muted">{label}</div>
      <pre className="mono max-h-56 overflow-auto whitespace-pre-wrap rounded-lg border hairline bg-surface p-2 text-muted [overflow-wrap:anywhere]">
        {text}
      </pre>
      <button
        type="button"
        aria-label={t("common.copy", { x: label })}
        onClick={() => void copy(text)}
        className="absolute right-1.5 top-5 rounded p-1 text-faint opacity-0 transition-opacity hover:text-fg group-hover:opacity-100"
      >
        <Copy className="size-3.5" />
      </button>
    </div>
  );
}

const PROMPTS = [
  "Open example.com with Helm and tell me what's there",
  "Fill the signup form on this page with test data",
  "Compare the prices on these two tabs",
];

function EmptyFeed() {
  const connected = useStore((s) => s.state?.conn.status === "connected");
  const eco = useStore((s) => s.state?.settings.mode === "eco");
  const [i, setI] = useState(0);
  useEffect(() => {
    // eco mode keeps the panel still
    if (eco) return;
    const t = setInterval(() => setI((x) => (x + 1) % PROMPTS.length), 3800);
    return () => clearInterval(t);
  }, [eco]);
  return (
    <div className="grid min-h-0 flex-1 place-items-center px-6 text-center">
      <div>
        <Sea className="mx-auto mb-3 max-w-[260px]" label={t("sea.label")} />
        <div className="text-[14px] font-semibold">{t("empty.title")}</div>
        <p className="mx-auto mt-1 max-w-[240px] text-[12px] text-muted">{connected ? t("empty.connected") : t("empty.offline")}</p>
        <AnimatePresence mode="wait">
          <motion.button
            key={i}
            type="button"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.2 }}
            onClick={() => void copy(PROMPTS[i] ?? "", t("empty.copied"))}
            className="mt-3 inline-block max-w-[280px] rounded-lg border hairline bg-surface px-3 py-2 text-[12px] text-fg hover-bg"
            title={t("empty.copy")}
          >
            “{PROMPTS[i]}”
          </motion.button>
        </AnimatePresence>
        <div className="mt-4 flex flex-wrap justify-center gap-1">
          <Button size="sm" tone="subtle" onClick={() => useStore.getState().setView("chat")}>
            {t("empty.or")}
          </Button>
          <Button size="sm" tone="subtle" onClick={() => useStore.getState().setView("tabs")}>
            {t("empty.tabs")}
          </Button>
        </div>
      </div>
    </div>
  );
}
