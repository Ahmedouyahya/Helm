import type { SiteMap, Step } from "@helm/shared";
import { ArrowRight, CornerDownLeft, Keyboard, ListChecks, MousePointerClick, RefreshCw, StickyNote, Trash2 } from "lucide-react";
import { useTabData } from "../../hooks/useTabData.ts";
import { req } from "../../lib/rpc.ts";
import { useStore } from "../../store.ts";
import { Button, hostOf } from "../ui.tsx";
import { PaneEmpty, useActiveTabId } from "./common.tsx";

const ACT_ICON = { click: MousePointerClick, type: Keyboard, select: ListChecks, press: CornerDownLeft } as const;

/** Steps that lead somewhere first, then the most used. */
function ranked(steps: Step[]): Step[] {
  return [...steps].sort((a, b) => Number(Boolean(b.to)) - Number(Boolean(a.to)) || b.n - a.n);
}

/**
 * What Helm remembers about the site of the inspected tab: its pages, the actions that worked on
 * each and where they led. The agent gets the same thing as hints when it lands on a page.
 */
export function MapPane() {
  const tabId = useActiveTabId();
  const on = useStore((s) => s.state?.settings.memory ?? true);
  const url = useStore((s) => s.state?.tabs.find((t) => t.id === tabId)?.url);
  const toast = useStore((s) => s.toast);
  const { data, error, reload } = useTabData<SiteMap | null>(tabId, (id) => req({ cmd: "memoryMap", tabId: id }), { pollMs: 2500 });
  if (!on) return <PaneEmpty text="Site memory is off. Turn it on in Settings to let Helm remember what works on each site." />;
  if (tabId === undefined) return <PaneEmpty text="Focus a tab to see what Helm remembers about its site." />;
  const pages = Object.entries(data?.pages ?? {}).sort((a, b) => b[1].visits - a[1].visits || a[0].localeCompare(b[0]));
  const host = data ? hostOf(data.origin) : url ? hostOf(url) : "";
  const forget = async () => {
    if (!data) return;
    await req({ cmd: "memoryForget", site: data.origin });
    toast(`Forgot ${hostOf(data.origin)}`);
    void reload();
  };
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3 pt-2">
      <div className="mb-2 flex items-center gap-1.5">
        <div className="min-w-0 flex-1 truncate text-[11.5px] text-muted">
          {host}
          {pages.length > 0 && ` · ${pages.length} page${pages.length === 1 ? "" : "s"}`}
        </div>
        <Button size="sm" tone="subtle" onClick={() => void reload()}>
          <RefreshCw className="size-3.5" /> Refresh
        </Button>
        {pages.length > 0 && (
          <Button size="sm" tone="subtle" className="text-bad hover:text-bad" onClick={() => void forget()}>
            <Trash2 className="size-3.5" /> Forget
          </Button>
        )}
      </div>
      {error && <p className="mb-2 text-[12px] text-warn">{error}</p>}
      {!pages.length && !error && (
        <PaneEmpty text="Nothing remembered for this site yet. As the agent works here, Helm keeps the actions that worked and where they led." />
      )}
      <ul className="space-y-2">
        {pages.map(([key, p]) => (
          <li key={key} className="rounded-[12px] border hairline bg-surface px-3 py-2">
            <div className="flex items-baseline gap-2">
              <span className="mono min-w-0 truncate text-[12px] font-semibold text-[var(--accent-text)]" title={key}>
                {key}
              </span>
              <span className="ms-auto shrink-0 text-[11px] tabular-nums text-faint">
                {p.visits} visit{p.visits === 1 ? "" : "s"}
              </span>
            </div>
            {p.title && <div className="truncate text-[11.5px] text-muted">{p.title}</div>}
            {p.notes.map((n) => (
              <div key={n} className="mt-1.5 flex gap-1.5 text-[11.5px] leading-snug text-fg">
                <StickyNote className="mt-0.5 size-3 shrink-0 text-warn" />
                <span className="min-w-0 break-words">{n}</span>
              </div>
            ))}
            {p.steps.length > 0 && (
              <ul className="mt-1.5 space-y-0.5">
                {ranked(p.steps).map((s) => {
                  const Icon = ACT_ICON[s.act];
                  return (
                    <li key={`${s.act}:${s.role}:${s.name}`} className="flex items-center gap-1.5 text-[11.5px]">
                      <Icon className="size-3 shrink-0 text-faint" />
                      <span className="min-w-0 truncate" title={`${s.act} ${s.role} "${s.name}"`}>
                        <span className="text-muted">{s.act === "press" ? "press" : s.role}</span> {s.name}
                      </span>
                      {s.to && (
                        <span className="mono flex min-w-0 shrink items-center gap-1 text-muted">
                          <ArrowRight className="size-3 shrink-0 text-faint" />
                          <span className="truncate">{s.to}</span>
                        </span>
                      )}
                      {s.n > 1 && <span className="ms-auto shrink-0 tabular-nums text-faint">{s.n}×</span>}
                    </li>
                  );
                })}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
