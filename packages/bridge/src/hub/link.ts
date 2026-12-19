import { encodeFrame, type Frame, PING_INTERVAL_MS } from "@helm/shared";
import { WebSocket } from "ws";
import type { FrameSink } from "./relay.ts";

/** A socket is declared dead after this many ping intervals without any frame from the other side. */
const SILENT_INTERVALS = 2.5;

/**
 * One WebSocket peer with a stable identity, safe sends and a liveness check.
 * Sends on a closed socket are dropped (the close handler fails the calls); a silent socket
 * (half-open TCP, suspended laptop) is terminated so its calls fail fast instead of timing out.
 */
export class SocketLink implements FrameSink {
  private lastSeen = Date.now();
  private heartbeat: NodeJS.Timeout | null = null;

  constructor(
    readonly ws: WebSocket,
    readonly label: string,
  ) {
    ws.on("message", () => {
      this.lastSeen = Date.now();
    });
    ws.on("close", () => this.stopHeartbeat());
  }

  get open(): boolean {
    return this.ws.readyState === WebSocket.OPEN;
  }

  send(frame: Frame): void {
    if (this.open) this.ws.send(encodeFrame(frame));
  }

  /** Ping every `intervalMs`; terminate when nothing arrived for SILENT_INTERVALS intervals. */
  startHeartbeat(intervalMs = PING_INTERVAL_MS): void {
    this.stopHeartbeat();
    this.lastSeen = Date.now();
    this.heartbeat = setInterval(() => {
      if (Date.now() - this.lastSeen > intervalMs * SILENT_INTERVALS) {
        this.ws.terminate();
        return;
      }
      this.send({ type: "ping", t: Date.now() });
    }, intervalMs);
    this.heartbeat.unref();
  }

  close(code: number, reason: string): void {
    this.stopHeartbeat();
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) this.ws.close(code, reason);
  }

  private stopHeartbeat(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
  }
}
