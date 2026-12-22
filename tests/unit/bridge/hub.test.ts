import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROTOCOL_VERSION } from "@helm/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { Hub } from "../../../packages/bridge/src/hub/hub.ts";
import { newNonce, peerProof, writeToken } from "../../../packages/bridge/src/hub/token.ts";
import { Pairing, pairProof } from "../../../packages/bridge/src/pair.ts";
import { userToken } from "../../../scripts/pair.mjs";

const ID = "nflnhgbiiphleccimmfgdfkdmbpkneae";
const ORIGIN = `chrome-extension://${ID}`;
const hubs: Hub[] = [];
const sockets: WebSocket[] = [];
const runtimeDir = mkdtempSync(join(tmpdir(), "helm-hub-"));

/** A port nobody uses, below the range the system gives to outgoing connections. */
async function freePort(): Promise<number> {
  for (;;) {
    const port = 20000 + Math.floor(Math.random() * 12000);
    const s = createServer();
    const free = await new Promise<boolean>((r) => s.once("error", () => r(false)).listen(port, "127.0.0.1", () => r(true)));
    if (free) await new Promise((r) => s.close(r));
    if (free) return port;
  }
}
async function makeHub(port?: number, extra: Partial<ConstructorParameters<typeof Hub>[0]> = {}): Promise<Hub> {
  const h = new Hub({ port: port ?? (await freePort()), allowedIds: [ID], connectGraceMs: 200, runtimeDir, ...extra });
  hubs.push(h);
  await h.start();
  return h;
}

/** A fake extension: answers every call with a canned result. */
function fakeExtension(
  port: number,
  opts: {
    origin?: string;
    token?: string;
    pair?: string;
    auth?: string;
    reply?: (f: { id: string; tool: string; args: unknown }) => unknown;
  } = {},
): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(
      `ws://127.0.0.1:${port}/ext?${new URLSearchParams({ ...(opts.token ? { token: opts.token } : {}), ...(opts.pair ? { pair: opts.pair } : {}), ...(opts.auth ? { auth: opts.auth } : {}) })}`,
      { origin: opts.origin ?? ORIGIN },
    );
    sockets.push(ws);
    ws.on("unexpected-response", (_q, res) => reject(new Error(`HTTP ${res.statusCode}`)));
    ws.on("error", reject);
    ws.on("open", () =>
      ws.send(JSON.stringify({ type: "hello", protocol: PROTOCOL_VERSION, extensionId: ID, browser: { name: "Test", version: "1" } })),
    );
    ws.on("message", (raw) => {
      const f = JSON.parse(raw.toString());
      if (f.type === "welcome") resolve(ws);
      if (f.type === "call") {
        const r = opts.reply ? opts.reply(f) : { type: "result", id: f.id, ok: true, data: { text: `ran ${f.tool}` } };
        if (r) ws.send(JSON.stringify(r));
      }
    });
  });
}

/** Open a peer connection to a primary, as another bridge process would: both sides prove they hold the token. */
function rawPeer(hub: Hub): Promise<WebSocket> {
  const secret = readFileSync(hub.tokenFile, "utf8");
  const mine = newNonce();
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${hub.opts.port}/peer`, { headers: { "x-helm-peer-nonce": mine } });
    sockets.push(ws);
    ws.once("message", (raw) => {
      const f = JSON.parse(raw.toString());
      if (f.type !== "auth" || f.proof !== peerProof(secret, "primary", mine)) return reject(new Error("primary gave no proof"));
      ws.send(JSON.stringify({ type: "auth", proof: peerProof(secret, "peer", f.nonce) }));
      // let the primary register the peer before the test sends calls
      setTimeout(() => resolve(ws), 20);
    });
    ws.on("error", reject);
  });
}

const frames = (ws: WebSocket) => {
  const got: Record<string, unknown>[] = [];
  ws.on("message", (raw) => got.push(JSON.parse(raw.toString())));
  return got;
};
const until = async (cond: () => boolean, ms = 2000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 10));
  }
};

afterEach(async () => {
  for (const s of sockets.splice(0)) s.terminate();
  for (const h of hubs.splice(0).reverse()) await h.stop();
});

describe("hub", () => {
  it("accepts the pinned extension and routes calls", async () => {
    const hub = await makeHub();
    await fakeExtension(hub.opts.port);
    expect(hub.connected).toBe(true);
    const r = await hub.call("browser_tabs", {}, 1000);
    expect(r.text).toBe("ran browser_tabs");
  });

  it("tells the extension which sessions are there, and when it cannot be sure", async () => {
    const hub = await makeHub();
    const ext = await fakeExtension(hub.opts.port);
    const got = frames(ext);
    const last = () => got.filter((f) => f.type === "sessions").at(-1);
    const is = (ids: string[], sure: boolean) => until(() => JSON.stringify([last()?.ids, last()?.sure]) === JSON.stringify([ids, sure]));
    await hub.call("browser_tabs", {}, 1000, { id: "a", label: "Agent" });
    await is(["a"], true);
    const peer = await makeHub(hub.opts.port);
    expect(peer.mode).toBe("peer");
    await peer.call("browser_tabs", {}, 1000, { id: "b", label: "Agent" });
    await is(["a", "b"], true);
    // a bridge from before this list says nothing: nobody may be taken for gone
    const old = await rawPeer(hub);
    await is(["a", "b"], false);
    old.close();
    await is(["a", "b"], true);
    // the first agent ends: the other bridge takes over and says who is left
    await hub.stop();
    await until(() => peer.mode === "primary", 5000);
    const again = frames(await fakeExtension(peer.opts.port));
    await peer.call("browser_tabs", {}, 1000, { id: "b", label: "Agent" });
    const third = await makeHub(hub.opts.port);
    await third.call("browser_tabs", {}, 1000, { id: "c", label: "Agent" });
    await until(() => JSON.stringify(again.filter((f) => f.type === "sessions").at(-1)?.ids) === '["b","c"]');
    await third.stop();
    await until(() => JSON.stringify(again.filter((f) => f.type === "sessions").at(-1)?.ids) === '["b"]');
  });

  it("rejects other origins and missing origins on /ext", async () => {
    const hub = await makeHub();
    await expect(fakeExtension(hub.opts.port, { origin: "https://evil.example" })).rejects.toThrow(/403/);
    await expect(fakeExtension(hub.opts.port, { origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop" })).rejects.toThrow(/403/);
    expect(hub.connected).toBe(false);
  });

  it("refuses an address that cannot be parsed instead of going down with it", async () => {
    const hub = await makeHub();
    // any web page can ask for this one: new WebSocket("ws://127.0.0.1:8777//")
    const answer = await new Promise<string>((done) => {
      const s = connect(hub.opts.port, "127.0.0.1", () =>
        s.write(
          "GET // HTTP/1.1\r\nHost: x\r\nOrigin: https://evil.example\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n",
        ),
      );
      s.once("data", (b) => done(String(b)));
      s.once("error", (e) => done(String(e)));
      s.once("close", () => done("closed"));
    });
    expect(answer).toMatch(/^HTTP\/1\.1 400/);
    await fakeExtension(hub.opts.port);
    expect(hub.connected).toBe(true);
  });

  it("lets Firefox in only when told to, and says so on /health", async () => {
    const origin = "moz-extension://3f2b8c1e-0a4d-4c7e-9b6f-5d1e2a3b4c5d";
    const health = async (h: Hub) =>
      ((await (await fetch(`http://127.0.0.1:${h.opts.port}/health`)).json()) as { firefox: boolean }).firefox;
    const strict = await makeHub();
    await expect(fakeExtension(strict.opts.port, { origin })).rejects.toThrow(/403/);
    expect(await health(strict)).toBe(false);
    const open = await makeHub(undefined, { firefox: true });
    await expect(fakeExtension(open.opts.port, { origin: "https://evil.example" })).rejects.toThrow(/403/);
    await fakeExtension(open.opts.port, { origin });
    expect(open.connected).toBe(true);
    expect(await health(open)).toBe(true);
    const both = await makeHub(undefined, { firefox: true, token: "s3cret" });
    await expect(fakeExtension(both.opts.port, { origin })).rejects.toThrow(/403/);
  });

  it("enforces HELM_TOKEN when configured", async () => {
    const hub = await makeHub(undefined, { token: "s3cret" });
    await expect(fakeExtension(hub.opts.port)).rejects.toThrow(/403/);
    await expect(fakeExtension(hub.opts.port, { token: "wrong" })).rejects.toThrow(/403/);
    await fakeExtension(hub.opts.port, { token: "s3cret" });
    expect(hub.connected).toBe(true);
  });

  it("refuses /health for web origins", async () => {
    const hub = await makeHub();
    const bad = await fetch(`http://127.0.0.1:${hub.opts.port}/health`, { headers: { origin: "https://evil.example" } });
    expect(bad.status).toBe(403);
    const good = await fetch(`http://127.0.0.1:${hub.opts.port}/health`);
    expect((await good.json()).name).toBe("helm-bridge");
  });

  it("names the connected browser on /health", async () => {
    const hub = await makeHub();
    const health = async () => (await fetch(`http://127.0.0.1:${hub.opts.port}/health`)).json();
    expect(await health()).not.toHaveProperty("browser");
    await fakeExtension(hub.opts.port);
    expect(await health()).toMatchObject({ extension: true, browser: "Test" });
  });

  it("returns NOT_CONNECTED after the grace period", async () => {
    const hub = await makeHub();
    const t0 = Date.now();
    await expect(hub.call("browser_tabs", {}, 1000)).rejects.toMatchObject({ code: "NOT_CONNECTED" });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(180);
  });

  it("times out a call and tells the extension to cancel", async () => {
    const hub = await makeHub();
    const cancels: string[] = [];
    const ws = await fakeExtension(hub.opts.port, { reply: () => null });
    ws.on("message", (raw) => {
      const f = JSON.parse(raw.toString());
      if (f.type === "cancel") cancels.push(f.id);
    });
    await expect(hub.call("browser_wait_for", {}, 150)).rejects.toMatchObject({ code: "TIMEOUT" });
    await new Promise((r) => setTimeout(r, 50));
    expect(cancels).toHaveLength(1);
  });

  it("ends a call in the browser when the agent cancels it", async () => {
    const hub = await makeHub();
    const seen: { type: string; id?: string }[] = [];
    const ws = await fakeExtension(hub.opts.port, { reply: () => null });
    ws.on("message", (raw) => seen.push(JSON.parse(raw.toString())));
    const agent = new AbortController();
    const call = hub.call("browser_wait_for", {}, 5000, undefined, agent.signal);
    const ended = expect(call).rejects.toThrow(/cancelled/);
    await vi.waitFor(() => expect(seen.some((f) => f.type === "call")).toBe(true));
    agent.abort();
    await ended;
    await vi.waitFor(() => expect(seen.find((f) => f.type === "cancel")?.id).toBe(seen.find((f) => f.type === "call")?.id));
    // one that was cancelled before it could be sent never starts
    const calls = () => seen.filter((f) => f.type === "call").length;
    await expect(hub.call("browser_click", {}, 5000, undefined, agent.signal)).rejects.toThrow(/cancelled/);
    expect(calls()).toBe(1);
  });

  it("propagates extension errors", async () => {
    const hub = await makeHub();
    await fakeExtension(hub.opts.port, {
      reply: (f) => ({ type: "result", id: f.id, ok: false, error: { code: "PAUSED", message: "stopped" } }),
    });
    await expect(hub.call("browser_click", {}, 1000)).rejects.toMatchObject({ code: "PAUSED", message: "stopped" });
  });

  it("fails in-flight calls when the extension disconnects", async () => {
    const hub = await makeHub();
    const ws = await fakeExtension(hub.opts.port, { reply: () => null });
    const p = hub.call("browser_snapshot", {}, 5000);
    setTimeout(() => ws.close(), 50);
    await expect(p).rejects.toMatchObject({ code: "NOT_CONNECTED" });
  });

  it("a second bridge on the same port becomes a peer and relays calls", async () => {
    const primary = await makeHub();
    await fakeExtension(primary.opts.port);
    const peer = await makeHub(primary.opts.port);
    expect(peer.mode).toBe("peer");
    const r = await peer.call("browser_snapshot", { x: 1 }, 1000, { id: "s2", label: "Peer" });
    expect(r.text).toBe("ran browser_snapshot");
    expect(statSync(primary.tokenFile).mode & 0o777).toBe(0o600);
  });

  it("rejects /peer without a nonce, with an Origin, or with a wrong proof", async () => {
    const hub = await makeHub();
    const attempt = (headers: Record<string, string>) =>
      new Promise((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${hub.opts.port}/peer`, { headers });
        sockets.push(ws);
        ws.on("unexpected-response", (_q, res) => resolve(res.statusCode));
        ws.on("open", () => resolve(101));
        ws.on("error", () => resolve(-1));
      });
    expect(await attempt({})).toBe(403);
    expect(await attempt({ "x-helm-peer-nonce": "guess" })).toBe(403);
    expect(await attempt({ "x-helm-peer-nonce": newNonce(), origin: "https://evil.example" })).toBe(403);
    // a peer that answers the challenge with a guess is dropped before any call is taken
    const ws = new WebSocket(`ws://127.0.0.1:${hub.opts.port}/peer`, { headers: { "x-helm-peer-nonce": newNonce() } });
    sockets.push(ws);
    const closed = new Promise<number>((r) => ws.on("close", (code) => r(code)));
    ws.once("message", () => ws.send(JSON.stringify({ type: "auth", proof: "0".repeat(64) })));
    expect(await closed).toBe(4003);
  });

  it("a peer never sends the token to whatever holds the port, and refuses one that cannot prove it is ours", async () => {
    const port = await freePort();
    const { WebSocketServer } = await import("ws");
    const seen: string[] = [];
    const squatter = new WebSocketServer({ port, host: "127.0.0.1" });
    squatter.on("connection", (ws, req) => {
      seen.push(JSON.stringify(req.headers));
      ws.send(JSON.stringify({ type: "auth", nonce: newNonce(), proof: "f".repeat(64) }));
      ws.on("message", (raw) => seen.push(raw.toString()));
    });
    await new Promise((r) => squatter.once("listening", r));
    // a stale token file of ours, as a crashed primary would leave
    writeToken(join(runtimeDir, `helm-bridge-${port}.token`), "stale-secret-of-ours");
    try {
      const hub = new Hub({ port, allowedIds: [ID], connectGraceMs: 200, runtimeDir });
      await expect(hub.start()).rejects.toThrow(/could not prove/);
      expect(seen.join("\n")).not.toContain("stale-secret-of-ours");
      expect(seen.some((s) => s.includes('"type":"call"'))).toBe(false);
    } finally {
      squatter.close();
    }
  });

  it("a peer promotes itself when the primary exits", async () => {
    const primary = await makeHub();
    const peer = await makeHub(primary.opts.port);
    expect(peer.mode).toBe("peer");
    await primary.stop();
    hubs.splice(hubs.indexOf(primary), 1);
    for (let i = 0; i < 50 && peer.mode !== "primary"; i++) await new Promise((r) => setTimeout(r, 50));
    expect(peer.mode).toBe("primary");
    await fakeExtension(peer.opts.port);
    expect((await peer.call("browser_tabs", {}, 1000)).text).toBe("ran browser_tabs");
  });

  it("fails calls stranded on a replaced extension link", async () => {
    const hub = await makeHub();
    await fakeExtension(hub.opts.port, { reply: () => null });
    const failed = expect(hub.call("browser_snapshot", {}, 5000)).rejects.toMatchObject({
      code: "NOT_CONNECTED",
      message: expect.stringContaining("reconnected"),
    });
    await new Promise((r) => setTimeout(r, 20));
    await fakeExtension(hub.opts.port);
    await failed;
    expect((await hub.call("browser_tabs", {}, 1000)).text).toBe("ran browser_tabs");
  });

  it("answers relayed calls when the extension drops, so peers do not wait for a timeout", async () => {
    const primary = await makeHub();
    const ext = await fakeExtension(primary.opts.port, { reply: () => null });
    const peer = await rawPeer(primary);
    const got = frames(peer);
    peer.send(JSON.stringify({ type: "call", id: "p1", tool: "browser_snapshot", args: {}, timeoutMs: 5000 }));
    await new Promise((r) => setTimeout(r, 50));
    ext.close();
    await until(() => got.length > 0);
    expect(got[0]).toMatchObject({ type: "result", id: "p1", ok: false, error: { code: "NOT_CONNECTED" } });
  });

  it("cancels a departed peer's calls in the browser", async () => {
    const primary = await makeHub();
    const ext = await fakeExtension(primary.opts.port, { reply: () => null });
    const seen = frames(ext);
    const peer = await rawPeer(primary);
    peer.send(JSON.stringify({ type: "call", id: "p1", tool: "browser_wait_for", args: {}, timeoutMs: 5000 }));
    await until(() => seen.some((f) => f.type === "call"));
    const relayedId = seen.find((f) => f.type === "call")?.id;
    peer.close();
    await until(() => seen.some((f) => f.type === "cancel"));
    expect(seen.find((f) => f.type === "cancel")?.id).toBe(relayedId);
  });

  it("relays a peer's explicit cancel under the relayed id", async () => {
    const primary = await makeHub();
    const ext = await fakeExtension(primary.opts.port, { reply: () => null });
    const seen = frames(ext);
    const peer = await rawPeer(primary);
    peer.send(JSON.stringify({ type: "call", id: "p1", tool: "browser_wait_for", args: {}, timeoutMs: 5000 }));
    await until(() => seen.some((f) => f.type === "call"));
    peer.send(JSON.stringify({ type: "cancel", id: "p1" }));
    await until(() => seen.some((f) => f.type === "cancel"));
    expect(seen.find((f) => f.type === "cancel")?.id).toBe(seen.find((f) => f.type === "call")?.id);
  });

  it("gives a peer NOT_CONNECTED when no extension ever connects", async () => {
    const primary = await makeHub();
    const peer = await makeHub(primary.opts.port);
    await expect(peer.call("browser_tabs", {}, 2000)).rejects.toMatchObject({ code: "NOT_CONNECTED" });
  });

  it("closes an extension that never says hello", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const hub = await makeHub();
      const ws = new WebSocket(`ws://127.0.0.1:${hub.opts.port}/ext`, { origin: ORIGIN });
      sockets.push(ws);
      const closed = new Promise<number>((r) => ws.on("close", (code) => r(code)));
      await new Promise((r) => ws.on("open", r));
      vi.advanceTimersByTime(5_001);
      expect(await closed).toBe(4001);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses an extension speaking another protocol version", async () => {
    const hub = await makeHub();
    const ws = new WebSocket(`ws://127.0.0.1:${hub.opts.port}/ext`, { origin: ORIGIN });
    sockets.push(ws);
    const closed = new Promise<number>((r) => ws.on("close", (code) => r(code)));
    ws.on("open", () => ws.send(JSON.stringify({ type: "hello", protocol: 999, extensionId: ID, browser: { name: "T", version: "1" } })));
    expect(await closed).toBe(4002);
    expect(hub.connected).toBe(false);
  });

  it("ignores a hello without browser info instead of crashing", async () => {
    const hub = await makeHub();
    const ws = new WebSocket(`ws://127.0.0.1:${hub.opts.port}/ext`, { origin: ORIGIN });
    sockets.push(ws);
    await new Promise((r) => ws.on("open", r));
    ws.send(JSON.stringify({ type: "hello", protocol: PROTOCOL_VERSION, extensionId: ID }));
    await new Promise((r) => setTimeout(r, 50));
    expect(hub.connected).toBe(false);
    await fakeExtension(hub.opts.port);
    expect(hub.connected).toBe(true);
  });

  it("waits for an extension that connects within the grace period", async () => {
    const hub = await makeHub(undefined, { connectGraceMs: 2000 });
    const p = hub.call("browser_tabs", {}, 1000);
    setTimeout(() => void fakeExtension(hub.opts.port), 100);
    expect((await p).text).toBe("ran browser_tabs");
  });

  it("a promoting peer's calls wait for the new link instead of failing at once", async () => {
    const primary = await makeHub();
    const peer = await makeHub(primary.opts.port, { connectGraceMs: 3000 });
    await primary.stop();
    hubs.splice(hubs.indexOf(primary), 1);
    await until(() => peer.mode !== "peer");
    const p = peer.call("browser_tabs", {}, 2000);
    await until(() => peer.mode === "primary");
    await fakeExtension(peer.opts.port);
    expect((await p).text).toBe("ran browser_tabs");
  });

  it("stop() is complete and idempotent, and start() works again afterwards", async () => {
    const hub = await makeHub();
    await fakeExtension(hub.opts.port, { reply: () => null });
    const failed = expect(hub.call("browser_snapshot", {}, 5000)).rejects.toMatchObject({ code: "NOT_CONNECTED" });
    await new Promise((r) => setTimeout(r, 20));
    await hub.stop();
    await failed;
    expect(hub.mode).toBe("stopped");
    expect(hub.extension).toBeNull();
    expect(() => statSync(hub.tokenFile)).toThrow();
    await hub.stop();
    expect(await hub.start()).toBe("primary");
  });

  it("reports mode changes", async () => {
    const modes: string[] = [];
    const hub = new Hub({ port: await freePort(), allowedIds: [ID], connectGraceMs: 200, runtimeDir });
    hubs.push(hub);
    hub.on("mode", (m) => modes.push(m));
    await hub.start();
    await hub.stop();
    expect(modes).toEqual(["primary", "stopped"]);
  });
});

describe("peer token trust", () => {
  it("refuses a token file that other users can read or write", async () => {
    const { chmodSync } = await import("node:fs");
    const primary = await makeHub();
    chmodSync(primary.tokenFile, 0o644);
    await expect(makeHub(primary.opts.port)).rejects.toThrow(/accessible to other users/);
    hubs.pop();
  });

  it("refuses a symlinked token file", async () => {
    const { renameSync, symlinkSync } = await import("node:fs");
    const primary = await makeHub();
    const real = `${primary.tokenFile}.real`;
    renameSync(primary.tokenFile, real);
    symlinkSync(real, primary.tokenFile);
    await expect(makeHub(primary.opts.port)).rejects.toThrow(/symlink/);
    hubs.pop();
  });
});

describe("an extension that is paired", () => {
  const FIREFOX = "moz-extension://1b4e28ba-2fa1-41d2-883f-0016d3cca427";
  async function pairedHub(extra: Partial<ConstructorParameters<typeof Hub>[0]> = {}) {
    const dir = mkdtempSync(join(tmpdir(), "helm-paired-"));
    const token = userToken(dir) as string;
    const hub = await makeHub(undefined, { pairing: new Pairing(dir), ...extra });
    const health = async (origin = ORIGIN) =>
      (await (await fetch(`http://127.0.0.1:${hub.opts.port}/health`, { headers: { origin } })).json()) as {
        pair: { nonce: string; needed: boolean };
      };
    return { hub, token, health, port: hub.opts.port };
  }

  it("is let in as before until one proved itself, and from then on every one has to", async () => {
    const { port, token, health } = await pairedHub();
    // the extension that was there before the update
    await fakeExtension(port);
    const { pair } = await health();
    expect(pair.needed).toBe(false);
    await expect(fakeExtension(port, { pair: pairProof("wrong", pair.nonce) })).resolves.toBeTruthy();
    await fakeExtension(port, { pair: pairProof(token, pair.nonce) });
    expect((await health()).pair.needed).toBe(true);
    // a program of another account can claim the origin, and that is all it can do
    await expect(fakeExtension(port)).rejects.toThrow("403");
    await expect(fakeExtension(port, { pair: pairProof("wrong", pair.nonce) })).rejects.toThrow("403");
    // a downloaded copy, with the secret in its settings
    await fakeExtension(port, { auth: pairProof(token, pair.nonce) });
    await expect(fakeExtension(port, { token })).rejects.toThrow("403");
  });

  it("in Firefox needs no HELM_FIREFOX", async () => {
    const { port, token, health } = await pairedHub();
    await expect(fakeExtension(port, { origin: FIREFOX })).rejects.toThrow("403");
    const { pair } = await health(FIREFOX);
    await fakeExtension(port, { origin: FIREFOX, pair: pairProof(token, pair.nonce) });
    await expect(fakeExtension(port, { origin: "https://evil.test", pair: pairProof(token, pair.nonce) })).rejects.toThrow("403");
  });

  it("still has to give HELM_TOKEN when the user set one", async () => {
    const { port, token, health } = await pairedHub({ token: "mine" });
    const { nonce } = (await health()).pair;
    const proof = pairProof(token, nonce);
    await expect(fakeExtension(port, { pair: proof })).rejects.toThrow("403");
    await fakeExtension(port, { pair: proof, auth: pairProof("mine", nonce) });
    // as extensions before 0.2.1 give it
    await fakeExtension(port, { token: "mine" });
  });
});

describe("progress and renewal", () => {
  it("passes on what a call is doing, to this session or the peer that asked", async () => {
    const primary = await makeHub();
    const peer = await makeHub(primary.opts.port);
    const calls: string[] = [];
    const ext = await fakeExtension(primary.opts.port, {
      reply: (f) => {
        calls.push(f.id);
        return { type: "progress", id: f.id, text: `on ${f.tool}` };
      },
    });
    const [mine, theirs]: string[][] = [[], []];
    const a = primary.call("browser_tabs", {}, 2000, undefined, undefined, (t) => mine?.push(t));
    const b = peer.call("browser_read", {}, 2000, undefined, undefined, (t) => theirs?.push(t));
    await until(() => Boolean(mine?.length && theirs?.length));
    expect([mine, theirs]).toEqual([["on browser_tabs"], ["on browser_read"]]);
    expect(primary.busy && peer.busy).toBe(true);
    for (const id of calls) ext.send(JSON.stringify({ type: "result", id, ok: true, data: { text: "ok" } }));
    await Promise.all([a, b]);
    expect(primary.busy || peer.busy).toBe(false);
  });

  it("goes on speaking for the sessions of the bridge before it", async () => {
    const hub = await makeHub(undefined, { sessions: ["a"] });
    expect(hub.sessions).toEqual(["a"]);
    const got: Record<string, unknown>[] = [];
    const ext = new WebSocket(`ws://127.0.0.1:${hub.opts.port}/ext`, { origin: ORIGIN });
    sockets.push(ext);
    ext.on("message", (raw) => got.push(JSON.parse(raw.toString())));
    ext.on("open", () =>
      ext.send(JSON.stringify({ type: "hello", protocol: PROTOCOL_VERSION, extensionId: ID, browser: { name: "T", version: "1" } })),
    );
    await until(() => got.some((f) => f.type === "sessions"));
    expect(got.find((f) => f.type === "sessions")).toMatchObject({ ids: ["a"], sure: true });
  });
});
