import { type OutlineItem, pageUrl, type SiteMap, type Step, searchMap, siteOutline } from "@helm/shared/sitemap";
import {
  ArrowRight,
  ChevronRight,
  CornerDownLeft,
  ExternalLink,
  Keyboard,
  ListChecks,
  MousePointerClick,
  Plus,
  StickyNote,
  Trash2,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { useTabData } from "../../hooks/useTabData.ts";
import { t } from "../../i18n/index.ts";
import { req } from "../../lib/rpc.ts";
import { useStore } from "../../store.ts";
import { Button, cx, hostOf, IconButton } from "../ui.tsx";
import { FilterBar, PaneEmpty, useActiveTabId } from "./common.tsx";

const ACT_ICON = { click: MousePointerClick, type: Keyboard, select: ListChecks, press: CornerDownLeft } as const;

type Memory = { map: SiteMap; here: string } | null;
type Edit = Omit<Extract<Parameters<typeof req>[0], { cmd: "memoryEdit" }>, "cmd" | "site" | "page">;

/**
 * What Helm remembers about the site of the inspected tab: its pages as a tree, each under the one that
 * leads to it, with what worked there. The agent gets the same as hints when it lands on a page, so
 * whatever the user corrects here, the agent knows next time.
 */
export function MapPane() {
  const tabId = useActiveTabId();
  const on = useStore((s) => s.state?.settings.memory ?? true);
  const url = useStore((s) => s.state?.tabs.find((x) => x.id === tabId)?.url);
  const toast = useStore((s) => s.toast);
  const { data, error, reload } = useTabData<Memory>(tabId, (id) => req({ cmd: "memoryMap", tabId: id }), { pollMs: 2500 });
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [sure, setSure] = useState(false);
  const map = data?.map;
  const items = useMemo(() => (map ? siteOutline(map) : []), [map]);
  const found = useMemo(() => {
    if (!map || !query.trim()) return null;
    const hits = new Map<string, string>();
    for (const h of searchMap(map, query)) if (!hits.has(h.key)) hits.set(h.key, h.what);
    return hits;
  }, [map, query]);
  if (!on) return <PaneEmpty text={t("map.off")} />;
  if (tabId === undefined) return <PaneEmpty text={t("map.noTab")} />;
  if (error) return <PaneEmpty text={error} />;
  if (!map || !items.length) return <PaneEmpty text={t("map.none", { site: url ? hostOf(url) : "" })} />;

  const fail = (e: unknown) => toast((e as Error).message ?? String(e), "error");
  const edit = (page: string, what: Edit) => void req({ cmd: "memoryEdit", site: map.origin, page, ...what }).then(() => reload(), fail);
  const go = (key: string) => {
    const to = pageUrl(map, key);
    if (to) void chrome.tabs.update(tabId, { url: to }).catch(fail);
  };
  // a search shows pages alone, best match first; otherwise the tree
  const shown: (OutlineItem & { why?: string })[] = found
    ? [...found].map(([key, why]) => ({ ...(items.find((i) => i.key === key) ?? { key }), depth: 0, why }))
    : items;
  const toggle = (key: string) => {
    const next = new Set(open);
    if (!next.delete(key)) next.add(key);
    setOpen(next);
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <FilterBar value={query} onChange={setQuery} placeholder={t("map.search", { site: hostOf(map.origin) })}>
        {sure ? (
          <Button
            size="sm"
            tone="danger"
            onBlur={() => setSure(false)}
            onClick={() =>
              void req({ cmd: "memoryForget", site: map.origin }).then(() => {
                toast(t("map.forgot", { site: hostOf(map.origin) }));
                setSure(false);
                void reload();
              }, fail)
            }
          >
            {t("map.forgetAll")}
          </Button>
        ) : (
          <IconButton label={t("map.forgetAll")} onClick={() => setSure(true)}>
            <Trash2 className="size-3.5" />
          </IconButton>
        )}
      </FilterBar>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        {shown.length === 0 && <p className="px-1 py-3 text-[12px] text-muted">{t("map.noMatch")}</p>}
        <ul className="space-y-1">
          {shown.map((item) => (
            <PageRow
              key={item.key}
              item={item}
              map={map}
              here={item.key === data.here}
              open={open.has(item.key)}
              onToggle={() => toggle(item.key)}
              onGo={() => go(item.key)}
              onEdit={(e) => edit(item.key, e)}
            />
          ))}
        </ul>
        {!found && (map.menu?.length ?? 0) > 0 && (
          <div className="mt-3">
            <div className="mb-1 px-1 text-[11px] font-medium text-muted">{t("map.menu")}</div>
            <div className="flex flex-wrap gap-1">
              {map.menu?.map((l) => (
                <button
                  key={l.to}
                  type="button"
                  title={l.to}
                  onClick={() => go(l.to)}
                  className="max-w-full truncate rounded-full border hairline bg-surface px-2 py-0.5 text-[11.5px] text-muted hover:text-fg"
                >
                  {l.name}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

const INDENT_MAX = 5;

function PageRow({
  item,
  map,
  here,
  open,
  onToggle,
  onGo,
  onEdit,
}: {
  item: OutlineItem & { why?: string };
  map: SiteMap;
  here: boolean;
  open: boolean;
  onToggle: () => void;
  onGo: () => void;
  onEdit: (e: Edit) => void;
}) {
  const p = map.pages[item.key];
  const via = item.via?.name ?? item.menu;
  return (
    <li style={{ marginInlineStart: `${Math.min(item.depth, INDENT_MAX) * 12}px` }}>
      <div className={cx("rounded-[10px] border bg-surface", here ? "border-[var(--accent)]/50" : "hairline")}>
        <div className="flex items-center gap-1 pe-1">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            className="flex min-w-0 flex-1 items-center gap-1.5 p-1.5 text-start"
          >
            <ChevronRight
              className={cx("size-3.5 shrink-0 text-faint transition-transform rtl:-scale-x-100", open && "rotate-90 rtl:scale-x-100")}
            />
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline gap-1.5">
                <span dir="auto" className="min-w-0 truncate text-[12.5px] font-medium">
                  {p?.title || via || item.key}
                </span>
                {here && <span className="shrink-0 text-[11px] text-[var(--accent-text)]">{t("map.here")}</span>}
              </span>
              <span className="mono block truncate text-start text-[11px] text-faint" dir="ltr">
                {item.key}
              </span>
              {item.why && item.why !== "page" && <span className="block truncate text-[11px] text-muted">{item.why}</span>}
            </span>
            {(p?.notes.length ?? 0) > 0 && <StickyNote className="size-3 shrink-0 text-warn" aria-label={t("map.hasNote")} />}
          </button>
          {pageUrl(map, item.key) && !here && (
            <IconButton label={t("map.open")} onClick={onGo}>
              <ExternalLink className="size-3.5" />
            </IconButton>
          )}
        </div>
        {open && p && <PageDetails page={p} via={via} onEdit={onEdit} />}
      </div>
    </li>
  );
}

function PageDetails({ page, via, onEdit }: { page: SiteMap["pages"][string]; via?: string; onEdit: (e: Edit) => void }) {
  const [note, setNote] = useState("");
  const drop = (s: Step) => onEdit({ dropStep: { act: s.act, role: s.role, name: s.name } });
  return (
    <div className="space-y-1.5 border-t hairline px-2.5 py-2 text-[11.5px]">
      {via && (
        <p className="text-muted">
          {t("map.via")} <span className="text-fg">{via}</span>
        </p>
      )}
      {page.notes.map((n) => (
        <div key={n} className="flex items-start gap-1.5 leading-snug">
          <StickyNote className="mt-0.5 size-3 shrink-0 text-warn" />
          <span dir="auto" className="min-w-0 flex-1 break-words">
            {n}
          </span>
          <Remove label={t("map.removeNote")} onClick={() => onEdit({ dropNote: n })} />
        </div>
      ))}
      {page.steps.length > 0 && (
        <ul className="space-y-0.5">
          {page.steps.map((s) => {
            const Icon = ACT_ICON[s.act];
            return (
              <li key={`${s.act}:${s.role}:${s.name}`} className="flex items-center gap-1.5">
                <Icon className="size-3 shrink-0 text-faint" />
                <span dir="auto" className="min-w-0 truncate" title={s.name}>
                  {s.name}
                </span>
                {s.to && (
                  <span className="mono flex min-w-0 shrink items-center gap-1 text-muted">
                    <ArrowRight className="size-3 shrink-0 text-faint rtl:-scale-x-100" />
                    <span className="truncate" dir="ltr">
                      {s.to}
                    </span>
                  </span>
                )}
                <span className="ms-auto shrink-0 tabular-nums text-faint">{s.n > 1 && `${s.n}×`}</span>
                <Remove label={t("map.removeStep")} onClick={() => drop(s)} />
              </li>
            );
          })}
        </ul>
      )}
      {(page.fields?.length ?? 0) > 0 && (
        <p className="break-words text-muted">
          {t("map.fields")} {page.fields?.join(" · ")}
        </p>
      )}
      <form
        className="flex gap-1.5 pt-0.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (note.trim()) onEdit({ addNote: note.trim() });
          setNote("");
        }}
      >
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={240}
          placeholder={t("map.notePlaceholder")}
          aria-label={t("map.addNote")}
          className="h-7 min-w-0 flex-1 rounded-[8px] border hairline bg-ink px-2 text-[12px] outline-none focus:border-[var(--accent)]"
        />
        <IconButton label={t("map.addNote")} type="submit" disabled={!note.trim()}>
          <Plus className="size-3.5" />
        </IconButton>
      </form>
      <button type="button" className="text-[11.5px] text-bad hover:underline" onClick={() => onEdit({ remove: true })}>
        {t("map.forgetPage")}
      </button>
    </div>
  );
}

function Remove({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className="shrink-0 rounded p-0.5 text-faint hover:text-bad">
      <X className="size-3" />
    </button>
  );
}
