import { randomUUID } from "node:crypto";
import { type CallFrame, type CancelFrame, HelmError, type PrimaryToPeer, type ProgressFrame, type ResultFrame } from "@helm/shared";

/** Anything frames can be sent on (a ws.WebSocket in production). */
export interface FrameSink {
  send(frame: PrimaryToPeer | CallFrame | CancelFrame): void;
}

interface Route {
  peer: FrameSink;
  peerId: string;
}

/**
 * Primary-side relay for peer bridges. Each relayed call gets a fresh id on the extension link
 * (peers choose their own ids, which may collide); results are routed back under the peer's id.
 * A per-peer index makes peer disconnects and cancels O(calls of that peer).
 */
export class PeerRelay {
  private readonly routes = new Map<string, Route>();
  private readonly byPeer = new Map<FrameSink, Map<string, string>>();

  get size(): number {
    return this.routes.size;
  }

  /** Forward a peer's call to the extension, or answer NOT_CONNECTED when there is none. */
  forward(peer: FrameSink, call: CallFrame, ext: FrameSink | null): void {
    if (!ext) {
      peer.send(notConnected(call.id, "The Helm extension is not connected."));
      return;
    }
    const id = randomUUID();
    this.routes.set(id, { peer, peerId: call.id });
    let ids = this.byPeer.get(peer);
    if (!ids) this.byPeer.set(peer, (ids = new Map()));
    ids.set(call.id, id);
    ext.send({ ...call, id });
  }

  /** Route an extension result back to its peer. Returns false when the result is not a relayed call. */
  settle(frame: ResultFrame): boolean {
    const r = this.routes.get(frame.id);
    if (!r) return false;
    this.drop(frame.id, r);
    r.peer.send({ ...frame, id: r.peerId });
    return true;
  }

  /** Pass on what a relayed call is doing now. Returns false when it is not a relayed call. */
  progress(frame: ProgressFrame): boolean {
    const r = this.routes.get(frame.id);
    r?.peer.send({ ...frame, id: r.peerId });
    return r !== undefined;
  }

  cancel(peer: FrameSink, peerId: string, ext: FrameSink | null): void {
    const id = this.byPeer.get(peer)?.get(peerId);
    if (id && ext) ext.send({ type: "cancel", id });
  }

  /** A peer went away: forget its calls and tell the extension to stop working on them. */
  peerClosed(peer: FrameSink, ext: FrameSink | null): void {
    const ids = this.byPeer.get(peer);
    if (!ids) return;
    for (const id of ids.values()) {
      this.routes.delete(id);
      ext?.send({ type: "cancel", id });
    }
    this.byPeer.delete(peer);
  }

  /** The extension link went away: answer every relayed call so peers do not wait for their timeout. */
  extensionLost(message: string): void {
    for (const [id, r] of [...this.routes]) {
      this.drop(id, r);
      r.peer.send(notConnected(r.peerId, message));
    }
  }

  private drop(id: string, r: Route): void {
    this.routes.delete(id);
    const ids = this.byPeer.get(r.peer);
    ids?.delete(r.peerId);
    if (ids && !ids.size) this.byPeer.delete(r.peer);
  }
}

function notConnected(id: string, message: string): ResultFrame {
  return { type: "result", id, ok: false, error: new HelmError("NOT_CONNECTED", message).toJSON() };
}
