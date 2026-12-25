/**
 * In-memory fake of the parts of the `chrome.*` extension API the background worker uses.
 * Install it with `installChrome()` before importing a background module; every test gets a fresh one.
 * It models state (tabs, storage, debugger sessions) closely enough to test logic, not Chrome itself.
 */

type Listener<A extends unknown[]> = (...args: A) => unknown;

export class FakeEvent<A extends unknown[] = unknown[]> {
  readonly listeners = new Set<Listener<A>>();
  addListener(fn: Listener<A>): void {
    this.listeners.add(fn);
  }
  removeListener(fn: Listener<A>): void {
    this.listeners.delete(fn);
  }
  hasListener(fn: Listener<A>): boolean {
    return this.listeners.has(fn);
  }
  dispatch(...args: A): void {
    for (const fn of [...this.listeners]) fn(...args);
  }
}

export interface FakeTab {
  id: number;
  windowId: number;
  index: number;
  url: string;
  title: string;
  status: "loading" | "complete";
  active: boolean;
  pinned: boolean;
  groupId: number;
  audible?: boolean;
  favIconUrl?: string;
  mutedInfo?: { muted: boolean };
}

export interface FakeGroup {
  id: number;
  title: string;
  windowId: number;
  color?: string;
}

export interface FakeDownload {
  id: number;
  url: string;
  finalUrl?: string;
  filename: string;
  referrer: string;
  state: "in_progress" | "complete" | "interrupted";
  danger: string;
  error?: string;
  bytesReceived: number;
  totalBytes: number;
  fileSize: number;
  startTime: string;
  byExtensionId?: string;
}

class FakeStorageArea {
  data: Record<string, unknown> = {};
  /** set to make the next get/set reject (quota, corruption) */
  failNext: "get" | "set" | null = null;
  async get(keys?: string | string[] | null): Promise<Record<string, unknown>> {
    if (this.failNext === "get") {
      this.failNext = null;
      throw new Error("storage get failed");
    }
    const list = keys == null ? Object.keys(this.data) : Array.isArray(keys) ? keys : [keys];
    const out: Record<string, unknown> = {};
    for (const k of list) if (k in this.data) out[k] = structuredClone(this.data[k]);
    return out;
  }
  async set(items: Record<string, unknown>): Promise<void> {
    if (this.failNext === "set") {
      this.failNext = null;
      throw new Error("QUOTA_BYTES quota exceeded");
    }
    for (const [k, v] of Object.entries(items)) this.data[k] = structuredClone(v);
  }
  async remove(keys: string | string[]): Promise<void> {
    for (const k of Array.isArray(keys) ? keys : [keys]) delete this.data[k];
  }
  async clear(): Promise<void> {
    this.data = {};
  }
}

export type MessageResponder = (tabId: number, msg: unknown, opts?: { frameId?: number }) => unknown;

export function createChrome() {
  let nextTabId = 1;
  let nextGroupId = 1;
  const groups = new Map<number, FakeGroup>();
  const tabs = new Map<number, FakeTab>();
  const attached = new Set<number>();
  let responder: MessageResponder = () => {
    throw new Error("Could not establish connection. Receiving end does not exist.");
  };

  const ev = {
    tabsRemoved: new FakeEvent<[number, { windowId: number; isWindowClosing: boolean }]>(),
    tabsUpdated: new FakeEvent<[number, Partial<FakeTab>, FakeTab]>(),
    tabsCreated: new FakeEvent<[FakeTab]>(),
    tabsActivated: new FakeEvent<[{ tabId: number; windowId: number }]>(),
    debuggerDetach: new FakeEvent<[{ tabId?: number }, string]>(),
    debuggerEvent: new FakeEvent<[{ tabId?: number }, string, unknown]>(),
    runtimeMessage: new FakeEvent<[unknown, unknown, (r: unknown) => void]>(),
    runtimeConnect: new FakeEvent<[unknown]>(),
  };

  const getTabOrThrow = (id: number): FakeTab => {
    const t = tabs.get(id);
    if (!t) throw new Error(`No tab with id: ${id}.`);
    return t;
  };

  const chrome = {
    runtime: {
      id: "testextensionid",
      lastError: undefined as undefined | { message: string },
      onMessage: ev.runtimeMessage,
      onConnect: ev.runtimeConnect,
      onInstalled: new FakeEvent(),
      onStartup: new FakeEvent(),
      getURL: (p: string) => `chrome-extension://testextensionid/${p}`,
      async sendMessage(): Promise<unknown> {
        return undefined;
      },
      getContexts: async () => [],
    },
    tabs: {
      onRemoved: ev.tabsRemoved,
      onUpdated: ev.tabsUpdated,
      onCreated: ev.tabsCreated,
      onActivated: ev.tabsActivated,
      onReplaced: new FakeEvent(),
      async get(id: number): Promise<FakeTab> {
        return { ...getTabOrThrow(id) };
      },
      async query(q: { active?: boolean; windowId?: number; url?: string } = {}): Promise<FakeTab[]> {
        return [...tabs.values()]
          .filter((t) => (q.active === undefined || t.active === q.active) && (q.windowId === undefined || t.windowId === q.windowId))
          .map((t) => ({ ...t }));
      },
      async create(p: { url?: string; active?: boolean; windowId?: number } = {}): Promise<FakeTab> {
        const t = fake.addTab({ url: p.url ?? "about:blank", active: p.active ?? true, windowId: p.windowId ?? 1 });
        ev.tabsCreated.dispatch({ ...t });
        return { ...t };
      },
      async update(id: number, p: Partial<FakeTab>): Promise<FakeTab> {
        const t = getTabOrThrow(id);
        if (p.active) for (const o of tabs.values()) if (o.windowId === t.windowId) o.active = false;
        Object.assign(t, p);
        ev.tabsUpdated.dispatch(id, p, { ...t });
        return { ...t };
      },
      async remove(ids: number | number[]): Promise<void> {
        for (const id of Array.isArray(ids) ? ids : [ids]) fake.closeTab(id);
      },
      async sendMessage(tabId: number, msg: unknown, opts?: { frameId?: number }): Promise<unknown> {
        getTabOrThrow(tabId);
        return responder(tabId, msg, opts);
      },
      async group(p: { tabIds: number[]; groupId?: number; createProperties?: { windowId?: number } }): Promise<number> {
        const id = p.groupId ?? nextGroupId++;
        if (!groups.has(id)) groups.set(id, { id, title: "", windowId: p.createProperties?.windowId ?? 1 });
        for (const t of p.tabIds) getTabOrThrow(t).groupId = id;
        return id;
      },
      async ungroup(ids: number[]): Promise<void> {
        for (const t of ids) getTabOrThrow(t).groupId = -1;
      },
      async move(id: number): Promise<FakeTab> {
        return { ...getTabOrThrow(id) };
      },
      async duplicate(id: number): Promise<FakeTab> {
        const t = getTabOrThrow(id);
        return { ...fake.addTab({ url: t.url, windowId: t.windowId }) };
      },
      async goBack(): Promise<void> {},
      async goForward(): Promise<void> {},
      async reload(): Promise<void> {},
      async captureVisibleTab(): Promise<string> {
        return "data:image/png;base64,iVBORw0KGgo=";
      },
    },
    windows: {
      WINDOW_ID_CURRENT: -2,
      async getLastFocused(): Promise<{ id: number }> {
        return { id: 1 };
      },
      async update(): Promise<void> {},
      /** window ids that are pop-ups */
      popups: new Set<number>(),
      async get(id: number): Promise<{ id: number; focused: boolean; type: string }> {
        return { id, focused: chrome.windows.focused === id, type: chrome.windows.popups.has(id) ? "popup" : "normal" };
      },
      /** the window in front; 0 when the user is in another program */
      focused: 1,
      async create(p: { url?: string } = {}): Promise<{ id: number; tabs: FakeTab[] }> {
        const id = Math.max(1, ...[...tabs.values()].map((t) => t.windowId)) + 1;
        return { id, tabs: [{ ...fake.addTab({ url: p.url ?? "about:blank", windowId: id, active: true }) }] };
      },
      async getAll(): Promise<{ id: number; type: string; focused: boolean; incognito: boolean; tabs: FakeTab[] }[]> {
        const ids = new Set([1, ...[...tabs.values()].map((t) => t.windowId)]);
        return [...ids].map((id) => ({
          id,
          type: chrome.windows.popups.has(id) ? "popup" : "normal",
          focused: chrome.windows.focused === id,
          incognito: false,
          tabs: [...tabs.values()].filter((t) => t.windowId === id).map((t) => ({ ...t })),
        }));
      },
      onFocusChanged: new FakeEvent(),
      onRemoved: new FakeEvent(),
    },
    tabGroups: {
      async update(id: number, p: { title?: string; color?: string }): Promise<void> {
        Object.assign(groups.get(id) ?? {}, p);
      },
      async query(q: { windowId?: number; title?: string } = {}): Promise<FakeGroup[]> {
        return [...groups.values()].filter(
          (g) => (q.windowId === undefined || g.windowId === q.windowId) && (q.title === undefined || g.title === q.title),
        );
      },
    },
    storage: {
      local: new FakeStorageArea(),
      session: new FakeStorageArea(),
      onChanged: new FakeEvent(),
    },
    debugger: {
      onDetach: ev.debuggerDetach,
      onEvent: ev.debuggerEvent,
      /** CDP command handler; tests override to script responses */
      handler: (_tabId: number, _method: string, _params?: unknown): unknown => ({}),
      async attach(target: { tabId: number }): Promise<void> {
        if (attached.has(target.tabId)) throw new Error(`Another debugger is already attached to the tab with id: ${target.tabId}.`);
        getTabOrThrow(target.tabId);
        attached.add(target.tabId);
      },
      async detach(target: { tabId: number }): Promise<void> {
        if (!attached.delete(target.tabId)) throw new Error(`Debugger is not attached to the tab with id: ${target.tabId}.`);
      },
      async sendCommand(target: { tabId: number }, method: string, params?: unknown): Promise<unknown> {
        if (!attached.has(target.tabId)) throw new Error(`Debugger is not attached to the tab with id: ${target.tabId}.`);
        return chrome.debugger.handler(target.tabId, method, params);
      },
      async getTargets(): Promise<{ tabId?: number; attached: boolean }[]> {
        return [...attached].map((tabId) => ({ tabId, attached: true }));
      },
    },
    scripting: {
      injected: [] as { tabId: number; frameIds?: number[] }[],
      async executeScript(p: { target: { tabId: number; frameIds?: number[] } }): Promise<unknown[]> {
        chrome.scripting.injected.push({ tabId: p.target.tabId, frameIds: p.target.frameIds });
        return [];
      },
      async insertCSS(): Promise<void> {},
      async registerContentScripts(): Promise<void> {},
      async getRegisteredContentScripts(): Promise<unknown[]> {
        return [];
      },
      async unregisterContentScripts(): Promise<void> {},
    },
    webNavigation: {
      async getAllFrames(): Promise<unknown[]> {
        return [];
      },
      async getFrame(q: { tabId: number; frameId: number }): Promise<{ url?: string } | null> {
        return q.frameId === 0 ? { url: tabs.get(q.tabId)?.url } : null;
      },
      onCommitted: new FakeEvent(),
      onCompleted: new FakeEvent(),
      onHistoryStateUpdated: new FakeEvent(),
      onDOMContentLoaded: new FakeEvent(),
      onBeforeNavigate: new FakeEvent(),
      onErrorOccurred: new FakeEvent(),
      onCreatedNavigationTarget: new FakeEvent(),
    },
    webRequest: {
      onBeforeRequest: new FakeEvent(),
      onBeforeSendHeaders: new FakeEvent(),
      onSendHeaders: new FakeEvent(),
      onHeadersReceived: new FakeEvent(),
      onResponseStarted: new FakeEvent(),
      onCompleted: new FakeEvent(),
      onErrorOccurred: new FakeEvent(),
    },
    action: {
      badge: { text: "", color: "" },
      title: "",
      async setTitle(p: { title: string }): Promise<void> {
        chrome.action.title = p.title;
      },
      async setBadgeText(p: { text: string }): Promise<void> {
        chrome.action.badge.text = p.text;
      },
      async setBadgeBackgroundColor(p: { color: string }): Promise<void> {
        chrome.action.badge.color = p.color;
      },
    },
    alarms: { async create(): Promise<void> {}, onAlarm: new FakeEvent() },
    notifications: {
      created: [] as string[],
      async create(id: string): Promise<string> {
        chrome.notifications.created.push(id);
        return id;
      },
      async clear(): Promise<boolean> {
        return true;
      },
      onButtonClicked: new FakeEvent(),
      onClicked: new FakeEvent(),
      onClosed: new FakeEvent(),
    },
    cookies: {
      jar: [] as { name: string; value: string; domain: string; path: string }[],
      async getAll(): Promise<unknown[]> {
        return [...chrome.cookies.jar];
      },
      async set(c: { name: string; value: string; domain?: string; path?: string }): Promise<unknown> {
        chrome.cookies.jar.push({ name: c.name, value: c.value, domain: c.domain ?? "", path: c.path ?? "/" });
        return c;
      },
      async remove(): Promise<unknown> {
        return {};
      },
    },
    sidePanel: { async setPanelBehavior(): Promise<void> {}, async open(): Promise<void> {} },
    commands: { onCommand: new FakeEvent() },
    offscreen: {
      async createDocument(): Promise<void> {},
      async hasDocument(): Promise<boolean> {
        return false;
      },
    },
    downloads: {
      items: [] as FakeDownload[],
      /** what download() was asked for */
      asked: [] as { url: string; filename?: string }[],
      async download(p: { url: string; filename?: string }): Promise<number> {
        chrome.downloads.asked.push(p);
        const name = p.filename ?? p.url.split("/").pop();
        return fake.addDownload({ url: p.url, filename: `/home/u/Downloads/${name}`, byExtensionId: "testextensionid" }).id;
      },
      async search(q: { id?: number; startedAfter?: string } = {}): Promise<FakeDownload[]> {
        return chrome.downloads.items
          .filter((d) => (q.id === undefined || d.id === q.id) && (!q.startedAfter || d.startTime >= q.startedAfter))
          .reverse()
          .map((d) => ({ ...d }));
      },
      async pause(): Promise<void> {},
      async resume(): Promise<void> {},
      async cancel(id: number): Promise<void> {
        const d = chrome.downloads.items.find((x) => x.id === id);
        if (d?.state === "in_progress") Object.assign(d, { state: "interrupted", error: "USER_CANCELED" });
      },
      removed: [] as number[],
      async removeFile(id: number): Promise<void> {
        chrome.downloads.removed.push(id);
      },
      show(): void {},
      onCreated: new FakeEvent<[FakeDownload]>(),
      onChanged: new FakeEvent<[{ id: number }]>(),
      onDeterminingFilename: new FakeEvent<[FakeDownload, (s?: { filename: string }) => void]>(),
    },
    history: {
      async search(): Promise<unknown[]> {
        return [];
      },
    },
    sessions: {
      async getRecentlyClosed(): Promise<unknown[]> {
        return [];
      },
      async restore(): Promise<unknown> {
        return {};
      },
    },
    bookmarks: {
      async search(): Promise<unknown[]> {
        return [];
      },
    },
  };

  const fake = {
    chrome,
    groups,
    addDownload(p: Partial<FakeDownload> = {}): FakeDownload {
      const d: FakeDownload = {
        id: chrome.downloads.items.length + 1,
        url: "https://example.com/report.pdf",
        filename: "/home/u/Downloads/report.pdf",
        referrer: "",
        state: "complete",
        danger: "safe",
        bytesReceived: 2048,
        totalBytes: 2048,
        fileSize: 2048,
        startTime: new Date().toISOString(),
        ...p,
      };
      chrome.downloads.items.push(d);
      chrome.downloads.onCreated.dispatch({ ...d });
      return d;
    },
    ev,
    tabs,
    attached,
    addTab(p: Partial<FakeTab> = {}): FakeTab {
      const id = p.id ?? nextTabId++;
      nextTabId = Math.max(nextTabId, id + 1);
      const t: FakeTab = {
        id,
        windowId: 1,
        index: tabs.size,
        url: "https://example.com/",
        title: "Example",
        status: "complete",
        active: false,
        pinned: false,
        groupId: -1,
        ...p,
      };
      tabs.set(id, t);
      return t;
    },
    closeTab(id: number): void {
      const t = tabs.get(id);
      if (!t) throw new Error(`No tab with id: ${id}.`);
      tabs.delete(id);
      if (attached.delete(id)) ev.debuggerDetach.dispatch({ tabId: id }, "target_closed");
      ev.tabsRemoved.dispatch(id, { windowId: t.windowId, isWindowClosing: false });
    },
    /** Decide what content scripts answer; throw to simulate a missing receiver. */
    respond(fn: MessageResponder): void {
      responder = fn;
    },
  };
  return fake;
}

export type ChromeFake = ReturnType<typeof createChrome>;

/** Install a fresh fake on globalThis.chrome and return it. */
export function installChrome(): ChromeFake {
  const fake = createChrome();
  (globalThis as unknown as { chrome: unknown }).chrome = fake.chrome;
  return fake;
}
