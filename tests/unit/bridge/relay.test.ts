import type { Frame } from "@helm/shared";
import { describe, expect, it } from "vitest";
import { PeerRelay } from "../../../packages/bridge/src/hub/relay.ts";

const sink = () => {
  const sent: Frame[] = [];
  return { sent, send: (f: Frame) => void sent.push(f) };
};
const call = (id: string) => ({ type: "call" as const, id, tool: "browser_tabs", args: {}, timeoutMs: 1000 });

describe("PeerRelay", () => {
  it("renames calls on the way in and restores ids on the way out", () => {
    const relay = new PeerRelay();
    const peer = sink();
    const ext = sink();
    relay.forward(peer, call("1"), ext);
    const relayed = ext.sent[0] as { id: string };
    expect(relayed.id).not.toBe("1");
    expect(relay.settle({ type: "result", id: relayed.id, ok: true, data: { text: "x" } })).toBe(true);
    expect(peer.sent[0]).toMatchObject({ type: "result", id: "1", ok: true });
    expect(relay.size).toBe(0);
    expect(relay.settle({ type: "result", id: relayed.id, ok: true, data: { text: "x" } })).toBe(false);
  });

  it("keeps two peers that reuse the same call id apart", () => {
    const relay = new PeerRelay();
    const a = sink();
    const b = sink();
    const ext = sink();
    relay.forward(a, call("1"), ext);
    relay.forward(b, call("1"), ext);
    const [ra, rb] = ext.sent as { id: string }[];
    relay.settle({ type: "result", id: rb?.id ?? "", ok: true, data: { text: "b" } });
    relay.settle({ type: "result", id: ra?.id ?? "", ok: true, data: { text: "a" } });
    expect(a.sent[0]).toMatchObject({ id: "1", data: { text: "a" } });
    expect(b.sent[0]).toMatchObject({ id: "1", data: { text: "b" } });
  });

  it("answers NOT_CONNECTED when there is no extension", () => {
    const relay = new PeerRelay();
    const peer = sink();
    relay.forward(peer, call("1"), null);
    expect(peer.sent[0]).toMatchObject({ id: "1", ok: false, error: { code: "NOT_CONNECTED" } });
    expect(relay.size).toBe(0);
  });

  it("cancels only the departed peer's calls", () => {
    const relay = new PeerRelay();
    const a = sink();
    const b = sink();
    const ext = sink();
    relay.forward(a, call("1"), ext);
    relay.forward(b, call("2"), ext);
    relay.peerClosed(a, ext);
    const cancels = ext.sent.filter((f) => f.type === "cancel");
    expect(cancels).toEqual([{ type: "cancel", id: (ext.sent[0] as { id: string }).id }]);
    expect(relay.size).toBe(1);
  });

  it("answers every relayed call when the extension is lost", () => {
    const relay = new PeerRelay();
    const a = sink();
    const ext = sink();
    relay.forward(a, call("1"), ext);
    relay.forward(a, call("2"), ext);
    relay.extensionLost("gone");
    expect(a.sent.map((f) => (f as { id: string }).id)).toEqual(["1", "2"]);
    expect(relay.size).toBe(0);
  });
});
