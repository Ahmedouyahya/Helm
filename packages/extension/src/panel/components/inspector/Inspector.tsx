import { motion } from "motion/react";
import { t as tr } from "../../i18n/index.ts";
import { type InspectorTab, useStore } from "../../store.ts";
import { cx } from "../ui.tsx";
import { ConsolePane } from "./ConsolePane.tsx";
import { InspectTabPicker } from "./common.tsx";
import { MapPane } from "./MapPane.tsx";
import { NetworkPane } from "./NetworkPane.tsx";
import { ShotsPane } from "./ShotsPane.tsx";
import { StoragePane } from "./StoragePane.tsx";

const TABS: InspectorTab[] = ["network", "console", "storage", "shots", "map"];

export function Inspector() {
  const tab = useStore((s) => s.inspector);
  const setInspector = useStore((s) => s.setInspector);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="px-3 pt-2" role="tablist" aria-label={tr("insp.label")}>
        <div className="flex rounded-[10px] border hairline bg-surface p-0.5">
          {TABS.map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              onClick={() => setInspector(t)}
              className={cx(
                "relative h-7 flex-1 rounded-[8px] text-[11.5px] font-semibold transition-colors",
                tab === t ? "text-fg" : "text-muted hover:text-fg",
              )}
            >
              {tab === t && (
                <motion.span
                  layoutId="insp-pill"
                  className="absolute inset-0 rounded-[8px] bg-[var(--press)]"
                  transition={{ duration: 0.18 }}
                />
              )}
              <span className="relative">{tr(`insp.${t}`)}</span>
            </button>
          ))}
        </div>
      </div>
      {tab !== "shots" && <InspectTabPicker />}
      {tab === "network" && <NetworkPane />}
      {tab === "console" && <ConsolePane />}
      {tab === "storage" && <StoragePane />}
      {tab === "shots" && <ShotsPane />}
      {tab === "map" && <MapPane />}
    </div>
  );
}
