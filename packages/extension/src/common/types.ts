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

/** What the agent may do about one kind of thing: only after a yes, without asking, or not at all. */
export type Access = "ask" | "allow" | "never";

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
  /** where the agent's tabs open: the user's window, or one of their own */
  agentWindow: "shared" | "own";
  /** tab groups: none, one called Helm, or one per agent */
  tabGroups: "off" | "one" | "agent";
  /** close tabs the agent opened (and give back tabs it took over) after this many minutes without use; 0: never */
  tabIdleMin: number;
  /** most tabs one agent may have open; 0: no limit */
  tabLimit: number;
  /** taking over a tab the user opened */
  claimTabs: Access;
  /** closing a tab the user opened */
  closeMyTabs: Access;
  /** files the agent saves, or a page saves because of what the agent did */
  downloads: Access;
  /** folder inside the browser's download folder for those files; "": the download folder itself */
  downloadFolder: string;
  /** files from this computer the agent attaches to a page */
  uploads: Access;
  /** sites (host patterns) where the agent may look and not change anything */
  readOnlySites: string[];
  /** newer versions of Helm. off: only when asked. notify: look for them. auto: also install and load them */
  updates: "off" | "notify" | "auto";
  /** which defaults the stored settings were made with (core/store.ts migrateSettings) */
  rev: number;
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
  agentWindow: "shared",
  tabGroups: "agent",
  tabIdleMin: 30,
  tabLimit: 20,
  claimTabs: "ask",
  closeMyTabs: "ask",
  downloads: "allow",
  downloadFolder: "",
  uploads: "allow",
  readOnlySites: [],
  updates: "auto",
  rev: 1,
};

/** The assistant's chat, in session storage: an automatic update does not throw away one that is in use. */
export const CHAT_KEY = "assistantChat";

/** Longest single wait the worker times for a hidden page (content/wait.ts sleep). */
export const TICK_MAX_MS = 5_000;

/**
 * How long after its document was parsed a page may go on loading files before Helm stops waiting for
 * them. A stalled image, font or tracker keeps a page "loading" for minutes while it is already usable.
 */
export const LOAD_GRACE_MS = 2_000;
/** The same for a page that has all its scripts and styles and only waits for pictures, fonts or frames. */
export const CODE_GRACE_MS = 400;

export type ConnStatus = "connecting" | "connected" | "disconnected";

export interface ConnState {
  status: ConnStatus;
  port: number;
  latency?: number;
  serverVersion?: string;
  lastError?: string;
  /** a bridge is running but does not accept this browser: lastError says what the user has to do */
  refused?: boolean;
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
  /** a newer build is already in the extension's folder */
  ready?: boolean;
}

/** One remembered site, as the panel lists it. */
export interface MemorySite {
  site: string;
  at: number;
  pages: number;
  steps: number;
  notes: number;
}

export type ApprovalKind = "claim" | "deep" | "risky" | "sensitive" | "guard" | "close" | "download" | "upload";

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

/** hour: the site for one hour, only for taking over a tab */
export type ApprovalDecision = "once" | "hour" | "always" | "deny";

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
  /** the user pinned it open: Helm does not close it for lack of use */
  keep?: boolean;
}

/** A tab Helm closed, so the user can have it back and the agent can be told where it went. */
export interface ClosedTab {
  id: string;
  tabId: number;
  title: string;
  url: string;
  favIconUrl?: string;
  agent?: string;
  at: number;
  /** the agent closed it, the user did from the panel, or Helm did because nothing used it */
  why: "agent" | "user" | "idle";
}

/** A file that came from something an agent did. */
export interface DownloadView {
  id: number;
  name: string;
  /** full path, once the browser chose it */
  path?: string;
  /** host it came from */
  from: string;
  /** asking: waits for the user's yes. held: the browser itself holds it as possibly harmful. */
  state: "running" | "asking" | "held" | "done" | "failed" | "cancelled";
  bytes: number;
  total?: number;
  at: number;
  agent: string;
  session?: string;
  tabId?: number;
  error?: string;
  /** a browser_download call already returned it, so the next wait is for another one */
  told?: boolean;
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

/** What the panel shows about newer versions of Helm. */
export interface UpdateState {
  /** a published version newer than this one */
  latest?: string;
  url?: string;
  /** a newer build is in the extension's folder: a reload loads it */
  ready?: boolean;
  installing?: boolean;
  /** why the last install did not work */
  note?: string;
}

export interface PanelState {
  update: UpdateState;
  version: string;
  browser: string;
  /** false where the browser has no debugger API (Firefox): the panel then offers no deep mode */
  deepSupported: boolean;
  conn: ConnState;
  paused: boolean;
  takeover: boolean;
  tabs: TabView[];
  closedTabs: ClosedTab[];
  downloads: DownloadView[];
  approvals: Approval[];
  running: Running[];
  task: TaskInfo | null;
  settings: Settings;
  grants: string[];
  /** sites allowed for a while, and until when */
  hourGrants: { origin: string; until: number }[];
  tourSeen: boolean;
  netCapture: number[];
  watches: WatchView[];
  flowRecording: FlowRecordingView | null;
  flowPaused: FlowPauseView[];
}

/** One replayable step of a flow, or a hand-off to whoever runs it (the agent, or you from the panel). */
export type FlowStep =
  | {
      tool: string;
      args: Record<string, unknown>;
      say: string;
      /** passed over when its target is not there (a banner that only shows sometimes) */
      optional?: boolean;
      /** which of the flow's tabs it runs in: 0 or none is the first, 1 the first one a step opened */
      tab?: number;
    }
  | { hand: string };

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
  /** no more steps fit */
  full?: boolean;
  /** what was done but cannot be replayed */
  lost?: string[];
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
  | { cmd: "keepTab"; tabId: number; keep: boolean }
  | { cmd: "closeAgentTabs"; agent?: string }
  | { cmd: "reopenTab"; id: string }
  | { cmd: "showDownload"; id: number }
  | { cmd: "cancelDownload"; id: number }
  | { cmd: "clearDownloads" }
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
  | {
      cmd: "memoryEdit";
      site: string;
      page: string;
      remove?: boolean;
      dropStep?: { act: string; role: string; name: string };
      dropNote?: string;
      addNote?: string;
    }
  | { cmd: "secrets" }
  | { cmd: "secretSave"; name: string; value?: string; sites: string[]; note?: string }
  | { cmd: "secretDelete"; name: string }
  | { cmd: "watchStop"; id?: string }
  | { cmd: "updateCheck" }
  | { cmd: "updateInstall" }
  | { cmd: "reloadExtension" }
  | { cmd: "reviewerTest" }
  | { cmd: "flows" }
  | { cmd: "flowRun"; name: string; tabId?: number; vars?: Record<string, string> }
  | { cmd: "flowResume"; run: string; skip?: boolean }
  | { cmd: "flowCancel"; run: string }
  | { cmd: "flowRecord"; tabId: number }
  | { cmd: "flowHand"; say: string }
  | { cmd: "flowUndo" }
  | { cmd: "flowEdit"; name: string; rename?: string; description?: string; removeStep?: number; optional?: number }
  /** keep: false throws the recording away */
  | { cmd: "flowRecordStop"; name?: string; description?: string; keep?: boolean }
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
  keepTab: null;
  closeAgentTabs: number;
  reopenTab: null;
  showDownload: null;
  cancelDownload: null;
  clearDownloads: null;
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
  /** the map of the tab's site, and which of its pages the tab is on */
  memoryMap: { map: SiteMap; here: string } | null;
  memoryEdit: null;
  memoryForget: number;
  secrets: SecretInfo[];
  secretSave: SecretInfo[];
  secretDelete: SecretInfo[];
  watchStop: number;
  updateCheck: UpdateInfo;
  updateInstall: { text: string; ready: boolean };
  reloadExtension: null;
  reviewerTest: { ok: boolean; verdict?: string; reason?: string; ms?: number; error?: string };
  flows: Flow[];
  flowRun: string;
  flowResume: string;
  flowCancel: null;
  flowRecord: null;
  flowHand: null;
  flowUndo: null;
  flowEdit: Flow[];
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
