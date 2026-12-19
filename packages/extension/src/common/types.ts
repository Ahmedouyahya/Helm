import type { HelmErrorShape, SiteMap } from "@helm/shared";

export type Theme = "dark" | "light" | "system";
export type DialogPolicy = "accept" | "dismiss" | "ask";
/**
 * How the agent's work is shown. fast: actions run as quickly as the page allows and only mark
 * their target. demo: the tab comes forward, a cursor travels to each target, typing and scrolling
 * happen at a pace a person can follow.
 */
/** fast: full speed, targets marked. demo: shown at a human pace. eco: fewest tokens and least work for the device. */
export type Mode = "fast" | "demo" | "eco";
export type DemoSpeed = 0.5 | 1 | 2;
export const DEMO_SPEEDS: readonly DemoSpeed[] = [0.5, 1, 2];

export interface Settings {
  port: number;
  token: string;
  overlay: boolean;
  mode: Mode;
  /** demo mode pace: 0.5 is slow enough to explain, 2 is brisk */
  demoSpeed: DemoSpeed;
  theme: Theme;
  followAgent: boolean;
  /** let the agent turn on deep mode without asking, on every site */
  autoDeep: boolean;
  /** origins where the user chose "always" for deep mode */
  deepSites: string[];
  confirmRisky: boolean;
  /** require a claim on sensitive sites even for Helm-owned tabs */
  guardSensitive: boolean;
  sensitiveSites: string[];
  notifications: boolean;
  dialogPolicy: DialogPolicy;
  /** remember, per site, which actions worked and where they led */
  memory: boolean;
  /** off: the agent never gets screenshots. ask: only when it asks. auto: one after every action. */
  vision: Vision;
  guard: GuardMode;
  /** optional second-opinion model: an OpenAI-compatible chat endpoint (base URL), its model name and key */
  reviewerUrl: string;
  reviewerModel: string;
  reviewerKey: string;
}

export const DEFAULT_SETTINGS: Settings = {
  port: 8777,
  token: "",
  overlay: true,
  mode: "fast",
  demoSpeed: 1,
  theme: "dark",
  followAgent: false,
  autoDeep: false,
  deepSites: [],
  confirmRisky: false,
  guardSensitive: true,
  sensitiveSites: [],
  notifications: true,
  dialogPolicy: "accept",
  memory: true,
  vision: "ask",
  guard: "off",
  reviewerUrl: "",
  reviewerModel: "",
  reviewerKey: "",
};

/** Longest single wait the worker times for a hidden page (content/wait.ts sleep). */
export const TICK_MAX_MS = 5_000;

export type ConnStatus = "connecting" | "connected" | "disconnected";

export interface ConnState {
  status: ConnStatus;
  port: number;
  latency?: number;
  serverVersion?: string;
  lastError?: string;
  everConnected: boolean;
  since: number;
  nextRetryAt?: number;
}

/** A saved secret as everything outside the secrets service sees it: never the value. */
export interface SecretInfo {
  name: string;
  /** hosts it may be typed on */
  sites: string[];
  /** what it is for, shown to the agent */
  note?: string;
}

/** Helm guard: off, on (notes, and asks before high-risk calls), strict (asks for anything flagged, removes injected lines). */
export type GuardMode = "off" | "on" | "strict";

/** When the agent gets pictures of the page. */
export type Vision = "off" | "ask" | "auto";

/** A page the agent asked Helm to keep an eye on. */
export interface WatchView {
  id: string;
  tabId: number;
  name: string;
  /** what is watched, in words */
  what: string;
  agent: string;
  since: number;
  /** changes seen so far, and how many are waiting for the agent to collect */
  seen: number;
  pending: number;
  lastAt?: number;
}

export interface UpdateInfo {
  current: string;
  latest?: string;
  newer: boolean;
  url?: string;
  error?: string;
}

/** One remembered site, as the panel lists it. */
export interface MemorySite {
  site: string;
  at: number;
  pages: number;
  steps: number;
  notes: number;
}

export type ApprovalKind = "claim" | "deep" | "risky" | "sensitive" | "guard";

export interface Approval {
  id: string;
  kind: ApprovalKind;
  tabId: number;
  title: string;
  url: string;
  origin: string;
  favIconUrl?: string;
  reason?: string;
  agent?: string;
  created: number;
  expires: number;
}

export type ApprovalDecision = "once" | "always" | "deny";

export interface TabView {
  id: number;
  windowId: number;
  title: string;
  url: string;
  favIconUrl?: string;
  active: boolean;
  owned: boolean;
  granted: boolean;
  deep: boolean;
  label?: string;
  agent?: string;
  pinned?: boolean;
  audible?: boolean;
  muted?: boolean;
}

export type ActivityStatus = "running" | "ok" | "error" | "cancelled";

export interface Activity {
  id: string;
  tool: string;
  tabId?: number;
  summary: string;
  status: ActivityStatus;
  started: number;
  duration?: number;
  url?: string;
  agent?: string;
  args?: unknown;
  result?: string;
  error?: HelmErrorShape;
  /** set for steps run inside browser_batch */
  parent?: string;
  /** what Helm guard made of the call: noted it, the user allowed it, or it was stopped */
  guard?: { level: "note" | "allowed" | "blocked"; why: string };
  hasImage?: boolean;
}

export interface Running {
  id: string;
  tool: string;
  summary: string;
  tabId?: number;
  url?: string;
  started: number;
}

export interface TaskInfo {
  started: number;
  steps: number;
  lastAt: number;
}

export interface Shot {
  id: string;
  tabId: number;
  url: string;
  title: string;
  dataUrl: string;
  at: number;
  mode: string;
}

export interface PanelState {
  version: string;
  browser: string;
  conn: ConnState;
  paused: boolean;
  takeover: boolean;
  tabs: TabView[];
  approvals: Approval[];
  running: Running[];
  task: TaskInfo | null;
  settings: Settings;
  grants: string[];
  tourSeen: boolean;
  netCapture: number[];
  watches: WatchView[];
  flowRecording: FlowRecordingView | null;
  flowPaused: FlowPauseView[];
}

/** One replayable step of a flow, or a hand-off to whoever runs it (the agent, or you from the panel). */
export type FlowStep = { tool: string; args: Record<string, unknown>; say: string } | { hand: string };

export interface Flow {
  name: string;
  description?: string;
  /** origin the flow belongs to, e.g. https://shop.example */
  site: string;
  /** where the recording began: a run on another page goes here first */
  start?: string;
  steps: FlowStep[];
  /** {{placeholders}} a run needs */
  vars: string[];
  by: "agent" | "you";
  created: number;
  updated: number;
  runs: number;
  fails: number;
  lastRun?: number;
  lastOk?: boolean;
}

export interface FlowRecordingView {
  tabId: number;
  by: "agent" | "you";
  name?: string;
  says: string[];
}

export interface FlowPauseView {
  run: string;
  flow: string;
  tabId: number;
  step: number;
  of: number;
  say: string;
  /** the run stopped on a failing step, not a hand-off */
  failed?: string;
  /** started from the panel: the user can continue it there */
  mine: boolean;
}

export interface NetEntry {
  id: string;
  tabId: number;
  url: string;
  method: string;
  type: string;
  status?: number;
  statusText?: string;
  mimeType?: string;
  started: number;
  ended?: number;
  size?: number;
  failed?: string;
  fromCache?: boolean;
  requestHeaders?: Record<string, string>;
  responseHeaders?: Record<string, string>;
  postData?: string;
  body?: string;
  bodyBase64?: boolean;
  mocked?: string;
  source: "webRequest" | "cdp";
}

export interface ConsoleEntry {
  level: string;
  text: string;
  at: number;
  stack?: string;
  url?: string;
}

/** panel → SW */
export type PanelRequest =
  | { cmd: "pause" }
  | { cmd: "resume" }
  | { cmd: "takeover" }
  | { cmd: "handback" }
  | { cmd: "decide"; id: string; decision: ApprovalDecision }
  | { cmd: "settings"; patch: Partial<Settings> }
  | { cmd: "revokeGrant"; origin: string }
  | { cmd: "setDeep"; tabId: number; enable: boolean }
  | { cmd: "grantTab"; tabId: number; grant: boolean }
  | { cmd: "focusTab"; tabId: number }
  | { cmd: "closeTab"; tabId: number }
  | { cmd: "newTab"; url?: string }
  | { cmd: "reconnect" }
  | { cmd: "clearActivity" }
  | { cmd: "snapshot"; tabId?: number }
  | { cmd: "markdown"; tabId?: number }
  | { cmd: "pick"; tabId?: number }
  | { cmd: "console"; tabId?: number }
  | { cmd: "storage"; tabId?: number }
  | { cmd: "cookies"; tabId?: number }
  | { cmd: "net"; tabId?: number }
  | { cmd: "netCapture"; tabId?: number; enable: boolean }
  | { cmd: "netClear"; tabId?: number }
  | { cmd: "shots" }
  | { cmd: "deleteShot"; id: string }
  | { cmd: "tourSeen" }
  | { cmd: "toggleOverlay" }
  | { cmd: "activityExport" }
  | { cmd: "memorySites" }
  | { cmd: "memoryMap"; tabId?: number; site?: string }
  | { cmd: "memoryForget"; site?: string }
  | { cmd: "secrets" }
  | { cmd: "secretSave"; name: string; value?: string; sites: string[]; note?: string }
  | { cmd: "secretDelete"; name: string }
  | { cmd: "watchStop"; id?: string }
  | { cmd: "updateCheck" }
  | { cmd: "reloadExtension" }
  | { cmd: "reviewerTest" }
  | { cmd: "flows" }
  | { cmd: "flowRun"; name: string; tabId?: number }
  | { cmd: "flowResume"; run: string; skip?: boolean }
  | { cmd: "flowCancel"; run: string }
  | { cmd: "flowRecord"; tabId: number }
  | { cmd: "flowHand"; say: string }
  | { cmd: "flowRecordStop"; name?: string; description?: string }
  | { cmd: "flowDelete"; name: string }
  | { cmd: "chatCall"; id: string; tool: string; args: Record<string, unknown> }
  | { cmd: "chatCancel"; id: string };

/** What each panel command answers. Both ends are checked against this map. */
export interface PanelResponses {
  pause: null;
  resume: null;
  takeover: null;
  handback: null;
  decide: boolean;
  settings: Settings;
  revokeGrant: null;
  setDeep: null;
  grantTab: null;
  focusTab: null;
  closeTab: null;
  newTab: number | null;
  reconnect: null;
  clearActivity: null;
  snapshot: string;
  markdown: string;
  pick: PickResult | null;
  console: ConsoleEntry[];
  storage: StorageDump;
  cookies: chrome.cookies.Cookie[];
  net: NetEntry[];
  netCapture: null;
  netClear: null;
  shots: Shot[];
  deleteShot: null;
  tourSeen: null;
  toggleOverlay: boolean;
  activityExport: Activity[];
  memorySites: MemorySite[];
  memoryMap: SiteMap | null;
  memoryForget: number;
  secrets: SecretInfo[];
  secretSave: SecretInfo[];
  secretDelete: SecretInfo[];
  watchStop: number;
  updateCheck: UpdateInfo;
  reloadExtension: null;
  reviewerTest: { ok: boolean; verdict?: string; reason?: string; ms?: number; error?: string };
  flows: Flow[];
  flowRun: string;
  flowResume: string;
  flowCancel: null;
  flowRecord: null;
  flowHand: null;
  flowRecordStop: Flow | null;
  flowDelete: Flow[];
  chatCall: ChatCallResult;
  chatCancel: null;
}

/** One tool call from the built-in assistant: the text the model reads, and any picture. */
export interface ChatCallResult {
  ok: boolean;
  text: string;
  images?: { data: string; mimeType: string }[];
}

export type PanelCmd = PanelRequest["cmd"];
export type PanelRequestOf<K extends PanelCmd> = Extract<PanelRequest, { cmd: K }>;

export interface PickResult {
  ref: string;
  selector: string;
  name: string;
}

export interface StorageDump {
  local: Record<string, string>;
  session: Record<string, string>;
}

export type PanelEvent =
  | { type: "init"; state: PanelState; activity: Activity[] }
  | { type: "state"; state: PanelState }
  | { type: "activity"; entry: Activity }
  | { type: "activityClear" }
  | { type: "net"; tabId: number; entry: NetEntry }
  | { type: "shot"; shot: Shot }
  | { type: "res"; id: number; ok: boolean; data?: unknown; error?: string };

export interface PanelMessage {
  type: "req";
  id: number;
  req: PanelRequest;
}

/** SW ↔ content script */
export interface ContentRequest {
  helm: 1;
  op: string;
  args?: unknown;
}
export type ContentResponse = { ok: true; data: unknown } | { ok: false; error: HelmErrorShape };

/** content (overlay) → SW */
export type UiMessage =
  | { helmUi: 1; action: "stop" }
  | { helmUi: 1; action: "resume" }
  | { helmUi: 1; action: "speed"; speed: DemoSpeed }
  | { helmUi: 1; action: "decide"; id: string; decision: ApprovalDecision };

export interface OverlayState {
  enabled: boolean;
  mode: Mode;
  speed: DemoSpeed;
  owned: boolean;
  paused: boolean;
  takeover: boolean;
  agent: string;
  approval?: { id: string; kind: ApprovalKind; reason?: string; agent?: string };
}
