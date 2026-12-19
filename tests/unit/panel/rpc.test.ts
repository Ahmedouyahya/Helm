// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeEvent } from "../../support/chrome-fake.ts";

const { link, pendingRequests, req, setSettings } = await import("../../../packages/extension/src/panel/lib/rpc.ts");
const { useStore } = await import("../../../packages/extension/src/panel/store.ts");

function fakePort() {
  const onMessage = new FakeEvent<[unknown]>();
  const onDisconnect = new FakeEvent<[]>();
  const sent: { id: number; req: { cmd: string } }[] = [];
  const port = { onMessage, onDisconnect, postMessage: (m: { id: number; req: { cmd: string } }) => sent.push(m) };
  return { port: port as unknown as chrome.runtime.Port, onMessage, onDisconnect, sent };
}

afterEach(() => vi.useRealTimers());

describe("panel rpc", () => {
  it("answers requests by id and applies other events to the store", async () => {
    const f = fakePort();
    link(() => f.port);
    const p = req({ cmd: "snapshot" });
    expect(f.sent[0]?.req.cmd).toBe("snapshot");
    f.onMessage.dispatch({ type: "res", id: f.sent[0]?.id, ok: true, data: "page" });
    await expect(p).resolves.toBe("page");
    f.onMessage.dispatch({ type: "activity", entry: { id: "a1", tool: "browser_tabs", summary: "x", status: "ok", started: 0 } });
    expect(useStore.getState().activity.map((a) => a.id)).toEqual(["a1"]);
    expect(pendingRequests()).toBe(0);
  });

  it("fails pending requests at once when the worker restarts, and reconnects", async () => {
    vi.useFakeTimers();
    const ports = [fakePort(), fakePort()];
    let n = 0;
    link(() => (ports[n++] ?? fakePort()).port);
    const p = req({ cmd: "shots" });
    ports[0]?.onDisconnect.dispatch();
    await expect(p).rejects.toThrow("Helm restarted");
    expect(useStore.getState().linked).toBe(false);
    vi.advanceTimersByTime(300);
    expect(n).toBe(2);
  });

  it("times out and clears the request", async () => {
    vi.useFakeTimers();
    const f = fakePort();
    link(() => f.port);
    const p = req({ cmd: "net" });
    vi.advanceTimersByTime(20_001);
    await expect(p).rejects.toThrow("Timed out");
    expect(pendingRequests()).toBe(0);
  });

  it("shows a failed settings change as a toast", async () => {
    const f = fakePort();
    link(() => f.port);
    const p = setSettings({ theme: "light" });
    f.onMessage.dispatch({ type: "res", id: f.sent[0]?.id, ok: false, error: "nope" });
    await p;
    expect(useStore.getState().toasts.at(-1)).toMatchObject({ tone: "error", text: expect.stringContaining("nope") });
  });
});
