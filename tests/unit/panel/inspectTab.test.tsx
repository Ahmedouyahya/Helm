// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it } from "vitest";
import type { Activity, PanelState, TabView } from "../../../packages/extension/src/common/types.ts";
import { useInspectTab } from "../../../packages/extension/src/panel/components/inspector/common.tsx";
import { useStore } from "../../../packages/extension/src/panel/store.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tab = (id: number, over: Partial<TabView> = {}): TabView => ({
  id,
  windowId: 1,
  title: `Tab ${id}`,
  url: `https://t${id}.test/`,
  active: false,
  owned: false,
  granted: true,
  deep: false,
  ...over,
});

function current(): number | undefined {
  let out: number | undefined;
  function Probe() {
    out = useInspectTab().tabId;
    return null;
  }
  act(() => createRoot(document.createElement("div")).render(<Probe />));
  return out;
}

const setTabs = (tabs: TabView[], running: PanelState["running"] = []) =>
  useStore.setState({ state: { tabs, running } as unknown as PanelState });

beforeEach(() => useStore.setState({ inspectTab: null, activity: [] }));

describe("which tab the Inspector shows", () => {
  it("follows the agent's running call, not the tab the user is looking at", () => {
    setTabs([tab(1, { active: true }), tab(2, { owned: true })], [{ id: "c", tool: "browser_click", summary: "", tabId: 2, started: 0 }]);
    expect(current()).toBe(2);
  });

  it("falls back to the agent's latest call, then the active tab", () => {
    setTabs([tab(1, { active: true }), tab(2, { owned: true })]);
    expect(current()).toBe(1);
    useStore.setState({ activity: [{ id: "a", tool: "browser_click", summary: "", status: "ok", started: 0, tabId: 2 } as Activity] });
    expect(current()).toBe(2);
  });

  it("keeps the user's pick while that tab exists", () => {
    setTabs([tab(1, { active: true }), tab(2, { owned: true })], [{ id: "c", tool: "browser_click", summary: "", tabId: 2, started: 0 }]);
    useStore.setState({ inspectTab: 1 });
    expect(current()).toBe(1);
    setTabs([tab(2, { owned: true, active: true })]);
    expect(current()).toBe(2);
  });
});
