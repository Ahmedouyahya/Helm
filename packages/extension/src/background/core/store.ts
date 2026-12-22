import { ACTIVITY_CAP, DEFAULT_SENSITIVE_SITES, hostMatches, VERSION } from "@helm/shared";
import { isExtensionPage } from "../../common/scriptable.ts";
import {
  type Activity,
  type Approval,
  type ClosedTab,
  type ConnState,
  DEFAULT_SETTINGS,
  type DialogPolicy,
  type DownloadView,
  type FlowPauseView,
  type FlowRecordingView,
  type PanelEvent,
  type PanelState,
  type Running,
  type Settings,
  type Shot,
  type TabView,
  type TaskInfo,
  type UpdateState,
  type WatchView,
} from "../../common/types.ts";
import { browserInfo } from "./browser-info.ts";
import { sessionReady } from "./carry.ts";
import {
  PERSIST_DEBOUNCE_MS,
  PERSISTED_RESULT_CHARS,
  SHOTS_KEPT,
  SHOTS_PERSIST_BUDGET,
  SHOTS_PERSISTED,
  STATE_DEBOUNCE_MS,
  TASK_GAP_MS,
} from "./config.ts";
import { deepSupported } from "./firefox.ts";

export interface TabMeta {
  owned: boolean;
  /** granted for this tab ("Allow once") */
  grantOnce: boolean;
  deep: boolean;
  label?: string;
  agent?: string;
  lastUsed: number;
  /** when Helm got the tab, and when the user last had it in front of them: neither counts as unused */
  since?: number;
  seen?: number;
  /** the user wants it left open */
  keep?: boolean;
  lease?: { session: string; agent: string; at: number };
  dialogPolicy?: DialogPolicy;
  promptText?: string;
  /** sensitive hosts the user already approved for this tab */
  okHosts: string[];
  netCapture?: boolean;
  /** user handed control back: next result should say so */
  resumeNote?: boolean;
  /** the page (site + page key) the tab was on at the last call, so a visit is counted once per arrival */
  memoryPage?: string;
  /** pages whose site-memory hints the agent already got in this tab */
  memoryHinted?: string[];
}

interface Persisted {
  settings: Settings;
  grants: string[];
  /** apart from `grants`, so that no version of Helm reads one as permanent */
  hourGrants: [string, number][];
  paused: boolean;
  tourSeen: boolean;
}

class Store {
  settings: Settings = { ...DEFAULT_SETTINGS };
  grants = new Set<string>();
  /** sites allowed for an hour, and when that ends */
  hourGrants = new Map<string, number>();
  paused = false;
  takeover = false;
  tourSeen = false;
  tabs = new Map<number, TabMeta>();
  activity: Activity[] = [];
  approvals = new Map<string, Approval>();
  running = new Map<string, Running>();
  /** tabs Helm closed lately, newest first (services/agent-tabs.ts) */
  closedTabs: ClosedTab[] = [];
  /** files that came from agent work, newest first (services/downloads.ts) */
  downloads: DownloadView[] = [];
  task: TaskInfo | null = null;
  shots: Shot[] = [];
  /** Per tab: the last whole snapshot an agent session was given, the baseline for change-only results. */
  lastSnapshot = new Map<number, { session: string; text: string }>();
  /** pages being watched for the agent, as the panel shows them (kept current by services/watch.ts) */
  watches: WatchView[] = [];
  /** flow recording and paused runs, as the panel shows them (kept current by services/flows.ts) */
  flowRecording: FlowRecordingView | null = null;
  flowPaused: FlowPauseView[] = [];
  /** tabs of every recording and paused run, also those a step opened */
  flowTabs = new Set<number>();
  /** a newer Helm, as the panel shows it (kept current by services/update.ts) */
  update: UpdateState = {};
  conn: ConnState = { status: "disconnected", port: DEFAULT_SETTINGS.port, everConnected: false, since: Date.now() };
  browser = "Chromium";
  panels = new Set<chrome.runtime.Port>();
  /** when the user last did something in an open panel */
  panelAt = 0;
  readonly ready: Promise<void>;
  private stateTimer: ReturnType<typeof setTimeout> | null = null;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<() => void>();

  constructor() {
    this.ready = this.load();
  }

  /** False until settings were read back: never write defaults over settings we failed to read. */
  private localLoaded = false;
  /** what is in storage already, so unchanged parts are not written again */
  private savedLocal = "";
  private savedShots = "";

  private async load(): Promise<void> {
    try {
      const local = (await chrome.storage.local.get(["settings", "grants", "hourGrants", "paused", "tourSeen"])) as Partial<Persisted>;
      this.localLoaded = true;
      this.settings = migrateSettings(local.settings);
      if (!local.settings) this.settings.sensitiveSites = [...DEFAULT_SENSITIVE_SITES];
      this.grants = new Set(local.grants ?? []);
      this.hourGrants = new Map((local.hourGrants ?? []).filter(([, until]) => until > Date.now()));
      this.paused = Boolean(local.paused);
      this.tourSeen = Boolean(local.tourSeen);
      await sessionReady;
      const session = (await chrome.storage.session.get([
        "tabs",
        "activity",
        "takeover",
        "shots",
        "everConnected",
        "closedTabs",
        "downloads",
      ])) as {
        tabs?: [number, TabMeta][];
        activity?: Activity[];
        takeover?: boolean;
        shots?: Shot[];
        everConnected?: boolean;
        closedTabs?: ClosedTab[];
        downloads?: DownloadView[];
      };
      const live = new Set((await chrome.tabs.query({})).map((t) => t.id));
      this.tabs = new Map((session.tabs ?? []).filter(([id]) => live.has(id)));
      // calls that were running when the worker died are finished now
      this.activity = (session.activity ?? []).map((a) =>
        a.status === "running" ? { ...a, status: "cancelled" as const, summary: `${a.summary} (interrupted)` } : a,
      );
      this.takeover = Boolean(session.takeover);
      this.shots = session.shots ?? [];
      this.closedTabs = session.closedTabs ?? [];
      this.downloads = session.downloads ?? [];
      this.conn.everConnected = Boolean(session.everConnected);
      // a test build waits for the harness to set a port, and never looks for updates by itself
      if (__HELM_E2E__ && !local.settings) Object.assign(this.settings, { port: 0, updates: "off" });
      this.conn.port = this.settings.port;
      this.browser = browserInfo().label;
    } catch (e) {
      console.warn("[helm] state load failed", e);
    }
  }

  meta(tabId: number): TabMeta {
    let m = this.tabs.get(tabId);
    if (!m) {
      m = { owned: false, grantOnce: false, deep: false, lastUsed: 0, okHosts: [] };
      this.tabs.set(tabId, m);
    }
    return m;
  }

  peek(tabId: number): TabMeta | undefined {
    return this.tabs.get(tabId);
  }

  isSiteGranted(url: string | undefined): boolean {
    const site = siteOf(url);
    return Boolean(site && (this.grants.has(site) || (this.hourGrants.get(site) ?? 0) > Date.now()));
  }

  /** Every site the user allowed as a whole, for good or for now. */
  grantedSites(): string[] {
    const now = Date.now();
    return [...this.grants, ...[...this.hourGrants].filter(([, until]) => until > now).map(([o]) => o)];
  }

  isGranted(tabId: number, url: string | undefined): boolean {
    const m = this.tabs.get(tabId);
    return Boolean(m?.owned || m?.grantOnce || this.isSiteGranted(url));
  }

  /** May Helm turn on deep mode here without asking? (auto deep everywhere, or "always" for this site) */
  deepAllowed(url: string | undefined): boolean {
    if (this.settings.autoDeep) return true;
    const site = siteOf(url);
    return Boolean(site && this.settings.deepSites.includes(site));
  }

  isSensitive(url: string | undefined): boolean {
    if (!this.settings.guardSensitive || !url) return false;
    try {
      const host = new URL(url).hostname;
      return this.settings.sensitiveSites.some((p) => hostMatches(host, p));
    } catch {
      return false;
    }
  }

  /** May the agent only look here? */
  isReadOnly(url: string | undefined): boolean {
    if (!this.settings.readOnlySites.length || !url) return false;
    try {
      const host = new URL(url).hostname;
      return this.settings.readOnlySites.some((p) => hostMatches(host, p));
    } catch {
      return false;
    }
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Something visible changed: push state to panels and overlays (debounced), persist. */
  changed(): void {
    if (!this.stateTimer)
      this.stateTimer = setTimeout(() => {
        this.stateTimer = null;
        void this.pushState();
        for (const l of this.listeners) l();
      }, STATE_DEBOUNCE_MS);
    this.schedulePersist();
  }

  private schedulePersist(): void {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      void this.persist();
    }, PERSIST_DEBOUNCE_MS);
  }

  /**
   * Write state in two independent parts: user settings and grants (local, survives restarts) and the
   * session view (tabs, activity, recent screenshots). A failure in one does not lose the other.
   */
  async persist(): Promise<void> {
    if (this.localLoaded) {
      try {
        const local: Persisted = {
          settings: this.settings,
          grants: [...this.grants],
          hourGrants: [...this.hourGrants],
          paused: this.paused,
          tourSeen: this.tourSeen,
        };
        // this part is on disk and seldom changes, while the rest changes several times per action
        const text = JSON.stringify(local);
        if (text !== this.savedLocal) {
          await chrome.storage.local.set(local);
          this.savedLocal = text;
        }
      } catch (e) {
        console.warn("[helm] could not save settings", e);
      }
    }
    try {
      await chrome.storage.session.set({
        tabs: [...this.tabs.entries()],
        activity: this.activity.map((a) => ({ ...a, result: a.result?.slice(0, PERSISTED_RESULT_CHARS) })),
        takeover: this.takeover,
        everConnected: this.conn.everConnected,
        closedTabs: this.closedTabs,
        downloads: this.downloads,
      });
      // up to megabytes of pictures: written only when there is a new one
      const ids = this.shots.map((s) => s.id).join();
      if (ids !== this.savedShots) {
        await chrome.storage.session.set({ shots: shotsWithin(this.shots.slice(-SHOTS_PERSISTED), SHOTS_PERSIST_BUDGET) });
        this.savedShots = ids;
      }
    } catch (e) {
      console.warn("[helm] could not save session state", e);
    }
  }

  // ───────── running calls ─────────

  /** Create or update the live entry of a running call (shown in the panel header). */
  setRunning(id: string, patch: Partial<Running>): void {
    const r = this.running.get(id);
    if (r) Object.assign(r, patch);
    else if (patch.tool && patch.summary !== undefined && patch.started !== undefined)
      this.running.set(id, { id, tool: patch.tool, summary: patch.summary, started: patch.started, ...patch });
    this.changed();
  }

  clearRunning(id: string): void {
    if (this.running.delete(id)) this.changed();
  }

  // ───────── activity ─────────

  /** `counts`: false for something Helm did by itself, which is not a step of the agent's task. */
  addActivity(a: Activity, counts = true): void {
    this.activity.push(a);
    if (this.activity.length > ACTIVITY_CAP) this.activity.splice(0, this.activity.length - ACTIVITY_CAP);
    const now = Date.now();
    if (!a.parent && counts) {
      if (!this.task || now - this.task.lastAt > TASK_GAP_MS) this.task = { started: now, steps: 0, lastAt: now };
      this.task.steps++;
      this.task.lastAt = now;
    }
    this.emit({ type: "activity", entry: a });
    this.schedulePersist();
  }

  updateActivity(id: string, patch: Partial<Activity>): void {
    const a = this.activity.find((x) => x.id === id);
    if (!a) return;
    Object.assign(a, patch);
    if (this.task) this.task.lastAt = Date.now();
    this.emit({ type: "activity", entry: a });
    this.schedulePersist();
  }

  clearActivity(): void {
    this.activity = [];
    this.task = null;
    this.emit({ type: "activityClear" });
    this.changed();
  }

  addShot(s: Shot): void {
    this.shots.push(s);
    if (this.shots.length > SHOTS_KEPT) this.shots.splice(0, this.shots.length - SHOTS_KEPT);
    this.emit({ type: "shot", shot: s });
    this.schedulePersist();
  }

  // ───────── panel broadcast ─────────

  emit(ev: PanelEvent): void {
    for (const p of this.panels) {
      try {
        p.postMessage(ev);
      } catch {
        this.panels.delete(p);
      }
    }
  }

  async pushState(): Promise<void> {
    if (!this.panels.size) return;
    this.emit({ type: "state", state: await this.buildState() });
  }

  async buildState(): Promise<PanelState> {
    let tabs: chrome.tabs.Tab[] = [];
    try {
      tabs = await chrome.tabs.query({});
    } catch {
      /* ignore */
    }
    let focusedWindow: number | undefined;
    try {
      focusedWindow = (await chrome.windows.getLastFocused()).id;
    } catch {
      /* ignore */
    }
    const views: TabView[] = [];
    for (const t of tabs) {
      if (t.id === undefined || t.id < 0) continue;
      const m = this.tabs.get(t.id);
      const granted = this.isGranted(t.id, t.url);
      // show every Helm tab, plus the tabs of the focused window so the user can grant them
      if (!granted && !m?.deep && t.windowId !== focusedWindow) continue;
      if (!granted && isExtensionPage(t.url)) continue;
      views.push({
        id: t.id,
        windowId: t.windowId,
        title: t.title || t.url || "Untitled",
        url: t.url ?? "",
        favIconUrl: t.favIconUrl,
        active: Boolean(t.active),
        owned: Boolean(m?.owned),
        granted,
        deep: Boolean(m?.deep),
        label: m?.label,
        agent: m?.lease?.agent ?? m?.agent,
        pinned: t.pinned,
        audible: t.audible,
        muted: t.mutedInfo?.muted,
        keep: m?.keep,
      });
    }
    return {
      version: VERSION,
      browser: this.browser,
      deepSupported: deepSupported(),
      conn: { ...this.conn },
      paused: this.paused,
      takeover: this.takeover,
      tabs: views,
      closedTabs: this.closedTabs,
      downloads: this.downloads,
      approvals: [...this.approvals.values()],
      running: [...this.running.values()],
      task: this.task,
      settings: this.settings,
      grants: [...this.grants],
      hourGrants: [...this.hourGrants].map(([origin, until]) => ({ origin, until })),
      tourSeen: this.tourSeen,
      netCapture: [...this.tabs.entries()].filter(([, m]) => m.netCapture).map(([id]) => id),
      watches: this.watches,
      flowRecording: this.flowRecording,
      flowPaused: this.flowPaused,
      update: this.update,
    };
  }
}

/**
 * Stored settings merged over the defaults. Settings from before the fast/demo modes had an input
 * pace and a click-indicator switch: "natural" pace becomes demo mode, and both old keys go. Until rev 1
 * updates were off by default and saved like that along with every other setting, so that "off" says nothing
 * about what the user wants: it becomes the new default once.
 */
export function migrateSettings(stored: Partial<Settings> | undefined): Settings {
  const { automation, pointer: _pointer, ...rest } = (stored ?? {}) as Partial<Settings> & { automation?: string; pointer?: boolean };
  if (rest.rev === undefined && rest.updates === "off") delete rest.updates;
  return { ...DEFAULT_SETTINGS, ...(automation === "natural" ? { mode: "demo" as const } : {}), ...rest, rev: DEFAULT_SETTINGS.rev };
}

/** The newest screenshots whose data URLs fit in `budget` characters (session storage is 10 MB in total). */
export function shotsWithin(shots: Shot[], budget: number): Shot[] {
  const out: Shot[] = [];
  let used = 0;
  for (let i = shots.length - 1; i >= 0; i--) {
    const s = shots[i] as Shot;
    used += s.dataUrl.length;
    if (used > budget) break;
    out.unshift(s);
  }
  return out;
}

/**
 * The key for an "always for this site" decision: an http(s) origin, or null. file: and other
 * opaque URLs have no site of their own (every local file would share one), so they cannot be
 * granted permanently; they are granted per tab instead.
 */
export function siteOf(url: string | undefined): string | null {
  const o = originOf(url);
  return o?.startsWith("http://") || o?.startsWith("https://") ? o : null;
}

export function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:" && u.protocol !== "file:") return null;
    return u.origin === "null" ? `${u.protocol}//` : u.origin;
  } catch {
    return null;
  }
}

export const store = new Store();
