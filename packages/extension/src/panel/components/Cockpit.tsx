import {
  Bug,
  Command,
  Eye,
  Hand,
  Leaf,
  Pause,
  Play,
  Plus,
  RotateCw,
  ShieldAlert,
  ShieldCheck,
  Square,
  WifiOff,
  X,
  Zap,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import type { Approval, ApprovalDecision, Mode, TabView } from "../../common/types.ts";
import { type Key, t } from "../i18n/index.ts";
import { req, setSettings } from "../lib/rpc.ts";
import { useStore } from "../store.ts";
import { Button, cx, Favicon, fmtMs, hostOf, IconButton, Mark, Spinner, Tip, useNow } from "./ui.tsx";

// ───────── header ─────────

export function Header() {
  const state = useStore((s) => s.state);
  const linked = useStore((s) => s.linked);
  const setPalette = useStore((s) => s.setPalette);
  const conn = state?.conn;
  const status = !linked ? "starting" : (conn?.status ?? "disconnected");
  const paused = Boolean(state?.paused || state?.takeover);
  const agent = useStore((s) => s.activity.findLast((a) => a.agent)?.agent) ?? t("header.agent");
  const busy = Boolean(state?.running?.length);
  const dot = status === "connected" ? "bg-ok" : status === "connecting" || status === "starting" ? "bg-warn breathe" : "bg-bad";
  const label =
    status === "connected"
      ? // the latency is isolated left to right, so a right-to-left panel shows "1 ms", not "ms 1"
        `${t("header.live")}${conn?.latency ? ` · \u2066${conn.latency} ms\u2069` : ""}`
      : status === "connecting" || status === "starting"
        ? t("header.connecting")
        : t("header.offline");
  const tip =
    status === "connected" ? `Bridge ${conn?.serverVersion ?? ""} on 127.0.0.1:${conn?.port}` : (conn?.lastError ?? t("header.waiting"));
  return (
    <header className="flex h-[52px] shrink-0 items-center gap-2.5 border-b hairline px-3">
      <Mark size={22} />
      <div className="min-w-0 flex-1 leading-tight">
        <div className="flex items-center gap-2">
          <span className="text-[14px] font-semibold tracking-[-0.01em]">Helm</span>
          <Tip label={tip}>
            <span
              className="inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap rounded-full px-1.5 py-0.5 text-[11px] font-medium text-muted"
              role="status"
              aria-label={label}
            >
              <span className={cx("size-[7px] shrink-0 rounded-full transition-colors", dot)} />
              {/* a narrow panel keeps the dot; the words are in its tooltip */}
              <span className="hidden min-[380px]:inline">{label}</span>
            </span>
          </Tip>
        </div>
        <div className="truncate text-[11px] text-faint">
          {status === "connected" ? `${agent} · ` : ""}
          {state?.browser ?? t("header.browser")}
        </div>
      </div>
      {state && <ModeSwitch mode={state.settings.mode} />}
      <span className="hidden min-[360px]:contents">
        <IconButton label={t("header.palette")} onClick={() => setPalette(true)}>
          <Command className="size-4" />
        </IconButton>
      </span>
      <Tip label={paused ? t("header.resumeTip") : t("header.stopTip")}>
        <button
          type="button"
          onClick={() => void req({ cmd: paused ? (state?.takeover ? "handback" : "resume") : "pause" })}
          className={cx(
            "inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-semibold transition-[background,color,transform] duration-150 active:scale-95",
            paused
              ? "bg-warn/16 text-warn hover:bg-warn/26"
              : busy
                ? "bg-bad/14 text-bad hover:bg-bad/24"
                : "bg-[var(--press)] text-muted hover:bg-bad/12 hover:text-bad",
          )}
          aria-label={paused ? t("header.resume") : t("header.stop")}
        >
          {paused ? <Play className="size-3.5 fill-current" /> : <Square className="size-3 fill-current" />}
          {paused ? (state?.takeover ? t("header.handBack") : t("header.resume")) : t("header.stop")}
        </button>
      </Tip>
    </header>
  );
}

// ───────── fast / demo ─────────

const MODES: { id: Mode; name: Key; tip: Key; icon: typeof Zap }[] = [
  { id: "fast", name: "mode.fast", tip: "mode.fastTip", icon: Zap },
  { id: "demo", name: "mode.demo", tip: "mode.demoTip", icon: Eye },
  { id: "eco", name: "mode.eco", tip: "mode.ecoTip", icon: Leaf },
];

/** The three ways to run the agent, as one switch. With `names` it spells the modes out (Settings). */
export function ModeSwitch({ mode, names = false }: { mode: Mode; names?: boolean }) {
  return (
    <div role="radiogroup" aria-label={t("mode.label")} className="flex shrink-0 items-center rounded-lg bg-[var(--press)] p-0.5">
      {MODES.map((m) => {
        const on = m.id === mode;
        return (
          <Tip key={m.id} label={t(m.tip)}>
            {/* biome-ignore lint/a11y/useSemanticElements: a segmented control, not a form field */}
            <button
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={t("mode.suffix", { name: t(m.name) })}
              onClick={() => !on && void setSettings({ mode: m.id })}
              className={cx(
                "inline-flex h-7 items-center gap-1.5 rounded-md text-[11.5px] font-semibold transition-[background,color] duration-150",
                names ? "px-2.5" : "w-7 justify-center",
                on ? "bg-surface text-[var(--accent-text)] shadow-soft" : "text-faint hover:text-fg",
              )}
            >
              <m.icon className="size-3.5" />
              {names && t(m.name)}
            </button>
          </Tip>
        );
      })}
    </div>
  );
}

// ───────── paused banner ─────────

export function PausedBanner() {
  const state = useStore((s) => s.state);
  if (!state?.paused && !state?.takeover) return null;
  return (
    <motion.div
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: "auto", opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      className="shrink-0 overflow-hidden border-b border-warn/20 bg-warn/[.07]"
    >
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-[12px]">
        {state.takeover ? <Hand className="size-4 text-warn" /> : <Pause className="size-4 text-warn" />}
        <span className="min-w-0 flex-1 text-fg">{state.takeover ? t("paused.takeover") : t("paused.paused")}</span>
        {!state.takeover && (
          <Button size="sm" tone="subtle" onClick={() => void req({ cmd: "takeover" })}>
            <Hand className="size-3.5" /> {t("paused.takeOver")}
          </Button>
        )}
        <Button size="sm" tone="warn" onClick={() => void req({ cmd: state.takeover ? "handback" : "resume" })}>
          {state.takeover ? t("header.handBack") : t("header.resume")}
        </Button>
      </div>
    </motion.div>
  );
}

// ───────── watched pages ─────────

/** Pages the agent asked Helm to keep watching: always listed here, each with its own stop. */
export function WatchBar() {
  const watches = useStore((s) => s.state?.watches);
  if (!watches?.length) return null;
  return (
    <div className="shrink-0 border-b hairline bg-[var(--accent-soft,rgba(94,234,212,.05))]">
      {watches.map((w) => (
        <div key={w.id} className="flex items-center gap-2 px-3 py-1.5 text-[12px]">
          <Eye className="size-3.5 shrink-0 text-[var(--accent-text)]" />
          <button
            type="button"
            className="min-w-0 flex-1 truncate text-start hover:underline"
            title={`${w.agent} is watching ${w.what}. Click to show the tab.`}
            onClick={() => void req({ cmd: "focusTab", tabId: w.tabId })}
          >
            <span className="font-medium">Watching {w.name}</span>
            <span className="text-muted">
              {" "}
              · {w.seen} change{w.seen === 1 ? "" : "s"}
              {w.pending ? ` · ${w.pending} unread` : ""}
            </span>
          </button>
          <Button size="sm" tone="subtle" onClick={() => void req({ cmd: "watchStop", id: w.id })}>
            Stop watching
          </Button>
        </div>
      ))}
    </div>
  );
}

// ───────── offline banner ─────────

/**
 * The bridge dropped after it had been connected (the agent closed, bridge restarted). Onboarding
 * covers the never-connected case; this says why the header turned red and offers a retry.
 */
export function OfflineBanner() {
  const state = useStore((s) => s.state);
  const linked = useStore((s) => s.linked);
  const conn = state?.conn;
  const offline = linked && conn !== undefined && conn.status === "disconnected" && conn.everConnected;
  const now = useNow(Boolean(offline && conn?.nextRetryAt), 500);
  if (!offline || !conn) return null;
  const retryIn = conn.nextRetryAt ? Math.max(0, Math.ceil((conn.nextRetryAt - now) / 1000)) : 0;
  return (
    <motion.div
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: "auto", opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      className="shrink-0 overflow-hidden border-b border-bad/20 bg-bad/[.06]"
      role="status"
    >
      <div className="flex items-center gap-2 px-3 py-2 text-[12px]">
        <WifiOff className="size-4 shrink-0 text-bad" />
        <span className="min-w-0 flex-1">
          <span className="font-medium text-fg">Bridge offline.</span>{" "}
          <span className="text-muted">
            {sentence(conn.lastError ?? "The agent cannot reach this browser")}
            {retryIn > 0 ? ` Retrying in ${retryIn} s.` : " Retrying…"}
          </span>
        </span>
        <Button size="sm" tone="subtle" onClick={() => void req({ cmd: "reconnect" })}>
          <RotateCw className="size-3.5" /> Retry
        </Button>
      </div>
    </motion.div>
  );
}

/** End a message with a full stop unless it already ends with punctuation. */
function sentence(s: string): string {
  return /[.!?…]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`;
}

// ───────── tab chips ─────────

export function TabStrip() {
  const tabs = useStore((s) => s.state?.tabs ?? []);
  const helm = tabs.filter((t) => t.granted);
  if (!helm.length) return null;
  return (
    <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b hairline px-3 py-2 [scrollbar-width:none]">
      <AnimatePresence initial={false}>
        {helm.map((t) => (
          <Chip key={t.id} t={t} />
        ))}
      </AnimatePresence>
      <IconButton label="New Helm tab" className="size-7 shrink-0" onClick={() => void req({ cmd: "newTab" })}>
        <Plus className="size-3.5" />
      </IconButton>
    </div>
  );
}

function Chip({ t }: { t: TabView }) {
  return (
    <motion.div
      layout
      initial={{ opacity: 0, scale: 0.9 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.9 }}
      transition={{ duration: 0.16 }}
      className={cx(
        "group relative flex h-7 max-w-[160px] shrink-0 items-center gap-1.5 rounded-lg border ps-2 pe-1 text-[11.5px] transition-colors",
        t.active ? "border-cyan/35 bg-cyan/[.07] text-fg" : "hairline bg-surface text-muted hover:text-fg",
      )}
    >
      <button
        type="button"
        className="flex min-w-0 items-center gap-1.5"
        onClick={() => void req({ cmd: "focusTab", tabId: t.id })}
        title={`${t.title}\n${t.url}`}
      >
        <Favicon url={t.favIconUrl} />
        {/* a page title keeps its own direction, so a right-to-left panel cuts it at the end, not the start */}
        <span dir="auto" className="truncate font-medium">
          {t.label ?? t.title}
        </span>
      </button>
      {t.deep && (
        <Tip label="Deep mode (debugger attached)">
          <span className="rounded bg-bad/18 px-1 text-[10px] font-semibold text-bad">DEEP</span>
        </Tip>
      )}
      <button
        type="button"
        aria-label={`Close ${t.title}`}
        onClick={() => void req({ cmd: "closeTab", tabId: t.id })}
        className="grid size-5 place-items-center rounded-md text-faint opacity-0 transition-opacity hover-bg hover:text-fg focus:opacity-100 group-hover:opacity-100"
      >
        <X className="size-3" />
      </button>
    </motion.div>
  );
}

// ───────── current action ─────────

export function Hero() {
  const running = useStore((s) => s.state?.running ?? []);
  const task = useStore((s) => s.state?.task);
  const cur = running[running.length - 1];
  const now = useNow(Boolean(cur));
  return (
    <AnimatePresence initial={false}>
      {cur && (
        <motion.section
          key="hero"
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: 0.18, ease: [0.2, 0.8, 0.2, 1] }}
          className="live-edge mx-3 mt-3 shrink-0 rounded-[12px] bg-surface p-3"
          aria-live="polite"
        >
          <div className="flex items-start gap-2.5">
            <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-md bg-cyan/12 text-cyan">
              <Spinner className="size-3.5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-semibold">{cur.summary}</div>
              <div className="truncate text-[11.5px] text-muted">{cur.url ? hostOf(cur.url) + safePath(cur.url) : cur.tool}</div>
              <div className="mt-1 flex items-center gap-2 text-[11px] tabular-nums text-faint">
                <span>{fmtMs(now - (task?.started ?? cur.started))}</span>
                <span>·</span>
                <span>
                  {task?.steps ?? 1} step{(task?.steps ?? 1) === 1 ? "" : "s"}
                </span>
                {running.length > 1 && (
                  <>
                    <span>·</span>
                    <span>{running.length} in parallel</span>
                  </>
                )}
              </div>
            </div>
            <Button size="sm" tone="danger" onClick={() => void req({ cmd: "pause" })}>
              <Square className="size-2.5 fill-current" /> Stop
            </Button>
          </div>
        </motion.section>
      )}
    </AnimatePresence>
  );
}

function safePath(u: string): string {
  try {
    const p = new URL(u).pathname;
    return p === "/" ? "" : p;
  } catch {
    return "";
  }
}

// ───────── approvals ─────────

export function Approvals() {
  const approvals = useStore((s) => s.state?.approvals ?? []);
  return (
    <div className="shrink-0 px-3 empty:hidden">
      <AnimatePresence initial={false}>
        {approvals.map((a) => (
          <ApprovalCard key={a.id} a={a} />
        ))}
      </AnimatePresence>
    </div>
  );
}

const COPY: Record<Approval["kind"], { title: (who: string) => string; body: string; icon: typeof ShieldCheck }> = {
  claim: {
    title: (w) => `${w} wants to drive this tab`,
    body: "It can read the page, click, type and navigate here until the tab closes.",
    icon: ShieldCheck,
  },
  deep: {
    title: () => "Turn on deep mode?",
    body: "Trusted input, full-page screenshots, network bodies and interception. The browser shows a debugging banner while it is on.",
    icon: Bug,
  },
  risky: { title: () => "Allow this action?", body: "It looks like a purchase, transfer or deletion.", icon: ShieldAlert },
  sensitive: { title: () => "Sensitive site", body: "This site is on your sensitive list.", icon: ShieldAlert },
  guard: { title: () => "Helm guard is holding a call", body: "This call looks like it could harm you.", icon: ShieldAlert },
};

function ApprovalCard({ a }: { a: Approval }) {
  const now = useNow(true, 500);
  const left = Math.max(0, a.expires - now);
  const total = a.expires - a.created;
  const c = COPY[a.kind];
  const Icon = c.icon;
  const decide = (decision: ApprovalDecision) => void req({ cmd: "decide", id: a.id, decision });
  return (
    <motion.section
      layout
      initial={{ opacity: 0, y: 10, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 6, scale: 0.98 }}
      transition={{ duration: 0.2, ease: [0.2, 0.8, 0.2, 1] }}
      className="mt-3 overflow-hidden rounded-[12px] border border-mint/30 bg-surface shadow-soft"
      role="alertdialog"
      aria-label={c.title(a.agent ?? "The agent")}
    >
      <div className="p-3">
        <div className="flex items-start gap-2.5">
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-cyan/12 text-cyan">
            <Icon className="size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-semibold leading-snug">{c.title(a.agent ?? "The agent")}</div>
            <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11.5px] text-muted">
              <Favicon url={a.favIconUrl} />
              <span className="truncate">{hostOf(a.url) || a.title}</span>
            </div>
          </div>
        </div>
        <p className="mt-2 text-[12px] leading-relaxed text-muted">{a.reason ?? c.body}</p>
        <div className="mt-3 flex flex-wrap gap-1.5">
          <Button tone="primary" size="sm" onClick={() => decide("once")}>
            {a.kind === "claim" ? "Allow once" : "Allow"}
          </Button>
          {(a.kind === "claim" || a.kind === "deep") && (
            <Button size="sm" onClick={() => decide("always")}>
              Always this site
            </Button>
          )}
          <Button size="sm" tone="subtle" className="text-bad hover:text-bad" onClick={() => decide("deny")}>
            Deny
          </Button>
        </div>
      </div>
      <div className="h-[2px] bg-[var(--line)]">
        <div
          className="accent-grad h-full transition-[width] duration-500 ease-linear"
          style={{ width: `${total > 0 ? (left / total) * 100 : 0}%` }}
        />
      </div>
    </motion.section>
  );
}
