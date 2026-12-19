import { create } from "zustand";
import type { Activity, NetEntry, PanelEvent, PanelState, Shot } from "../common/types.ts";
import { applyTheme } from "./lib/theme.ts";

export type View = "activity" | "chat" | "flows" | "tabs" | "inspector" | "settings";
export type InspectorTab = "network" | "console" | "storage" | "shots" | "map";

interface Toast {
  id: number;
  text: string;
  tone?: "ok" | "warn" | "error";
}

interface Store {
  state: PanelState | null;
  activity: Activity[];
  /** count of activity entries ever added (not capped) */
  added: number;
  net: Map<string, NetEntry>;
  netTab: number | null;
  /** the tab the Inspector shows when the user picked one (else it follows the agent) */
  inspectTab: number | null;
  shots: Shot[];
  linked: boolean;
  view: View;
  inspector: InspectorTab;
  palette: boolean;
  toasts: Toast[];
  /** import antigravity: the boat leaves the water */
  lift: boolean;
  setLift: (on: boolean) => void;
  setView: (v: View) => void;
  setInspector: (t: InspectorTab) => void;
  setPalette: (o: boolean) => void;
  toast: (text: string, tone?: Toast["tone"]) => void;
}

export const useStore = create<Store>((set, get) => ({
  state: null,
  activity: [],
  added: 0,
  net: new Map(),
  netTab: null,
  inspectTab: null,
  shots: [],
  linked: false,
  view: "activity",
  inspector: "network",
  palette: false,
  toasts: [],
  lift: false,
  setLift: (lift) => set({ lift }),
  setView: (view) => set({ view }),
  setInspector: (inspector) => set({ inspector, view: "inspector" }),
  setPalette: (palette) => set({ palette }),
  toast: (text, tone = "ok") => {
    const id = Date.now() + Math.random();
    set({ toasts: [...get().toasts.slice(-2), { id, text, tone }] });
    setTimeout(() => set({ toasts: get().toasts.filter((t) => t.id !== id) }), 2400);
  },
}));

// ───────── events from the service worker ─────────

/** Most activity entries kept in the panel (the worker keeps ACTIVITY_CAP). */
export const PANEL_ACTIVITY_CAP = 300;
const NET_CAP = 600;
const SHOTS_CAP = 12;

/** Apply one worker event to the store. Responses to requests are handled by lib/rpc.ts. */
export function applyEvent(ev: Exclude<PanelEvent, { type: "res" }>): void {
  const s = useStore.getState();
  switch (ev.type) {
    case "init":
      useStore.setState({ state: ev.state, activity: ev.activity.slice(-PANEL_ACTIVITY_CAP), linked: true });
      applyTheme(ev.state.settings.theme);
      break;
    case "state":
      if (s.state?.settings.theme !== ev.state.settings.theme) applyTheme(ev.state.settings.theme);
      useStore.setState({ state: ev.state });
      break;
    case "activity": {
      const list = s.activity;
      const i = list.findIndex((a) => a.id === ev.entry.id);
      const isNew = i < 0;
      const next = isNew ? [...list, ev.entry] : [...list.slice(0, i), ev.entry, ...list.slice(i + 1)];
      // `added` counts new entries ever seen, so "N new" keeps counting after the list is capped
      useStore.setState({ activity: next.slice(-PANEL_ACTIVITY_CAP), added: s.added + (isNew ? 1 : 0) });
      break;
    }
    case "activityClear":
      useStore.setState({ activity: [] });
      break;
    case "net": {
      // only the tab the network pane shows; nothing until it chose one
      if (ev.tabId !== s.netTab) return;
      const m = new Map(s.net);
      m.set(ev.entry.id, ev.entry);
      if (m.size > NET_CAP) m.delete(m.keys().next().value as string);
      useStore.setState({ net: m });
      break;
    }
    case "shot":
      useStore.setState({ shots: [...s.shots, ev.shot].slice(-SHOTS_CAP) });
      break;
  }
}
