import type { LucideIcon } from "lucide-react";
import {
  Camera,
  Circle,
  Crosshair,
  Eye,
  FileText,
  Hand,
  Leaf,
  MessageSquare,
  Pause,
  Play,
  Plus,
  Route,
  Sailboat,
  ScanLine,
  Search,
  Settings,
  SquareTerminal,
  Zap,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Mode } from "../../common/types.ts";
import { activeTab } from "../hooks/useActiveTab.ts";
import { type Key, t } from "../i18n/index.ts";
import { copy } from "../lib/clipboard.ts";
import { exportActivity } from "../lib/export-activity.ts";
import { req } from "../lib/rpc.ts";
import { useStore } from "../store.ts";
import { cx, Kbd } from "./ui.tsx";

interface Cmd {
  id: string;
  label: string;
  hint?: string;
  /** other words that find it */
  keys?: string;
  icon: LucideIcon;
  run: () => unknown;
  /** only shown when the search asks for it by name */
  hidden?: boolean;
}

const MODE_CMDS: { id: Mode; label: Key; icon: LucideIcon }[] = [
  { id: "fast", label: "mode.fast", icon: Zap },
  { id: "demo", label: "mode.demo", icon: Eye },
  { id: "eco", label: "mode.eco", icon: Leaf },
];

function useCommands(): Cmd[] {
  const state = useStore((s) => s.state);
  const toast = useStore((s) => s.toast);
  const recording = Boolean(state?.flowRecording);
  return useMemo(() => {
    const paused = Boolean(state?.paused);
    const fail = (e: unknown) => toast(String((e as Error).message ?? e), "error");
    const go = useStore.getState;
    const mode = state?.settings.mode;
    return [
      paused
        ? { id: "resume", label: t("palette.resume"), icon: Play, keys: "continue start", run: () => req({ cmd: "resume" }) }
        : { id: "stop", label: t("palette.stop"), hint: "Alt+Shift+P", icon: Pause, keys: "pause halt", run: () => req({ cmd: "pause" }) },
      state?.takeover
        ? { id: "handback", label: t("palette.handback"), icon: Hand, run: () => req({ cmd: "handback" }) }
        : {
            id: "takeover",
            label: t("palette.takeover"),
            hint: t("palette.takeoverHint"),
            icon: Hand,
            keys: "manual",
            run: () => req({ cmd: "takeover" }),
          },
      { id: "chat", label: t("palette.chat"), icon: MessageSquare, keys: "chat message model api key", run: () => go().setView("chat") },
      { id: "flows", label: t("palette.flows"), icon: Route, keys: "automate replay macro", run: () => go().setView("flows") },
      recording
        ? { id: "rec-stop", label: t("palette.recStop"), icon: Circle, keys: "flow", run: () => go().setView("flows") }
        : {
            id: "rec",
            label: t("palette.rec"),
            icon: Circle,
            keys: "macro automate",
            run: () =>
              activeTab().then(
                (a) =>
                  a ? req({ cmd: "flowRecord", tabId: a.id }).then(() => go().setView("flows")) : fail(new Error(t("palette.noTab"))),
                fail,
              ),
          },
      ...MODE_CMDS.filter((m) => m.id !== mode).map((m) => ({
        id: `mode-${m.id}`,
        label: t("palette.switchMode", { mode: t("mode.suffix", { name: t(m.label) }) }),
        icon: m.icon,
        keys: "mode speed",
        run: () => req({ cmd: "settings", patch: { mode: m.id } }),
      })),
      { id: "newtab", label: t("palette.newTab"), icon: Plus, run: () => req({ cmd: "newTab" }) },
      {
        id: "snapshot",
        label: t("palette.snapshot"),
        hint: t("palette.snapshotHint"),
        icon: ScanLine,
        keys: "accessibility tree refs",
        run: () => req({ cmd: "snapshot" }).then((txt) => copy(txt, t("palette.snapshotCopied")), fail),
      },
      {
        id: "markdown",
        label: t("palette.markdown"),
        icon: FileText,
        keys: "text read",
        run: () => req({ cmd: "markdown" }).then((txt) => copy(txt, t("palette.markdownCopied")), fail),
      },
      {
        id: "pick",
        label: t("palette.pick"),
        hint: t("palette.pickHint"),
        icon: Crosshair,
        keys: "select inspect",
        run: () =>
          req({ cmd: "pick" }).then((r) => {
            if (r) void copy(`${r.ref}  ${r.selector}${r.name ? `  "${r.name}"` : ""}`, `Copied ${r.ref}`);
          }, fail),
      },
      {
        id: "overlay",
        label: state?.settings.overlay ? t("palette.overlayHide") : t("palette.overlayShow"),
        icon: Eye,
        run: () => req({ cmd: "toggleOverlay" }),
      },
      { id: "network", label: t("palette.network"), icon: Search, keys: "requests http", run: () => go().setInspector("network") },
      { id: "console", label: t("palette.console"), icon: SquareTerminal, keys: "logs errors", run: () => go().setInspector("console") },
      { id: "shots", label: t("palette.shots"), icon: Camera, keys: "pictures images", run: () => go().setInspector("shots") },
      { id: "export", label: t("palette.export"), hint: "Markdown", icon: FileText, keys: "download log", run: () => exportActivity("md") },
      { id: "settings", label: t("palette.settings"), icon: Settings, keys: "preferences options", run: () => go().setView("settings") },
      {
        id: "antigravity",
        label: go().lift ? "Back to the water" : "import antigravity",
        hint: "137",
        icon: Sailboat,
        keys: "137 float fly boat",
        hidden: true,
        run: () => go().setLift(!go().lift),
      },
    ];
  }, [state?.paused, state?.takeover, state?.settings.overlay, state?.settings.mode, recording, toast]);
}

/** Rank a command against the search: label start, word start, then anywhere, then other words. 0 = no match. */
export function score(c: Pick<Cmd, "label" | "hint" | "keys" | "hidden">, q: string): number {
  const s = q.trim().toLowerCase();
  if (!s) return c.hidden ? 0 : 1;
  const label = c.label.toLowerCase();
  const rest = `${c.hint ?? ""} ${c.keys ?? ""}`.toLowerCase();
  if (c.hidden) return label.includes(s) || rest.split(/\s+/).includes(s) ? 5 : 0;
  if (label.startsWith(s)) return 4;
  if (label.split(/\s+/).some((w) => w.startsWith(s))) return 3;
  if (label.includes(s)) return 2;
  // every typed word found somewhere: "copy md" finds "Copy page as Markdown"
  const words = s.split(/\s+/);
  const all = `${label} ${rest}`;
  return words.every((w) => all.split(/\s+/).some((x) => x.startsWith(w))) ? 1.5 : 0;
}

export function Palette() {
  const open = useStore((s) => s.palette);
  const setOpen = useStore((s) => s.setPalette);
  const cmds = useCommands();
  const [q, setQ] = useState("");
  const [i, setI] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const back = useRef<Element | null>(null);
  // the pointer only takes the selection when it really moves: a list scrolling under a still mouse must not
  const moved = useRef(false);
  const list = useMemo(
    () =>
      cmds
        .map((c, n) => ({ c, s: score(c, q), n }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s || a.n - b.n)
        .map((x) => x.c),
    [cmds, q],
  );
  const sel = Math.min(i, Math.max(list.length - 1, 0));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen(!useStore.getState().palette);
      } else if (e.key === "Escape" && useStore.getState().palette) {
        // also when focus left the search box (a command was clicked)
        e.preventDefault();
        setOpen(false);
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [setOpen]);
  useEffect(() => {
    if (open) {
      back.current = document.activeElement;
      setQ("");
      setI(0);
      moved.current = false;
      requestAnimationFrame(() => input.current?.focus());
    } else if (back.current instanceof HTMLElement && document.contains(back.current)) {
      // focus goes back where it was, so typing in the chat box or a field carries on
      back.current.focus();
      back.current = null;
    }
  }, [open]);

  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.children[sel]?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  const run = (c: Cmd | undefined) => {
    if (!c) return;
    setOpen(false);
    Promise.resolve(c.run()).catch((e: Error) => useStore.getState().toast(e.message, "error"));
  };
  const step = (d: number) => {
    moved.current = false;
    if (list.length) setI((sel + d + list.length) % list.length);
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.12 }}
          className="fixed inset-0 z-50 flex flex-col bg-black/40 px-2 pt-[min(64px,12vh)] pb-3 min-[360px]:px-3"
          onClick={() => setOpen(false)}
        >
          <motion.div
            initial={{ y: -8, scale: 0.98 }}
            animate={{ y: 0, scale: 1 }}
            exit={{ y: -8, scale: 0.98 }}
            transition={{ duration: 0.16, ease: [0.2, 0.8, 0.2, 1] }}
            onClick={(e) => e.stopPropagation()}
            onMouseMove={() => {
              moved.current = true;
            }}
            role="dialog"
            aria-label={t("palette.label")}
            className="mx-auto flex min-h-0 w-full max-w-[520px] flex-col overflow-hidden rounded-[14px] border hairline bg-surface shadow-soft"
          >
            <div className="flex shrink-0 items-center gap-2 border-b hairline px-3">
              <Search className="size-4 shrink-0 text-faint" />
              <input
                ref={input}
                data-plain
                value={q}
                role="combobox"
                aria-expanded
                aria-controls="palette-list"
                aria-activedescendant={list[sel] ? `cmd-${list[sel].id}` : undefined}
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => {
                  setQ(e.target.value);
                  setI(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown" || (e.key === "Tab" && !e.shiftKey)) {
                    e.preventDefault();
                    step(1);
                  } else if (e.key === "ArrowUp" || (e.key === "Tab" && e.shiftKey)) {
                    e.preventDefault();
                    step(-1);
                  } else if (e.key === "Home" && !q) {
                    e.preventDefault();
                    setI(0);
                  } else if (e.key === "End" && !q) {
                    e.preventDefault();
                    setI(list.length - 1);
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    run(list[sel]);
                  } else if (e.key === "Escape") setOpen(false);
                }}
                placeholder={t("palette.search")}
                aria-label={t("palette.search")}
                className="h-11 min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-faint"
              />
              <span className="hidden min-[340px]:inline">
                <Kbd>Esc</Kbd>
              </span>
            </div>
            <div
              ref={listRef}
              id="palette-list"
              role="listbox"
              aria-label={t("palette.label")}
              className="min-h-0 overflow-y-auto overscroll-contain p-1"
            >
              {list.map((c, idx) => (
                <div
                  key={c.id}
                  id={`cmd-${c.id}`}
                  role="option"
                  tabIndex={-1}
                  aria-selected={idx === sel}
                  onMouseMove={() => moved.current && idx !== sel && setI(idx)}
                  onClick={() => run(c)}
                  onKeyDown={(e) => e.key === "Enter" && run(c)}
                  className={cx(
                    "flex w-full cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-start text-[12.5px]",
                    idx === sel ? "bg-[var(--press)] text-fg" : "text-muted",
                  )}
                >
                  <c.icon className="size-4 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{c.label}</span>
                  {c.hint && <span className="hidden shrink-0 text-[11px] text-faint min-[360px]:inline">{c.hint}</span>}
                </div>
              ))}
              {!list.length && <div className="px-3 py-4 text-center text-[12px] text-muted">{t("palette.none")}</div>}
            </div>
            <div className="hidden shrink-0 items-center gap-3 border-t hairline px-3 py-1.5 text-[11px] text-faint min-[340px]:flex">
              <span>
                <Kbd>↑</Kbd> <Kbd>↓</Kbd> {t("palette.move")}
              </span>
              <span>
                <Kbd>Enter</Kbd> {t("palette.run")}
              </span>
              <span className="ms-auto">
                <Kbd>Ctrl</Kbd> <Kbd>K</Kbd>
              </span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
