/**
 * Wire protocol between the bridge, the extension, and peer bridges.
 *
 * Two roles share one frame vocabulary:
 * - a **caller** sends `call` / `cancel` and receives `result` (the bridge towards the extension,
 *   and a peer bridge towards the primary bridge);
 * - an **executor** receives calls and answers with `result` (the extension, and the primary bridge
 *   on behalf of its peers).
 *
 * Every link has its own parser that accepts only the frames that may travel in that direction,
 * so receivers never need casts.
 */
import { MAX_FRAME_BYTES } from "./constants.ts";
import { type HelmErrorShape, isErrorCode } from "./errors.ts";

export interface ToolImage {
  /** base64, no data: prefix */
  data: string;
  mimeType: string;
}
export interface ToolFile {
  /** absolute path the bridge should write */
  path: string;
  base64: string;
}
/** What the extension returns for a successful tool call. */
export interface ToolResultData {
  text: string;
  images?: ToolImage[];
  /** files for the bridge to write to disk (screenshots/PDF with a path) */
  files?: ToolFile[];
}

export interface SessionInfo {
  id: string;
  label: string;
}

// ───────── frames ─────────

export interface PingFrame {
  type: "ping";
  t?: number;
}
export interface PongFrame {
  type: "pong";
  t?: number;
}
export interface HelloFrame {
  type: "hello";
  protocol: number;
  extensionId: string;
  browser: { name: string; version: string };
}
export interface WelcomeFrame {
  type: "welcome";
  protocol: number;
  serverVersion: string;
}
export interface CallFrame {
  type: "call";
  id: string;
  tool: string;
  args: unknown;
  timeoutMs: number;
  session?: SessionInfo;
}
export interface CancelFrame {
  type: "cancel";
  id: string;
}
/**
 * bridge → extension: every agent session that is there now, sent whenever it changes. `sure`: all bridges that share
 * the link have said theirs. peer → primary: the sessions this bridge speaks for.
 */
export interface SessionsFrame {
  type: "sessions";
  ids: string[];
  sure: boolean;
}
/** extension → bridge: update the Helm folder the bridge runs from */
export interface UpdateFrame {
  type: "update";
  id: string;
}
/** bridge → extension: how that is going */
export interface UpdateStateFrame {
  type: "updateState";
  id: string;
  state: "running" | "done" | "failed";
  text: string;
}
/** What a call that is still running is doing now, in words: extension → bridge, and on to the peer that asked. */
export interface ProgressFrame {
  type: "progress";
  id: string;
  text: string;
}
export type ResultFrame =
  | { type: "result"; id: string; ok: true; data: ToolResultData }
  | { type: "result"; id: string; ok: false; error: HelmErrorShape };

/** extension → bridge */
export type ExtToBridge = HelloFrame | ResultFrame | ProgressFrame | UpdateFrame | PingFrame | PongFrame;
/** bridge → extension */
export type BridgeToExt = WelcomeFrame | CallFrame | CancelFrame | SessionsFrame | UpdateStateFrame | PingFrame | PongFrame;
/**
 * Peer handshake: each side proves it knows the shared secret without sending it. The peer sends a
 * random nonce in the upgrade request; the primary answers with its own nonce and an HMAC of the
 * peer's; the peer checks it and answers with an HMAC of the primary's. Nothing else is accepted first.
 */
export interface AuthFrame {
  type: "auth";
  /** the primary's nonce (primary → peer only) */
  nonce?: string;
  proof: string;
}
/** peer bridge → primary bridge (the peer is a caller, like the bridge towards the extension) */
export type PeerToPrimary = AuthFrame | CallFrame | CancelFrame | SessionsFrame | PingFrame | PongFrame;
/** primary bridge → peer bridge (the primary relays the extension's results) */
export type PrimaryToPeer = AuthFrame | ResultFrame | ProgressFrame | PingFrame | PongFrame;

export type Frame = ExtToBridge | BridgeToExt | PeerToPrimary | PrimaryToPeer;
type FrameType = Frame["type"];

// ───────── validation ─────────

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isOptStr = (v: unknown): boolean => v === undefined || typeof v === "string";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isOptNum = (v: unknown): boolean => v === undefined || isNum(v);
const isHex = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);

function isErrorShape(v: unknown): v is HelmErrorShape {
  return isObj(v) && isErrorCode(v.code) && isStr(v.message) && isOptStr(v.hint);
}

function isResultData(v: unknown): v is ToolResultData {
  if (!isObj(v) || !isStr(v.text)) return false;
  if (v.images !== undefined && !(Array.isArray(v.images) && v.images.every((i) => isObj(i) && isStr(i.data) && isStr(i.mimeType))))
    return false;
  if (v.files !== undefined && !(Array.isArray(v.files) && v.files.every((f) => isObj(f) && isStr(f.path) && isStr(f.base64))))
    return false;
  return true;
}

/** Structural checks per frame type; anything else about a frame is ignored. */
const VALID: Record<FrameType, (f: Obj) => boolean> = {
  ping: (f) => isOptNum(f.t),
  pong: (f) => isOptNum(f.t),
  hello: (f) => isNum(f.protocol) && isStr(f.extensionId) && isObj(f.browser) && isStr(f.browser.name) && isStr(f.browser.version),
  welcome: (f) => isNum(f.protocol) && isStr(f.serverVersion),
  call: (f) =>
    isStr(f.id) &&
    isStr(f.tool) &&
    isNum(f.timeoutMs) &&
    (f.session === undefined || (isObj(f.session) && isStr(f.session.id) && isStr(f.session.label))),
  cancel: (f) => isStr(f.id),
  sessions: (f) => Array.isArray(f.ids) && f.ids.every(isStr) && typeof f.sure === "boolean",
  update: (f) => isStr(f.id),
  updateState: (f) => isStr(f.id) && isStr(f.text) && ["running", "done", "failed"].includes(f.state as string),
  progress: (f) => isStr(f.id) && isStr(f.text),
  auth: (f) => isHex(f.proof) && (f.nonce === undefined || isHex(f.nonce)),
  result: (f) => isStr(f.id) && (f.ok === true ? isResultData(f.data) : f.ok === false && isErrorShape(f.error)),
};

const decoder = new TextDecoder();

function decode(raw: string | ArrayBuffer | Uint8Array): string | null {
  const size = typeof raw === "string" ? raw.length : raw.byteLength;
  if (size > MAX_FRAME_BYTES) return null;
  if (typeof raw === "string") return raw;
  return decoder.decode(raw instanceof ArrayBuffer ? new Uint8Array(raw) : raw);
}

function parseAs<F extends Frame>(allowed: ReadonlySet<FrameType>) {
  return (raw: string | ArrayBuffer | Uint8Array): F | null => {
    const text = decode(raw);
    if (text === null) return null;
    let obj: unknown;
    try {
      obj = JSON.parse(text);
    } catch {
      return null;
    }
    if (!isObj(obj) || !isStr(obj.type) || !allowed.has(obj.type as FrameType)) return null;
    return VALID[obj.type as FrameType](obj) ? (obj as unknown as F) : null;
  };
}

/** Frames the bridge accepts from the extension. */
export const parseExtFrame = parseAs<ExtToBridge>(new Set(["hello", "result", "progress", "update", "ping", "pong"]));
/** Frames the extension accepts from the bridge. */
export const parseBridgeFrame = parseAs<BridgeToExt>(new Set(["welcome", "call", "cancel", "sessions", "updateState", "ping", "pong"]));
/** Frames the primary bridge accepts from a peer. */
export const parsePeerFrame = parseAs<PeerToPrimary>(new Set(["auth", "call", "cancel", "sessions", "ping", "pong"]));
/** Frames a peer bridge accepts from the primary. */
export const parsePrimaryFrame = parseAs<PrimaryToPeer>(new Set(["auth", "result", "progress", "ping", "pong"]));

/** Parse any frame type (tests and diagnostics; links should use their directional parser). */
export const parseFrame = parseAs<Frame>(new Set(Object.keys(VALID) as FrameType[]));

export function encodeFrame(f: Frame): string {
  return JSON.stringify(f);
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const FIREFOX_ORIGIN = "moz-extension://";

/** The WebSocket Origin of an extension id: a Chromium id, or the UUID Firefox gave one install. */
export function extensionOrigin(id: string): string {
  return UUID.test(id) ? `${FIREFOX_ORIGIN}${id}` : `chrome-extension://${id}`;
}

/**
 * Origin policy for the bridge:
 * - the pinned extension origins are accepted on the extension endpoint;
 * - with `anyFirefox` (the user asked for it) so is every Firefox extension. Firefox gives each install a
 *   random origin, so the bridge can tell an extension from a web page but not Helm from another extension;
 *   listing the install's UUID as an allowed id pins it exactly;
 * - any other origin (web pages, other extensions) is rejected.
 */
export function isAllowedExtensionOrigin(origin: string | undefined, allowedIds: readonly string[], anyFirefox = false): boolean {
  if (!origin) return false;
  if (allowedIds.some((id) => origin === extensionOrigin(id))) return true;
  return anyFirefox && origin.startsWith(FIREFOX_ORIGIN) && UUID.test(origin.slice(FIREFOX_ORIGIN.length));
}

/** Can some Firefox install connect to a bridge with this policy? (what /health tells a refused panel) */
export function acceptsFirefox(allowedIds: readonly string[], anyFirefox = false): boolean {
  return anyFirefox || allowedIds.some((id) => UUID.test(id));
}
