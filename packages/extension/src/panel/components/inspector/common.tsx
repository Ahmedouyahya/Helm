import type { TabView } from "../../../common/types.ts";
import { t as tr } from "../../i18n/index.ts";
import { useStore } from "../../store.ts";

/**
 * The tab the Inspector shows. The agent works in background tabs, so by default it follows the
 * agent: the tab of the running call, else of its latest call, else the active tab. A tab the user
 * picks wins while it exists.
 */
export function useActiveTabId(): number | undefined {
  return useInspectTab().tabId;
}

export function useInspectTab(): { tabId: number | undefined; options: TabView[] } {
  const tabs = useStore((s) => s.state?.tabs ?? []);
  const picked = useStore((s) => s.inspectTab);
  const runningTab = useStore((s) => s.state?.running.find((r) => r.tabId !== undefined)?.tabId);
  const lastAgentTab = useStore((s) => s.activity.findLast((a) => a.tabId !== undefined)?.tabId);
  const exists = (id: number | null | undefined): id is number => id !== null && id !== undefined && tabs.some((t) => t.id === id);
  const options = tabs.filter((t) => t.granted || t.active);
  const tabId = exists(picked)
    ? picked
    : exists(runningTab)
      ? runningTab
      : exists(lastAgentTab)
        ? lastAgentTab
        : (tabs.find((t) => t.active && t.granted)?.id ?? tabs.find((t) => t.active)?.id);
  return { tabId, options };
}

/** "Inspecting: <tab>" picker shown above the panes. */
export function InspectTabPicker() {
  const { tabId, options } = useInspectTab();
  if (options.length < 2) return null;
  return (
    <label className="flex items-center gap-2 px-3 pt-2 text-[11.5px] text-muted">
      <span className="shrink-0">{tr("insp.inspecting")}</span>
      <select
        value={tabId ?? ""}
        onChange={(e) => useStore.setState({ inspectTab: Number(e.target.value) })}
        className="h-7 min-w-0 flex-1 truncate rounded-[8px] border hairline bg-surface px-1.5 text-[12px] text-fg outline-none focus:border-cyan/50"
      >
        {options.map((t) => (
          <option key={t.id} value={t.id}>
            {t.title}
            {t.owned ? ` ${tr("insp.helmTab")}` : t.active ? ` ${tr("insp.active")}` : ""}
          </option>
        ))}
      </select>
    </label>
  );
}

export function FilterBar({
  value,
  onChange,
  placeholder,
  children,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-1.5 px-3 py-2">
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="h-7 min-w-0 flex-1 rounded-[8px] border hairline bg-surface px-2.5 text-[12px] text-fg outline-none placeholder:text-faint focus:border-cyan/50"
      />
      {children}
    </div>
  );
}

// ───────── network ─────────

export function PaneEmpty({ text }: { text: string }) {
  return <p className="mx-6 mt-8 text-center text-[12px] text-muted">{text}</p>;
}

export function Pre({ label, text }: { label: string; text: string }) {
  return (
    <div className="mb-2">
      <div className="mb-0.5 text-[11px] font-medium text-muted">{label}</div>
      <pre className="mono max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-lg border hairline bg-ink p-2 text-muted">
        {text}
      </pre>
    </div>
  );
}

// ───────── console ─────────
