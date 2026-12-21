import { Copy, RefreshCw } from "lucide-react";
import { useTabData } from "../../hooks/useTabData.ts";
import { t } from "../../i18n/index.ts";
import { copy } from "../../lib/clipboard.ts";
import { req } from "../../lib/rpc.ts";
import { Button } from "../ui.tsx";
import { PaneEmpty, useActiveTabId } from "./common.tsx";

export function StoragePane() {
  const tabId = useActiveTabId();
  const {
    data: loaded,
    error: err,
    reload: load,
  } = useTabData(tabId, async (id) => {
    const [storage, cookies] = await Promise.all([req({ cmd: "storage", tabId: id }), req({ cmd: "cookies", tabId: id }).catch(() => [])]);
    return { storage, cookies };
  });
  const data = loaded?.storage ?? null;
  const cookies = loaded?.cookies ?? [];
  if (tabId === undefined) return <PaneEmpty text={t("insp.storageTab")} />;
  const kv = (title: string, o: Record<string, string>) => (
    <section className="mb-3">
      <div className="mb-1 text-[11px] font-medium text-muted">
        {title} · {Object.keys(o).length}
      </div>
      {Object.keys(o).length ? (
        <ul className="mono space-y-px">
          {Object.entries(o).map(([k, v]) => (
            <li key={k} className="group flex gap-2 rounded px-1 py-0.5 hover-bg">
              <span className="shrink-0 text-cyan">{k}</span>
              <span className="truncate text-muted" title={v}>
                {v}
              </span>
              <button
                type="button"
                className="ms-auto opacity-0 group-hover:opacity-100"
                aria-label={t("common.copy", { x: k })}
                onClick={() => void copy(v)}
              >
                <Copy className="size-3 text-faint" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="text-[11.5px] text-faint">{t("insp.empty")}</div>
      )}
    </section>
  );
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3 pt-2">
      <div className="mb-2 flex justify-end">
        <Button size="sm" tone="subtle" onClick={() => void load()}>
          <RefreshCw className="size-3.5" /> {t("common.refresh")}
        </Button>
      </div>
      {err && <p className="mb-2 text-[12px] text-warn">{err}</p>}
      {data && kv("localStorage", data.local)}
      {data && kv("sessionStorage", data.session)}
      {kv(t("insp.cookies"), Object.fromEntries(cookies.map((c) => [`${c.name}${c.httpOnly ? " (httpOnly)" : ""}`, c.value])))}
    </div>
  );
}

// ───────── screenshots ─────────
