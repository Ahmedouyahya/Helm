import {
  type CallFrame,
  EXTENSION_ID,
  type ExtToBridge,
  encodeFrame,
  HelmError,
  PING_INTERVAL_MS,
  PROTOCOL_VERSION,
  parseBridgeFrame,
  type UpdateStateFrame,
} from "@helm/shared";
import { inFirefox } from "../../common/browser.ts";
import { browserInfo } from "./browser-info.ts";
import { sessionsLost, sessionsThere } from "./sessions.ts";
import { store } from "./store.ts";

/**
 * The extension's WebSocket link to the local bridge: probe, connect, handshake, heartbeat and
 * reconnect with backoff. Calls are handed to the executor through setHandlers(); when the link
 * drops, calls still running are told (their results could not be delivered any more).
 */

export interface Link {
  send(f: ExtToBridge): void;
}
interface Handlers {
  call(frame: CallFrame, link: Link): void;
  cancel(id: string): void;
  /** the link closed: calls that were sent over it can no longer answer */
  lost(): void;
}

const BACKOFF_MIN_MS = 200;
const BACKOFF_MAX_MS = 2_000;
/** While another browser holds the bridge, check back this often. */
const YIELD_RETRY_MS = 5_000;
/** The bridge is considered gone after this many ping intervals without any frame. */
const SILENT_INTERVALS = 2.5;
const PROBE_TIMEOUT_MS = 1_000;

/** Close codes the bridge uses (packages/bridge/src/hub/hub.ts CloseCode). */
const CLOSE_REPLACED = 4000;
const CLOSE_PROTOCOL = 4002;

const YIELD_MSG = "Another browser or profile is using this Helm bridge. Click Reconnect to take it over.";

const NO_FIREFOX_MSG =
  "This Helm bridge is not set up for Firefox. In the Helm folder run npm run setup -- --firefox, then restart your agent.";

const NOT_PAIRED_MSG =
  "This copy of Helm is not paired with the bridge. Load it from the Helm folder on this computer, or paste the text of ~/.config/helm/token into Settings, Bridge token.";
const OLD_BRIDGE_MSG =
  "The bridge is older than this extension and wants the token as it is, which Helm no longer sends. Restart your agent to start the new bridge.";
const TOKEN_MSG = "The bridge asks for a token. Set the value of its HELM_TOKEN in Settings, Bridge token.";

let ws: WebSocket | null = null;
let attempt = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let pingTimer: ReturnType<typeof setInterval> | null = null;
let lastSeen = 0;
let connecting = false;
/** The settings changed while a connection was being made: it is not used, and made again. */
let again = false;
/** Another browser/profile took the bridge over (close 4000): do not fight it; wait until it leaves. */
let yielded = false;
let handlers: Handlers = { call: () => {}, cancel: () => {}, lost: () => {} };

export function setHandlers(h: Handlers): void {
  handlers = h;
}

export function isConnected(): boolean {
  return ws?.readyState === WebSocket.OPEN && store.conn.status === "connected";
}

const link: Link = {
  send(f) {
    if (ws?.readyState === WebSocket.OPEN) ws.send(encodeFrame(f));
  },
};

let updating: { id: string; on(f: UpdateStateFrame): void; lost(): void } | null = null;

/** Ask the bridge to update the folder it runs from, and wait until it is done. */
export function askBridge(o: { answerMs: number; totalMs: number }): Promise<{ ok: boolean; text: string }> {
  if (!isConnected())
    return Promise.reject(
      new HelmError("NOT_CONNECTED", "No bridge is connected to do it.", "Run npm run update in the Helm folder instead."),
    );
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const end = (settle: () => void) => {
      clearTimeout(timer);
      updating = null;
      settle();
    };
    const late = (why: string) => () => end(() => reject(new HelmError("TIMEOUT", why, "Run npm run update in the Helm folder instead.")));
    let timer = setTimeout(late("The bridge does not know how to update itself (it is from an older Helm)."), o.answerMs);
    updating = {
      id,
      on(f) {
        clearTimeout(timer);
        if (f.state === "running") timer = setTimeout(late("The update did not finish in time."), o.totalMs);
        else end(() => resolve({ ok: f.state === "done", text: f.text }));
      },
      lost: () => end(() => reject(new HelmError("NOT_CONNECTED", "The bridge went away before the update was finished."))),
    };
    link.send({ type: "update", id });
  });
}

function setConn(patch: Partial<typeof store.conn>): void {
  Object.assign(store.conn, patch);
  store.changed();
}

interface Health {
  up: boolean;
  /** an extension is already connected */
  busy: boolean;
  /** this browser may connect at all */
  welcome: boolean;
  /** what to prove a secret for, and whether the bridge insists on the build's; a bridge before 0.2 has none */
  pair?: { nonce: string; needed: boolean };
  /** the bridge was started with HELM_TOKEN */
  token: boolean;
}
const DOWN: Health = { up: false, busy: false, welcome: false, token: false };

/** Probe /health first: a refused fetch is quiet, a refused WebSocket spams the extension error log. */
async function probe(port: number): Promise<Health> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), cache: "no-store" });
    if (!r.ok) return DOWN;
    const j = (await r.json()) as {
      name?: string;
      extension?: boolean;
      firefox?: boolean;
      pair?: { nonce?: unknown; needed?: unknown };
      token?: unknown;
    };
    // a refused WebSocket does not say why, so the bridge tells it here (one from before Firefox support says nothing)
    return {
      up: j.name === "helm-bridge",
      busy: Boolean(j.extension),
      welcome: !inFirefox() || j.firefox === true,
      ...(typeof j.pair?.nonce === "string" ? { pair: { nonce: j.pair.nonce, needed: j.pair.needed === true } } : {}),
      token: j.token === true,
    };
  } catch {
    return DOWN;
  }
}

/**
 * An answer to the bridge's nonce that only somebody who knows the secret can give (packages/bridge/src/pair.ts).
 * The secret itself is never sent: anything could be listening on the port.
 */
async function prove(secret: string, nonce: string): Promise<string> {
  const text = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", text.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, text.encode(`helm-ext|${nonce}`));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The secret the build left in the extension's folder. None in a copy from elsewhere, such as a downloaded release. */
async function builtSecret(): Promise<string | null> {
  try {
    const r = await fetch(chrome.runtime.getURL("pair.json"), { cache: "no-store" });
    const { token } = (await r.json()) as { token?: unknown };
    return typeof token === "string" && token ? token : null;
  } catch {
    return null;
  }
}

export async function connect(): Promise<void> {
  await store.ready;
  if (connecting || ws?.readyState === WebSocket.OPEN || ws?.readyState === WebSocket.CONNECTING) return;
  connecting = true;
  try {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    const port = store.settings.port;
    if (!port) {
      // E2E builds start without a port so they never touch a developer's real bridge
      setConn({ status: "disconnected", port, lastError: "No bridge port configured." });
      return;
    }
    // while yielded, stay quietly "disconnected" instead of flickering through "connecting"
    setConn(yielded ? { port, nextRetryAt: undefined } : { status: "connecting", port, nextRetryAt: undefined });
    const health = await probe(port);
    const nonce = health.pair?.nonce;
    const secret = nonce ? await builtSecret() : null;
    const proof = nonce && secret ? await prove(secret, nonce) : null;
    const auth = nonce && store.settings.token ? await prove(store.settings.token, nonce) : null;
    if (again) return;
    if (!health.up) return scheduleRetry(`No Helm bridge on 127.0.0.1:${port}`);
    if (!health.welcome && !proof && !auth) return scheduleRetry(NO_FIREFOX_MSG, YIELD_RETRY_MS, true);
    if (health.pair?.needed && !proof && !auth) return scheduleRetry(NOT_PAIRED_MSG, YIELD_RETRY_MS, true);
    if (yielded && health.busy) return scheduleRetry(YIELD_MSG, YIELD_RETRY_MS);
    yielded = false;
    const why = health.token
      ? TOKEN_MSG
      : health.pair?.needed
        ? NOT_PAIRED_MSG
        : !nonce && store.settings.token
          ? OLD_BRIDGE_MSG
          : undefined;
    open(port, { pair: proof, auth }, why);
  } catch (e) {
    // e.g. a malformed port in settings makes the WebSocket constructor throw
    scheduleRetry(`Could not connect: ${(e as Error).message}`);
  } finally {
    connecting = false;
    if (again) {
      again = false;
      void connect();
    }
  }
}

/** `closed`: what it most likely means when the bridge turns the connection down (a refused socket gives no reason). */
function open(port: number, proofs: { pair: string | null; auth: string | null }, closed?: string): void {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(proofs)) if (v) q.set(k, v);
  const sock = new WebSocket(`ws://127.0.0.1:${port}/ext${q.size ? `?${q}` : ""}`);
  let opened = false;
  ws = sock;
  sock.onopen = () => {
    opened = true;
    const b = browserInfo();
    sock.send(
      encodeFrame({
        type: "hello",
        protocol: PROTOCOL_VERSION,
        extensionId: chrome.runtime.id || EXTENSION_ID,
        browser: { name: b.name, version: b.version },
      }),
    );
  };
  sock.onmessage = (ev) => {
    lastSeen = Date.now();
    const f = typeof ev.data === "string" ? parseBridgeFrame(ev.data) : null;
    if (!f) return;
    switch (f.type) {
      case "welcome":
        attempt = 0;
        setConn({
          status: "connected",
          serverVersion: f.serverVersion,
          lastError: undefined,
          refused: false,
          everConnected: true,
          since: Date.now(),
        });
        startPing(sock);
        break;
      case "call":
        handlers.call(f, link);
        break;
      case "cancel":
        handlers.cancel(f.id);
        break;
      case "sessions":
        sessionsThere(f.ids, f.sure);
        break;
      case "updateState":
        if (updating?.id === f.id) updating.on(f);
        break;
      case "ping":
        link.send({ type: "pong", t: f.t });
        break;
      case "pong":
        if (typeof f.t === "number") setConn({ latency: Math.max(1, Date.now() - f.t) });
        break;
    }
  };
  sock.onclose = (ev) => {
    if (ws !== sock) return;
    ws = null;
    stopPing();
    sessionsLost();
    handlers.lost();
    updating?.lost();
    if (!opened && closed) return scheduleRetry(closed, YIELD_RETRY_MS, true);
    if (ev.code === CLOSE_REPLACED) {
      yielded = true;
      scheduleRetry(YIELD_MSG, YIELD_RETRY_MS);
      return;
    }
    scheduleRetry(ev.code === CLOSE_PROTOCOL ? "Bridge and extension versions differ - rebuild both" : "Bridge disconnected");
  };
  sock.onerror = () => {
    /* onclose follows */
  };
}

function scheduleRetry(why: string, fixedDelay?: number, refused = false): void {
  const delay = fixedDelay ?? Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** attempt);
  attempt = Math.min(attempt + 1, 10);
  setConn({ status: "disconnected", lastError: why, refused, latency: undefined, nextRetryAt: Date.now() + delay });
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => void connect(), delay);
}

/** Ping the bridge; a link that stays silent (sleeping laptop, half-open TCP) is closed and retried. */
function startPing(sock: WebSocket): void {
  stopPing();
  lastSeen = Date.now();
  const tick = () => {
    if (Date.now() - lastSeen > PING_INTERVAL_MS * SILENT_INTERVALS) {
      sock.close(4003, "bridge silent");
      return;
    }
    link.send({ type: "ping", t: Date.now() });
  };
  tick();
  pingTimer = setInterval(tick, PING_INTERVAL_MS);
}

function stopPing(): void {
  if (pingTimer) clearInterval(pingTimer);
  pingTimer = null;
}

/** Drop the socket and connect again now (settings change, user "Reconnect"). */
export function reconnect(): void {
  attempt = 0;
  yielded = false;
  again = connecting;
  const old = ws;
  ws = null;
  stopPing();
  if (old) {
    sessionsLost();
    handlers.lost();
    updating?.lost();
    try {
      old.close(1000, "reconnect");
    } catch {
      /* ignore */
    }
  }
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  void connect();
}
