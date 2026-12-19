import { motion } from "motion/react";
import { type InspectorTab, useStore } from "../../store.ts";
import { cx } from "../ui.tsx";
import { ConsolePane } from "./ConsolePane.tsx";
import { InspectTabPicker } from "./common.tsx";
import { MapPane } from "./MapPane.tsx";
import { NetworkPane } from "./NetworkPane.tsx";
import { ShotsPane } from "./ShotsPane.tsx";
import { StoragePane } from "./StoragePane.tsx";

export const TABS: { id: InspectorTab; label: string }[] = [
  { id: "network", label: "Network" },
  { id: "console", label: "Console" },
  { id: "storage", label: "Storage" },
  { id: "shots", label: "Shots" },
  { id: "map", label: "Map" },
];

export function Inspector() {
  const tab = useStore((s) => s.inspector);
  const setInspector = useStore((s) => s.setInspector);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="px-3 pt-2" role="tablist" aria-label="Inspector">
        <div className="flex rounded-[10px] border hairline bg-surface p-0.5">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setInspector(t.id)}
              className={cx(
                "relative h-7 flex-1 rounded-[8px] text-[11.5px] font-semibold transition-colors",
                tab === t.id ? "text-fg" : "text-muted hover:text-fg",
              )}
            >
              {tab === t.id && (
                <motion.span
                  layoutId="insp-pill"
                  className="absolute inset-0 rounded-[8px] bg-[var(--press)]"
                  transition={{ duration: 0.18 }}
                />
              )}
              <span className="relative">{t.label}</span>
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
