import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { useTabData } from "../../hooks/useTabData.ts";
import { req } from "../../lib/rpc.ts";
import { cx, IconButton } from "../ui.tsx";
import { FilterBar, PaneEmpty, useActiveTabId } from "./common.tsx";

/** How often the console pane refreshes while open. */
export const CONSOLE_POLL_MS = 1500;

export const LEVEL_TONE: Record<string, string> = {
  error: "text-bad",
  warn: "text-warn",
  info: "text-cyan",
  debug: "text-faint",
  log: "text-muted",
};

export function ConsolePane() {
  const tabId = useActiveTabId();
  const { data: list = [], reload: load } = useTabData(tabId, (id) => req({ cmd: "console", tabId: id }), { pollMs: CONSOLE_POLL_MS });
  const [q, setQ] = useState("");
  const [level, setLevel] = useState("all");
  const rows = list
    .filter((e) => (level === "all" || e.level === level) && (!q || e.text.toLowerCase().includes(q.toLowerCase())))
    .slice(-300);
  if (tabId === undefined) return <PaneEmpty text="Focus a tab to see its console." />;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <FilterBar value={q} onChange={setQ} placeholder="Filter messages…">
        <select
          value={level}
          onChange={(e) => setLevel(e.target.value)}
          aria-label="Level"
          className="h-7 rounded-[8px] border hairline bg-surface px-1.5 text-[11.5px] text-fg outline-none"
        >
          {["all", "error", "warn", "info", "log", "debug"].map((l) => (
            <option key={l}>{l}</option>
          ))}
        </select>
        <IconButton label="Refresh" className="size-7" onClick={() => void load()}>
          <RefreshCw className="size-3.5" />
        </IconButton>
      </FilterBar>
      {!rows.length ? (
        <PaneEmpty text="No console output captured. Helm records logs on tabs it drives, from the moment it attaches." />
      ) : (
        <ol className="mono min-h-0 flex-1 overflow-y-auto px-3 pb-3">
          {rows.map((e, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: append-only log; timestamps can collide
            <li key={`${e.at}-${i}`} className="border-t hairline py-1">
              <span className={cx("me-2 uppercase", LEVEL_TONE[e.level] ?? "text-muted")}>{e.level}</span>
              <span className="whitespace-pre-wrap break-words text-fg">{e.text}</span>
              {e.stack && <pre className="mt-0.5 whitespace-pre-wrap text-[11px] text-faint">{e.stack}</pre>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

// ───────── storage ─────────
