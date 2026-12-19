// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import type { Activity, NetEntry } from "../../../packages/extension/src/common/types.ts";

const { applyEvent, PANEL_ACTIVITY_CAP, useStore } = await import("../../../packages/extension/src/panel/store.ts");

const act = (id: string): Activity => ({ id, tool: "browser_tabs", summary: id, status: "ok", started: 0 });
const net = (id: string, tabId: number): NetEntry => ({ id, tabId, url: "u", method: "GET", type: "xhr", started: 0, source: "cdp" });

beforeEach(() => useStore.setState({ activity: [], added: 0, net: new Map(), netTab: null }));

describe("panel store events", () => {
  it("counts new activity even after the list is capped, and not updates", () => {
    for (let i = 0; i < PANEL_ACTIVITY_CAP + 5; i++) applyEvent({ type: "activity", entry: act(`a${i}`) });
    applyEvent({ type: "activity", entry: { ...act("a400"), status: "error" } });
    const s = useStore.getState();
    expect(s.activity).toHaveLength(PANEL_ACTIVITY_CAP);
    expect(s.added).toBe(PANEL_ACTIVITY_CAP + 5 + 1);
    applyEvent({ type: "activity", entry: { ...act(`a${PANEL_ACTIVITY_CAP + 4}`), summary: "updated" } });
    expect(useStore.getState().added).toBe(PANEL_ACTIVITY_CAP + 6);
  });

  it("keeps only network entries of the tab the pane shows", () => {
    applyEvent({ type: "net", tabId: 1, entry: net("x", 1) });
    expect(useStore.getState().net.size).toBe(0);
    useStore.setState({ netTab: 2 });
    applyEvent({ type: "net", tabId: 1, entry: net("x", 1) });
    applyEvent({ type: "net", tabId: 2, entry: net("y", 2) });
    expect([...useStore.getState().net.keys()]).toEqual(["y"]);
  });
});
