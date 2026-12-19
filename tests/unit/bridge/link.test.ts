import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { SocketLink } from "../../../packages/bridge/src/hub/link.ts";

class FakeWs extends EventEmitter {
  readyState: number = WebSocket.OPEN;
  sent: string[] = [];
  terminated = false;
  send(s: string) {
    this.sent.push(s);
  }
  terminate() {
    this.terminated = true;
    this.readyState = WebSocket.CLOSED;
    this.emit("close");
  }
  close() {
    this.terminate();
  }
}

afterEach(() => vi.useRealTimers());

describe("SocketLink", () => {
  it("pings and terminates a silent socket", () => {
    vi.useFakeTimers();
    const ws = new FakeWs();
    const link = new SocketLink(ws as unknown as WebSocket, "test");
    link.startHeartbeat(1000);
    vi.advanceTimersByTime(1000);
    expect(ws.sent.some((s) => s.includes('"ping"'))).toBe(true);
    ws.emit("message", Buffer.from("{}"));
    vi.advanceTimersByTime(2000);
    expect(ws.terminated).toBe(false);
    vi.advanceTimersByTime(2000);
    expect(ws.terminated).toBe(true);
  });

  it("drops sends on a closed socket", () => {
    const ws = new FakeWs();
    ws.readyState = WebSocket.CLOSED;
    new SocketLink(ws as unknown as WebSocket, "test").send({ type: "ping" });
    expect(ws.sent).toEqual([]);
  });
});
