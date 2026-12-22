import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import {
  acceptsFirefox,
  type ExtToBridge,
  extensionOrigin,
  HelmError,
  HOST,
  isAllowedExtensionOrigin,
  PROTOCOL_VERSION,
  type ProgressFrame,
  parseExtFrame,
  parsePeerFrame,
  parsePrimaryFrame,
  type ResultFrame,
  type SessionInfo,
  type ToolResultData,
  toErrorShape,
  VERSION,
} from "@helm/shared";
import { WebSocket } from "ws";
import { log } from "../log.ts";
import { type Pairing, proves } from "../pair.ts";
import { runUpdate, updating } from "../update.ts";
import { SocketLink } from "./link.ts";
import { PendingCalls } from "./pending.ts";
import { PeerRelay } from "./relay.ts";
import { type Listening, listen, refuse } from "./server.ts";
import { newNonce, peerProof, privateRuntimeDir, proofMatches, readTrustedToken, writeToken } from "./token.ts";

/** The extension must say hello this soon after connecting. */
const HELLO_TIMEOUT_MS = 5_000;
/** Default wait for the extension to (re)connect before a call fails with NOT_CONNECTED. */
const CONNECT_GRACE_MS = 2_500;
/** A peer whose primary vanished tries this many times to take over the port or re-attach. */
const PROMOTE_ATTEMPTS = 20;
const PROMOTE_DELAY_MS = { min: 100, jitter: 300 };
/** After a failed start, calls retry starting at most this often. */
const RESTART_BACKOFF_MS = 5_000;

/** WebSocket close codes the extension understands (see the extension's ws.ts). */
export const CloseCode = { replaced: 4000, noHello: 4001, protocolMismatch: 4002, badPeer: 4003, stopping: 1001 } as const;

/** How long either side of the peer handshake waits for the other's proof. */
const PEER_AUTH_MS = 5000;

export interface HubOptions {
  port: number;
  host?: string;
  allowedIds: string[];
  /** optional shared secret the extension must present (?token=) */
  token?: string;
  /** the secret the build shared with the extension; a Firefox that has it needs no `firefox` */
  pairing?: Pairing;
  /** sessions the bridge before this one spoke for (renew.ts) */
  sessions?: string[];
  /** accept any Firefox extension origin: Firefox makes it up per install, so it cannot be pinned in advance */
  firefox?: boolean;
  /** how long a call waits for the extension to (re)connect before NOT_CONNECTED */
  connectGraceMs?: number;
  /** token file directory (tests) */
  runtimeDir?: string;
}

/**
 * - primary: this process listens on the port and owns the extension link
 * - peer: another Helm bridge owns the port; calls are relayed through it
 * - promoting: the primary went away and this peer is taking over (calls wait)
 * - stopped: not serving (start failed, recovery gave up, or stop() was called)
 */
export type HubMode = "primary" | "peer" | "promoting" | "stopped";

export interface ExtensionInfo {
  extensionId: string;
  browser: { name: string; version: string };
  connectedAt: number;
}

/** What the MCP layer needs from the hub. */
export interface ToolCaller {
  /** `signal`: the agent gave the call up, so it ends in the browser too. `onProgress`: what the call is doing, in words */
  call(
    tool: string,
    args: unknown,
    timeoutMs: number,
    session?: SessionInfo,
    signal?: AbortSignal,
    onProgress?: (text: string) => void,
  ): Promise<ToolResultData>;
}

/**
 * The hub owns the link to the browser extension.
 *
 * - As **primary** it listens on 127.0.0.1:<port>; the extension connects to /ext and other Helm
 *   bridges (more agent sessions) connect to /peer and are relayed.
 * - As **peer** it forwards calls to the primary. If the primary goes away, a peer promotes itself.
 *
 * Events: "mode" (HubMode) on every mode change, "extension" (boolean) when the extension link
 * comes or goes (primary only).
 */
export class Hub extends EventEmitter implements ToolCaller {
  readonly opts: Required<Omit<HubOptions, "token" | "pairing" | "sessions">> & Pick<HubOptions, "token" | "pairing">;
  mode: HubMode = "stopped";
  extension: ExtensionInfo | null = null;
  private listening: Listening | null = null;
  private ext: SocketLink | null = null;
  private upstream: SocketLink | null = null;
  /** the peer bridges, and the sessions each speaks for; null until it has said so */
  private readonly peers = new Map<SocketLink, Set<string> | null>();
  /** the sessions this process speaks for: one, unless somebody embeds the hub */
  private readonly own = new Set<string>();
  /** the last list the extension was sent */
  private told = "";
  private readonly pending = new PendingCalls();
  private readonly relay = new PeerRelay();
  private readonly secret = randomBytes(24).toString("hex");
  /** what the extension answers to prove it is paired */
  private readonly pairNonce = newNonce();
  private closing = false;
  private lastStart = 0;

  constructor(opts: HubOptions) {
    super();
    this.opts = {
      firefox: false,
      runtimeDir: opts.runtimeDir ?? privateRuntimeDir(),
      host: HOST,
      connectGraceMs: CONNECT_GRACE_MS,
      ...opts,
    };
    for (const id of opts.sessions ?? []) this.own.add(id);
  }

  /** The sessions this process speaks for. */
  get sessions(): string[] {
    return [...this.own];
  }

  /** Something is going on that a restart of this process would break. */
  get busy(): boolean {
    return this.pending.size > 0 || this.relay.size > 0 || this.mode === "promoting" || updating();
  }

  get tokenFile(): string {
    return join(this.opts.runtimeDir, `helm-bridge-${this.opts.port}.token`);
  }

  /** A call sent now has a live link to travel on. */
  get connected(): boolean {
    if (this.mode === "peer") return Boolean(this.upstream?.open);
    if (this.mode === "primary") return Boolean(this.ext?.open);
    return false;
  }

  async start(): Promise<HubMode> {
    this.closing = false;
    this.lastStart = Date.now();
    try {
      await this.becomePrimary();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE") {
        this.setMode("stopped");
        throw err;
      }
      try {
        await this.becomePeer();
      } catch (e) {
        this.setMode("stopped");
        throw e;
      }
    }
    return this.mode;
  }

  async stop(): Promise<void> {
    this.closing = true;
    this.pending.failAll(() => new HelmError("NOT_CONNECTED", "The bridge is shutting down."));
    this.relay.extensionLost("The shared Helm bridge is shutting down; retry.");
    this.upstream?.close(1000, "bridge stopping");
    for (const p of this.peers.keys()) p.close(CloseCode.stopping, "bridge stopping");
    this.ext?.close(CloseCode.stopping, "bridge stopping");
    this.upstream = null;
    this.ext = null;
    this.extension = null;
    this.peers.clear();
    if (this.listening) {
      this.removeTokenFile();
      const l = this.listening;
      this.listening = null;
      await l.close();
    }
    this.setMode("stopped");
  }

  // ───────────── calls ─────────────

  async call(
    tool: string,
    args: unknown,
    timeoutMs: number,
    session?: SessionInfo,
    signal?: AbortSignal,
    onProgress?: (text: string) => void,
  ): Promise<ToolResultData> {
    const cancelled = () => new HelmError("PAUSED", `The agent cancelled ${tool}.`);
    const link = await this.linkForCall();
    if (signal?.aborted) throw cancelled();
    // the link may have closed (or the hub stopped) while we waited: its close handler has already run
    if (this.closing || !link.open) throw new HelmError("NOT_CONNECTED", "The connection to the browser closed; retry.");
    if (session && !this.own.has(session.id)) {
      this.own.add(session.id);
      this.tellSessions();
    }
    const id = randomUUID();
    const result = this.pending.add(id, tool, link, timeoutMs, () => link.send({ type: "cancel", id }), onProgress);
    try {
      link.send({ type: "call", id, tool, args, timeoutMs, ...(session ? { session } : {}) });
    } catch (e) {
      this.pending.fail(id, new HelmError("NOT_CONNECTED", toErrorShape(e).message));
    }
    if (!signal) return result;
    const onAbort = () => {
      link.send({ type: "cancel", id });
      this.pending.fail(id, cancelled());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    return result.finally(() => signal.removeEventListener("abort", onAbort));
  }

  /** Resolve true as soon as a call could be sent, or with the final state after `ms`. */
  waitForConnection(ms: number): Promise<boolean> {
    if (this.connected) return Promise.resolve(true);
    if (ms <= 0) return Promise.resolve(false);
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        this.off("extension", check);
        this.off("mode", check);
        resolve(this.connected);
      };
      const check = () => {
        if (this.connected) finish();
      };
      const timer = setTimeout(finish, ms);
      this.on("extension", check);
      this.on("mode", check);
    });
  }

  private async linkForCall(): Promise<SocketLink> {
    if (this.mode === "stopped" && !this.closing && Date.now() - this.lastStart > RESTART_BACKOFF_MS) {
      // start failed earlier (port held by something else): the obstacle may be gone now
      await this.start().catch((e) => log.warn("bridge restart failed", { error: String((e as Error).message ?? e) }));
    }
    if (!this.connected) await this.waitForConnection(this.opts.connectGraceMs);
    const link = this.mode === "peer" ? this.upstream : this.ext;
    if (link?.open) return link;
    throw new HelmError(
      "NOT_CONNECTED",
      this.mode === "stopped"
        ? "The Helm bridge is not running."
        : `No browser extension is connected to the Helm bridge on ${this.opts.host}:${this.opts.port}.`,
    );
  }

  /**
   * The extension keeps a watch for the session that started it, so it has to know who is there. Only the primary
   * knows all of them; a peer tells it about its own.
   */
  private tellSessions(): void {
    if (this.mode === "peer") {
      this.upstream?.send({ type: "sessions", ids: [...this.own], sure: true });
      return;
    }
    const link = this.liveExt();
    if (!link) return;
    const ids = [...new Set([...this.own, ...[...this.peers.values()].flatMap((s) => [...(s ?? [])])])].sort();
    const sure = [...this.peers.values()].every((s) => s !== null);
    const list = JSON.stringify([ids, sure]);
    if (list === this.told) return;
    this.told = list;
    link.send({ type: "sessions", ids, sure });
  }

  private onResult(frame: ResultFrame): void {
    if (this.relay.settle(frame)) return;
    const s = this.pending.settle(frame);
    if (s) log.debug(`${s.tool} ${frame.ok ? "ok" : frame.error.code} in ${s.ms}ms`);
  }

  private onProgress(frame: ProgressFrame): void {
    if (!this.relay.progress(frame)) this.pending.progress(frame.id, frame.text);
  }

  // ───────────── primary: listening ─────────────

  private async becomePrimary(): Promise<void> {
    this.listening = await listen(this.opts.host, this.opts.port, {
      request: (req, res) => this.onHttp(req, res),
      upgrade: (req, socket) => this.onUpgrade(req, socket),
    });
    this.writeTokenFile();
    log.info(`listening on ws://${this.opts.host}:${this.opts.port}`, { allowed: this.opts.allowedIds, firefox: this.opts.firefox });
    this.setMode("primary");
  }

  /** A minimal health endpoint for the extension's pre-connect probe and for humans. */
  private onHttp(req: IncomingMessage, res: ServerResponse): void {
    const origin = req.headers.origin;
    const pairing = this.opts.pairing?.token() !== undefined;
    if (origin && !isAllowedExtensionOrigin(origin, this.opts.allowedIds, this.opts.firefox || pairing)) {
      res.writeHead(403).end();
      return;
    }
    if (req.url !== "/health") {
      res.writeHead(404).end();
      return;
    }
    const headers: Record<string, string> = { "content-type": "application/json", "cache-control": "no-store" };
    if (origin) headers["access-control-allow-origin"] = origin;
    res.writeHead(200, headers);
    res.end(
      JSON.stringify({
        name: "helm-bridge",
        version: VERSION,
        protocol: PROTOCOL_VERSION,
        extension: this.connected,
        browser: this.connected ? this.extension?.browser.name : undefined,
        firefox: acceptsFirefox(this.opts.allowedIds, this.opts.firefox),
        // always there: the extension proves what it knows, and never sends a secret to whatever holds this port
        pair: { nonce: this.pairNonce, needed: !this.opts.token && this.opts.pairing?.needed === true },
        ...(this.opts.token ? { token: true } : {}),
      }),
    );
  }

  private onUpgrade(req: IncomingMessage, socket: Duplex): ((ws: WebSocket) => void) | null {
    // any web page can open a socket here, with any path: one like "//" is no address and must not throw
    if (!URL.canParse(req.url ?? "/", "http://localhost")) return refuse(socket, 400, "unreadable path");
    const url = new URL(req.url ?? "/", "http://localhost");
    const origin = req.headers.origin;
    if (url.pathname === "/ext") {
      // pair: from the build's secret; auth: from what the user typed into Settings, this secret or HELM_TOKEN
      const [pair, auth] = [url.searchParams.get("pair"), url.searchParams.get("auth")];
      const paired = this.opts.pairing?.accepts([pair, auth], this.pairNonce) ?? false;
      if (!isAllowedExtensionOrigin(origin, this.opts.allowedIds, this.opts.firefox || paired))
        return refuse(
          socket,
          403,
          `origin ${origin ?? "(none)"} is not ${this.opts.allowedIds.map(extensionOrigin).join(", ")}${origin?.startsWith("moz-extension:") ? " (start the bridge with HELM_FIREFOX=1 to accept Firefox)" : ""}`,
        );
      if (this.opts.token) {
        // `token` is what an extension older than 0.2.1 sends
        const known = proves(auth, this.opts.token, this.pairNonce) || safeEqual(url.searchParams.get("token") ?? "", this.opts.token);
        if (!known) return refuse(socket, 403, "bad HELM_TOKEN");
      } else if (!paired && this.opts.pairing?.needed) return refuse(socket, 403, "the extension is not paired with this bridge");
      return (ws) => this.onExtension(ws, paired);
    }
    if (url.pathname === "/peer") {
      // Browsers always send Origin; a peer bridge never does. Then both sides prove they know the secret.
      if (origin) return refuse(socket, 403, "peer connections must not carry an Origin");
      const nonce = req.headers["x-helm-peer-nonce"];
      if (typeof nonce !== "string" || !/^[0-9a-f]{64}$/.test(nonce)) return refuse(socket, 403, "missing peer nonce");
      return (ws) => this.onPeer(ws, nonce);
    }
    return refuse(socket, 400, `unknown path ${url.pathname}`);
  }

  // ───────────── primary: the extension link ─────────────

  private onExtension(ws: WebSocket, paired: boolean): void {
    const link = new SocketLink(ws, "extension");
    let helloed = false;
    const helloTimer = setTimeout(() => {
      if (!helloed) link.close(CloseCode.noHello, "no hello");
    }, HELLO_TIMEOUT_MS);
    ws.on("message", (raw) => {
      const frame = parseExtFrame(raw.toString());
      if (!frame) return log.warn("dropped malformed frame from extension");
      if (frame.type === "hello") {
        clearTimeout(helloTimer);
        helloed = this.acceptExtension(link, frame);
        if (helloed && paired) this.opts.pairing?.settle();
        return;
      }
      if (!helloed) return;
      if (frame.type === "ping") link.send({ type: "pong", t: frame.t });
      else if (frame.type === "result") this.onResult(frame);
      else if (frame.type === "progress") this.onProgress(frame);
      else if (frame.type === "update") void this.update(link, frame.id);
    });
    ws.on("close", () => {
      clearTimeout(helloTimer);
      if (this.ext !== link) return;
      this.ext = null;
      this.extension = null;
      log.warn("extension disconnected");
      this.extensionLost(link, "The extension disconnected");
      this.emit("extension", false);
    });
    ws.on("error", (e) => log.debug("extension socket error", { error: String(e) }));
  }

  /** The user (or their agent) asked in the browser for the newest Helm. */
  private async update(link: SocketLink, id: string): Promise<void> {
    link.send({ type: "updateState", id, state: "running", text: "" });
    const r = await runUpdate().catch((e) => ({ ok: false, text: String((e as Error).message ?? e) }));
    link.send({ type: "updateState", id, state: r.ok ? "done" : "failed", text: r.text });
  }

  private acceptExtension(link: SocketLink, hello: Extract<ExtToBridge, { type: "hello" }>): boolean {
    if (hello.protocol !== PROTOCOL_VERSION) {
      log.error("extension protocol mismatch", { theirs: hello.protocol, ours: PROTOCOL_VERSION });
      link.close(CloseCode.protocolMismatch, "protocol mismatch");
      return false;
    }
    const previous = this.ext;
    this.ext = link;
    this.extension = { extensionId: hello.extensionId, browser: hello.browser, connectedAt: Date.now() };
    if (previous && previous !== link) {
      log.info("new extension connection replaces the previous one");
      // calls sent on the old link will never be answered there
      this.extensionLost(previous, "The extension reconnected");
      previous.close(CloseCode.replaced, "replaced");
    }
    link.send({ type: "welcome", protocol: PROTOCOL_VERSION, serverVersion: VERSION });
    this.told = "";
    this.tellSessions();
    link.startHeartbeat();
    log.info("extension connected", { browser: `${hello.browser.name} ${hello.browser.version}` });
    this.emit("extension", true);
    return true;
  }

  private extensionLost(link: SocketLink, why: string): void {
    this.pending.failAll((tool) => new HelmError("NOT_CONNECTED", `${why} during ${tool}.`), link);
    this.relay.extensionLost(`${why}; retry.`);
  }

  // ───────────── primary: peer bridges ─────────────

  private liveExt(): SocketLink | null {
    return this.ext?.open ? this.ext : null;
  }

  private onPeer(ws: WebSocket, peerNonce: string): void {
    const link = new SocketLink(ws, "peer");
    // prove we hold the secret for the peer's nonce, and challenge it with ours
    const nonce = newNonce();
    link.send({ type: "auth", nonce, proof: peerProof(this.secret, "primary", peerNonce) });
    let authed = false;
    /** its calls that wait for the extension: one it cancels meanwhile is not sent */
    const waiting = new Set<string>();
    const timer = setTimeout(() => {
      if (!authed) link.close(CloseCode.badPeer, "no peer proof");
    }, PEER_AUTH_MS);
    ws.on("message", (raw) => {
      const f = parsePeerFrame(raw.toString());
      if (!authed) {
        // nothing but a valid proof is accepted first
        if (f?.type !== "auth" || !proofMatches(f.proof, this.secret, "peer", nonce)) {
          clearTimeout(timer);
          log.warn("refused a peer that could not prove it holds the token");
          return link.close(CloseCode.badPeer, "bad peer proof");
        }
        authed = true;
        clearTimeout(timer);
        this.peers.set(link, null);
        this.tellSessions();
        log.info("peer bridge attached", { peers: this.peers.size });
        return;
      }
      if (!f) return log.warn("dropped malformed frame from peer");
      if (f.type === "auth") return;
      if (f.type === "ping") link.send({ type: "pong", t: f.t });
      else if (f.type === "cancel") {
        waiting.delete(f.id);
        this.relay.cancel(link, f.id, this.liveExt());
      } else if (f.type === "sessions") {
        this.peers.set(link, new Set(f.ids));
        this.tellSessions();
      } else if (f.type === "call") {
        // a peer from before this list says it with its calls, but never all of it: `sure` stays false
        // give a reconnecting extension the same grace our own calls get
        waiting.add(f.id);
        void this.waitForConnection(this.opts.connectGraceMs).then(() => {
          if (waiting.delete(f.id) && link.open) this.relay.forward(link, f, this.liveExt());
        });
      }
    });
    ws.on("close", () => {
      clearTimeout(timer);
      if (!this.peers.delete(link)) return;
      this.relay.peerClosed(link, this.liveExt());
      this.tellSessions();
    });
    ws.on("error", () => {});
  }

  // ───────────── peer mode ─────────────

  private async becomePeer(): Promise<void> {
    let secret: string;
    try {
      secret = readTrustedToken(this.tokenFile);
    } catch (e) {
      throw new Error(
        `Port ${this.opts.port} is in use by something that is not a Helm bridge of this user (${(e as Error).message}). Set HELM_PORT to a free port in both the bridge and the extension settings.`,
      );
    }
    // the secret itself never goes on the wire: whatever holds the port must prove it knows it first
    const myNonce = newNonce();
    const ws = new WebSocket(`ws://${this.opts.host}:${this.opts.port}/peer`, { headers: { "x-helm-peer-nonce": myNonce } });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => fail("no proof from the bridge holding the port"), PEER_AUTH_MS);
      const fail = (why: unknown) => {
        clearTimeout(timer);
        ws.off("message", onFirst);
        ws.terminate();
        reject(new Error(`could not attach to the Helm bridge on port ${this.opts.port}: ${String(why)}`));
      };
      const onFirst = (raw: unknown) => {
        const f = parsePrimaryFrame(String(raw));
        if (f?.type !== "auth" || !f.nonce || !proofMatches(f.proof, secret, "primary", myNonce))
          return fail("it could not prove it is a Helm bridge of this user");
        clearTimeout(timer);
        ws.off("message", onFirst);
        ws.off("error", fail);
        ws.send(JSON.stringify({ type: "auth", proof: peerProof(secret, "peer", f.nonce) }));
        resolve();
      };
      ws.on("message", onFirst);
      ws.once("error", fail);
      ws.once("unexpected-response", (req, res) => {
        req.destroy();
        res.resume();
        fail(`HTTP ${res.statusCode}`);
      });
    });
    const link = new SocketLink(ws, "upstream");
    this.upstream = link;
    link.startHeartbeat();
    ws.on("message", (raw) => {
      const f = parsePrimaryFrame(raw.toString());
      if (f?.type === "result") this.onResult(f);
      else if (f?.type === "progress") this.onProgress(f);
      else if (f?.type === "ping") link.send({ type: "pong", t: f.t });
    });
    ws.on("close", () => {
      if (this.upstream !== link) return;
      this.upstream = null;
      this.pending.failAll((tool) => new HelmError("NOT_CONNECTED", `The shared Helm bridge went away during ${tool}; retry.`), link);
      if (!this.closing) void this.promote();
    });
    ws.on("error", () => {});
    log.info(`another session owns port ${this.opts.port}; sharing its extension link`);
    this.setMode("peer");
    this.tellSessions();
  }

  /** The primary bridge exited: try to take over the port, else re-attach to whoever did. */
  private async promote(): Promise<void> {
    this.setMode("promoting");
    for (let attempt = 0; attempt < PROMOTE_ATTEMPTS && !this.closing; attempt++) {
      await sleep(PROMOTE_DELAY_MS.min + Math.random() * PROMOTE_DELAY_MS.jitter);
      if (this.closing) return;
      try {
        await this.becomePrimary();
        log.info("promoted to primary bridge");
        return;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE") break;
        try {
          await this.becomePeer();
          return;
        } catch {
          /* the new owner has not written its token yet */
        }
      }
    }
    if (this.closing) return;
    log.error("lost the bridge and could not recover");
    this.setMode("stopped");
  }

  // ───────────── helpers ─────────────

  private setMode(mode: HubMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.emit("mode", mode);
  }

  private writeTokenFile(): void {
    try {
      writeToken(this.tokenFile, this.secret);
    } catch (e) {
      log.warn("could not write peer token file; other sessions cannot share this bridge", { error: String(e) });
    }
  }

  private removeTokenFile(): void {
    try {
      // only remove our own token: a new primary may already have replaced it
      if (readFileSync(this.tokenFile, "utf8").trim() === this.secret) rmSync(this.tokenFile, { force: true });
    } catch {
      /* already gone */
    }
  }
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
