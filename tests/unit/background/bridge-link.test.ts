import { afterEach, describe, expect, it, vi } from "vitest";
import { loadBackground } from "../../support/background.ts";

/** A socket that opens, and says what a bridge says, when the test wants it to. */
class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: { type: string; id?: string }[] = [];
  onopen?: () => void;
  onmessage?: (e: { data: string }) => void;
  onclose?: (e: { code: number }) => void;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  close() {
    this.readyState = 3;
  }
  welcome() {
    this.readyState = 1;
    this.onopen?.();
    this.onmessage?.({ data: JSON.stringify({ type: "welcome", protocol: 1, serverVersion: "1" }) });
  }
}
vi.stubGlobal("WebSocket", FakeSocket);
const probes: { url: string; up(): void }[] = [];
/** what /health says besides the name, and the secret in the extension's folder */
let says: Record<string, unknown> = {};
let secret: string | null = null;
vi.stubGlobal("fetch", (url: string) => {
  if (url.endsWith("pair.json"))
    return secret ? Promise.resolve({ json: async () => ({ token: secret }) }) : Promise.reject(new TypeError("no such file"));
  const body = { ok: true, json: async () => ({ name: "helm-bridge", firefox: true, ...says }) };
  return new Promise((r) => probes.push({ url, up: () => r(body) }));
});

const { store } = await loadBackground();
const link = await import("../../../packages/extension/src/background/core/bridge-link.ts");
afterEach(() => vi.useRealTimers());

describe("the link to the bridge", () => {
  it("goes to the new port when it is changed while the old one is being looked at", async () => {
    store.settings.port = 9001;
    void link.connect();
    await vi.waitFor(() => expect(probes).toHaveLength(1));
    store.settings.port = 9002;
    link.reconnect();
    probes[0]?.up();
    await vi.waitFor(() => expect(probes).toHaveLength(2));
    probes[1]?.up();
    await vi.waitFor(() => expect(FakeSocket.all).toHaveLength(1));
    expect(FakeSocket.all[0]?.url).toBe("ws://127.0.0.1:9002/ext");
  });

  it("does not leave an update waiting for a link the user replaced", async () => {
    FakeSocket.all.at(-1)?.welcome();
    expect(link.isConnected()).toBe(true);
    const update = link.askBridge({ answerMs: 60_000, totalMs: 60_000 }).then(
      () => "done",
      (e: Error) => e.message,
    );
    link.reconnect();
    expect(await Promise.race([update, new Promise((r) => setTimeout(() => r("still waiting"), 200))])).toMatch(/went away/);
  });

  /** Connect to a bridge that says `health`, and return the socket it opened, if any. */
  async function connectTo(health: Record<string, unknown>): Promise<FakeSocket | undefined> {
    // let go of what the last test left under way
    for (const p of probes) p.up();
    await new Promise((r) => setTimeout(r, 40));
    says = health;
    const [seen, socks] = [probes.length, FakeSocket.all.length];
    link.reconnect();
    await vi.waitFor(() => expect(probes.length).toBeGreaterThan(seen));
    probes.at(-1)?.up();
    await new Promise((r) => setTimeout(r, 40));
    return FakeSocket.all[socks];
  }
  const nonce = "c".repeat(64);

  it("proves to the bridge that it was built by the same user, without sending the secret", async () => {
    secret = "the-shared-secret";
    const { pairProof } = await import("../../../packages/bridge/src/pair.ts");
    const url = new URL((await connectTo({ pair: { nonce, needed: true } }))?.url ?? "");
    expect(url.searchParams.get("pair")).toBe(pairProof(secret, nonce));
    expect(url.href).not.toContain(secret);
    // what the user typed is proved in the same way, also to a program that says it wants the token
    store.settings.token = "typed by hand";
    const typed = new URL((await connectTo({ token: true, pair: { nonce, needed: false } }))?.url ?? "");
    expect(typed.searchParams.get("auth")).toBe(pairProof("typed by hand", nonce));
    expect((await connectTo({ token: true }))?.url).toMatch(/\/ext$/);
    expect(typed.href).not.toContain("typed");
    store.settings.token = "";
    // a bridge from before pairing is asked for nothing
    expect((await connectTo({}))?.url).not.toContain("pair");
  });

  it("says what is missing instead of trying over and over", async () => {
    secret = null;
    expect(await connectTo({ pair: { nonce, needed: true } })).toBeUndefined();
    expect(store.conn).toMatchObject({ refused: true, lastError: expect.stringContaining("not paired") });
    // not insisting yet: this user's extension was never seen with one
    expect(await connectTo({ pair: { nonce, needed: false } })).toBeDefined();
    const sock = await connectTo({ token: true });
    sock?.onclose?.({ code: 1006 });
    expect(store.conn).toMatchObject({ refused: true, lastError: expect.stringContaining("HELM_TOKEN") });
  });
});
