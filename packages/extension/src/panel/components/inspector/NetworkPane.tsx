import { Circle, Copy, Trash2, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { NetEntry } from "../../../common/types.ts";
import { copy } from "../../lib/clipboard.ts";
import { req } from "../../lib/rpc.ts";
import { useStore } from "../../store.ts";
import { cx, fmtMs, IconButton, Tip } from "../ui.tsx";
import { FilterBar, PaneEmpty, Pre, useActiveTabId } from "./common.tsx";

export function statusTone(e: NetEntry): string {
  if (e.failed) return "text-bad";
  if (e.mocked) return "text-cyan";
  if (!e.status) return "text-faint";
  if (e.status >= 400) return "text-bad";
  if (e.status >= 300) return "text-warn";
  return "text-ok";
}

export function NetworkPane() {
  const tabId = useActiveTabId();
  const net = useStore((s) => s.net);
  const capturing = useStore((s) => (tabId !== undefined ? (s.state?.netCapture ?? []).includes(tabId) : false));
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<NetEntry | null>(null);
  const load = useCallback(async () => {
    if (tabId === undefined) return;
    // live entries for other tabs are dropped from here on (see store applyEvent)
    useStore.setState({ netTab: tabId, net: new Map() });
    const list = await req({ cmd: "net", tabId }).catch(() => []);
    if (useStore.getState().netTab === tabId) useStore.setState({ net: new Map(list.map((e) => [e.id, e])) });
  }, [tabId]);
  useEffect(() => {
    void load();
  }, [load]);
  const rows = useMemo(() => {
    const all = [...net.values()];
    const f = q.trim().toLowerCase();
    return (
      f
        ? all.filter(
            (e) =>
              e.url.toLowerCase().includes(f) || e.type.includes(f) || String(e.status ?? "").startsWith(f) || e.method.toLowerCase() === f,
          )
        : all
    ).slice(-300);
  }, [net, q]);
  if (tabId === undefined) return <PaneEmpty text="Focus a tab to inspect its network." />;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <FilterBar value={q} onChange={setQ} placeholder="Filter URL, type, status (4xx)…">
        <Tip label={capturing ? "Stop recording" : "Record network for this tab"}>
          <button
            type="button"
            onClick={() => void req({ cmd: "netCapture", tabId, enable: !capturing })}
            className={cx(
              "grid size-7 place-items-center rounded-[8px] border hairline",
              capturing ? "bg-bad/12 text-bad" : "bg-surface text-muted hover:text-fg",
            )}
            aria-label={capturing ? "Stop recording" : "Record"}
          >
            <Circle className={cx("size-3", capturing && "breathe fill-current")} />
          </button>
        </Tip>
        <IconButton
          label="Clear"
          className="size-7"
          onClick={() => void req({ cmd: "netClear", tabId }).then(() => useStore.setState({ net: new Map() }))}
        >
          <Trash2 className="size-3.5" />
        </IconButton>
      </FilterBar>
      {!rows.length ? (
        <PaneEmpty
          text={
            capturing
              ? "Recording… requests appear here as the page loads."
              : "Press record (or let the agent call browser_network) to capture requests."
          }
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
          <table className="w-full table-fixed text-[11.5px]">
            <thead className="sticky top-0 bg-ink text-start text-[11px] text-faint">
              <tr>
                <th className="w-[46px] py-1 font-semibold">Status</th>
                <th className="py-1 font-semibold">Request</th>
                <th className="w-[52px] py-1 text-end font-semibold">Time</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <tr
                  key={e.id}
                  onClick={() => setSel(e)}
                  className={cx("cursor-pointer border-t hairline hover-bg", sel?.id === e.id && "bg-[var(--press)]")}
                >
                  <td className={cx("py-1 font-mono tabular-nums", statusTone(e))}>
                    {e.failed ? "ERR" : e.mocked ? "MOCK" : (e.status ?? "…")}
                  </td>
                  <td className="truncate py-1 pe-2" title={e.url}>
                    <span className="me-1 font-mono text-[11px] text-faint">{e.method}</span>
                    {pathOf(e.url)}
                    <span className="ms-1 text-[11px] text-faint">{e.type}</span>
                  </td>
                  <td className="py-1 text-end tabular-nums text-faint">{e.ended ? fmtMs(Math.round(e.ended - e.started)) : "…"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <AnimatePresence>{sel && <NetDetail e={net.get(sel.id) ?? sel} onClose={() => setSel(null)} />}</AnimatePresence>
    </div>
  );
}

export function pathOf(u: string): string {
  try {
    const url = new URL(u);
    return `${url.pathname}${url.search}` || u;
  } catch {
    return u;
  }
}

export function NetDetail({ e, onClose }: { e: NetEntry; onClose: () => void }) {
  const hdr = (h?: Record<string, string>) =>
    Object.entries(h ?? {})
      .map(([k, v]) => `${k}: ${v}`)
      .join("\n") || "(none)";
  return (
    <motion.div
      initial={{ y: "100%" }}
      animate={{ y: 0 }}
      exit={{ y: "100%" }}
      transition={{ duration: 0.2, ease: [0.2, 0.8, 0.2, 1] }}
      className="absolute inset-x-0 bottom-0 z-20 max-h-[60%] overflow-y-auto rounded-t-[14px] border-t hairline bg-surface p-3 shadow-soft"
    >
      <div className="mb-2 flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="break-all text-[12px] font-semibold">
            {e.method} {e.url}
          </div>
          <div className="text-[11px] text-muted">
            {e.failed ?? `${e.status ?? "pending"} ${e.statusText ?? ""}`} · {e.type} · {e.mimeType ?? ""}{" "}
            {e.size ? `· ${(e.size / 1024).toFixed(1)} KB` : ""} {e.mocked ? `· ${e.mocked}` : ""}
          </div>
        </div>
        <IconButton label="Copy URL" className="size-7" onClick={() => void copy(e.url, "URL copied")}>
          <Copy className="size-3.5" />
        </IconButton>
        <IconButton label="Close" className="size-7" onClick={onClose}>
          <X className="size-3.5" />
        </IconButton>
      </div>
      <Pre label="Request headers" text={hdr(e.requestHeaders)} />
      {e.postData && <Pre label="Request body" text={e.postData} />}
      <Pre label="Response headers" text={hdr(e.responseHeaders)} />
    </motion.div>
  );
}
