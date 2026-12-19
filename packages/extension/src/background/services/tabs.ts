import { HelmError } from "@helm/shared";
import type { DialogPolicy, OverlayState } from "../../common/types.ts";
import { DEFAULT_AGENT, OVERLAY_DEBOUNCE_MS } from "../core/config.ts";
import { onTopCommit } from "../core/documents.ts";
import { store } from "../core/store.ts";
import { dropApprovalsForTab } from "./approvals.ts";
import { detach, isAttached } from "./cdp.ts";
import { bumpNav, isScriptable, notifyLoaded } from "./page.ts";

// ───────── ownership & default tab ─────────

export function lastUsedTab(): number | undefined {
  let best: number | undefined;
  let bestAt = -1;
  for (const [id, m] of store.tabs) {
    if (!(m.owned || m.grantOnce)) continue;
    if (m.lastUsed > bestAt) {
      best = id;
      bestAt = m.lastUsed;
    }
  }
  return best;
}

export async function defaultTab(): Promise<number> {
  const id = lastUsedTab();
  if (id !== undefined) {
    try {
      await chrome.tabs.get(id);
      return id;
    } catch {
      store.tabs.delete(id);
      return defaultTab();
    }
  }
  // fall back to an active tab on a site the user granted permanently
  const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (active?.id !== undefined && store.isGranted(active.id, active.url)) return active.id;
  throw new HelmError("NO_TAB", "There is no Helm tab yet.");
}

export async function addToHelmGroup(tabId: number, windowId: number): Promise<void> {
  if (!chrome.tabGroups) return;
  try {
    const groups = await chrome.tabGroups.query({ windowId, title: "Helm" });
    const existing = groups[0];
    if (existing) {
      await chrome.tabs.group({ tabIds: [tabId], groupId: existing.id });
    } else {
      const groupId = await chrome.tabs.group({ tabIds: [tabId], createProperties: { windowId } });
      await chrome.tabGroups.update(groupId, { title: "Helm", color: "cyan", collapsed: false });
    }
  } catch {
    /* groups unsupported or tab in a non-normal window */
  }
}

// ───────── page hooks (MAIN world): console capture, dialog policy, pending work ─────────

/** Runs in the page's MAIN world. Must be self-contained. */
export function installHooks(cfg: { policy: DialogPolicy; promptText?: string }): void {
  const K = Symbol.for("helm.hooks");
  type HookState = {
    cfg: { policy: string; promptText?: string };
    /** when the content script last started an agent action on this page */
    agentAt: number;
    logs: { level: string; text: string; at: number; stack?: string; url?: string }[];
    dialogs: { type: string; message: string; at: number; handled: string }[];
  };
  const w = window as unknown as Record<symbol, HookState> & Window & typeof globalThis;
  if (w[K]) {
    w[K].cfg = cfg;
    return;
  }
  const state: HookState = { cfg, agentAt: 0, logs: [], dialogs: [] };
  // Dialogs are answered for the agent only while it is acting (see content/dialogs.ts markAgentActive);
  // a dialog the user triggers while browsing a granted site stays the user's.
  const AGENT_WINDOW_MS = 10_000;
  document.addEventListener("__helm_agent", (e) => {
    state.agentAt = Number((e as CustomEvent).detail) || Date.now();
  });
  const policy = () => (Date.now() - state.agentAt < AGENT_WINDOW_MS ? state.cfg.policy : "ask");
  Object.defineProperty(w, K, { value: state, configurable: false, enumerable: false, writable: false });
  const fmt = (v: unknown): string => {
    if (typeof v === "string") return v;
    if (v instanceof Error) return `${v.name}: ${v.message}`;
    if (v instanceof Node) return `<${(v as Element).tagName?.toLowerCase() ?? v.nodeName}>`;
    try {
      return JSON.stringify(v)?.slice(0, 500) ?? String(v);
    } catch {
      return String(v);
    }
  };
  const push = (level: string, args: unknown[], stack?: string, url?: string) => {
    state.logs.push({ level, text: args.map(fmt).join(" ").slice(0, 2000), at: Date.now(), stack, url });
    if (state.logs.length > 500) state.logs.splice(0, state.logs.length - 500);
  };
  const c = console as unknown as Record<string, (...a: unknown[]) => void>;
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    const orig = c[level];
    if (typeof orig !== "function") continue;
    c[level] = function (this: unknown, ...a: unknown[]) {
      try {
        push(level, a, level === "error" ? new Error().stack?.split("\n").slice(2, 7).join("\n") : undefined);
      } catch {
        /* never break the page */
      }
      return orig.apply(this, a);
    };
  }
  w.addEventListener(
    "error",
    (e: ErrorEvent) => push("error", [e.message], e.error?.stack ?? `${e.filename}:${e.lineno}:${e.colno}`, e.filename),
    true,
  );
  w.addEventListener("unhandledrejection", (e: PromiseRejectionEvent) =>
    push("error", [`Unhandled rejection: ${fmt(e.reason)}`], (e.reason as Error)?.stack),
  );
  const tell = (type: string, message: string) => {
    const handled = policy();
    state.dialogs.push({ type, message: String(message ?? "").slice(0, 500), at: Date.now(), handled });
    if (state.dialogs.length > 100) state.dialogs.shift();
    document.dispatchEvent(
      new CustomEvent("__helm_dialog", { detail: JSON.stringify({ type, message: String(message ?? "").slice(0, 300), handled }) }),
    );
  };
  const oa = w.alert.bind(w);
  const oc = w.confirm.bind(w);
  const op = w.prompt.bind(w);
  w.alert = (m?: unknown) => {
    tell("alert", String(m ?? ""));
    if (policy() === "ask") oa(m as string);
  };
  w.confirm = (m?: string) => {
    tell("confirm", String(m ?? ""));
    const p = policy();
    if (p === "ask") return oc(m);
    return p === "accept";
  };
  w.prompt = (m?: string, d?: string) => {
    tell("prompt", String(m ?? ""));
    const p = policy();
    if (p === "ask") return op(m, d);
    if (p === "dismiss") return null;
    return state.cfg.promptText ?? d ?? "";
  };
  w.addEventListener(
    "beforeunload",
    (e) => {
      if (policy() !== "ask") e.stopImmediatePropagation();
    },
    true,
  );

  // ── pending work, so actions can wait exactly as long as the page needs (content/wait.ts) ──
  // Counted: short one-shot timers (browsers hold them back up to a second in hidden tabs) and
  // requests in flight. Not counted: intervals, long timers, timer chains more than two deep
  // (polling and animation loops) and requests older than a few seconds (long polls, streams).
  const TIMER_MAX_MS = 400;
  const CHAIN_MAX = 2;
  const REQUEST_MAX_AGE_MS = 2500;
  // a counted timer is forgotten once it is overdue by more than a throttled tick, however it ended
  const TIMER_GRACE_MS = 1500;
  const timers = new Map<unknown, number>();
  const requests = new Set<{ at: number }>();
  let chain = 0;
  try {
    const st = w.setTimeout;
    const ct = w.clearTimeout;
    const ci = w.clearInterval;
    w.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
      if (typeof handler !== "function") return st.call(w, handler as unknown as () => void, delay, ...args);
      const level = chain + 1;
      const counted = (Number(delay) || 0) <= TIMER_MAX_MS && level <= CHAIN_MAX;
      const id: unknown = st.call(
        w,
        function (this: unknown) {
          timers.delete(id);
          const outer = chain;
          chain = level;
          try {
            return (handler as (...a: unknown[]) => unknown).apply(this, args);
          } finally {
            chain = outer;
          }
        },
        delay,
      );
      if (counted) timers.set(id, Date.now() + (Number(delay) || 0) + TIMER_GRACE_MS);
      return id;
    }) as typeof w.setTimeout;
    w.clearTimeout = ((id?: number) => {
      timers.delete(id);
      return ct.call(w, id);
    }) as typeof w.clearTimeout;
    // timeouts and intervals share one id pool, and pages do cancel a timeout with clearInterval
    w.clearInterval = ((id?: number) => {
      timers.delete(id);
      return ci.call(w, id);
    }) as typeof w.clearInterval;
    const track = () => {
      const rec = { at: Date.now() };
      requests.add(rec);
      return () => void requests.delete(rec);
    };
    const nativeFetch = w.fetch;
    if (typeof nativeFetch === "function")
      w.fetch = function (this: unknown, ...a: Parameters<typeof fetch>) {
        const done = track();
        // the page gets a promise that rejects exactly as before, so an unhandled failure is still reported
        return nativeFetch.apply(this === undefined ? w : this, a).then(
          (res) => {
            done();
            return res;
          },
          (err) => {
            done();
            throw err;
          },
        );
      } as typeof fetch;
    const send = w.XMLHttpRequest?.prototype.send;
    if (send)
      w.XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, ...a: Parameters<XMLHttpRequest["send"]>) {
        const done = track();
        this.addEventListener("loadend", done, { once: true });
        try {
          return send.apply(this, a);
        } catch (e) {
          done();
          throw e;
        }
      };
  } catch {
    /* a page that froze these globals just gets the plain quiet-DOM wait */
  }
  document.addEventListener("__helm_busy?", () => {
    const now = Date.now();
    let t = 0;
    for (const [id, until] of timers) {
      if (now > until) timers.delete(id);
      else t++;
    }
    let n = 0;
    for (const r of requests) if (now - r.at < REQUEST_MAX_AGE_MS) n++;
    // "timers requests": a string, because objects do not cross from the page's world
    document.dispatchEvent(new CustomEvent("__helm_busy", { detail: `${t} ${n}` }));
  });
}

export async function injectHooks(tabId: number, frameIds?: number[]): Promise<void> {
  const m = store.peek(tabId);
  const policy = m?.dialogPolicy ?? store.settings.dialogPolicy;
  try {
    await chrome.scripting.executeScript({
      target: frameIds ? { tabId, frameIds } : { tabId, allFrames: true },
      world: "MAIN",
      injectImmediately: true,
      func: installHooks,
      args: [{ policy, promptText: m?.promptText }],
    });
  } catch {
    /* restricted page */
  }
}

// ───────── overlay ─────────

export function overlayState(tabId: number): OverlayState {
  const m = store.peek(tabId);
  const approval = [...store.approvals.values()].find((a) => a.tabId === tabId);
  return {
    enabled: store.settings.overlay,
    mode: store.settings.mode,
    speed: store.settings.demoSpeed,
    owned: Boolean(m?.owned || m?.grantOnce),
    paused: store.paused,
    takeover: store.takeover,
    agent: m?.lease?.agent ?? m?.agent ?? DEFAULT_AGENT,
    approval: approval ? { id: approval.id, kind: approval.kind, reason: approval.reason, agent: approval.agent } : undefined,
  };
}

/** Overlay state last delivered to each tab's page, so unchanged state is not re-sent on every store change. */
const delivered = new Map<number, string>();

export async function pushOverlay(tabId: number, inject = false): Promise<void> {
  const st = overlayState(tabId);
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || !isScriptable(tab.url)) return;
  if (!st.owned && store.isGranted(tabId, tab.url)) st.owned = true;
  const key = JSON.stringify(st);
  if (!inject && delivered.get(tabId) === key) return;
  const message = { helm: 1, op: "overlay", args: st };
  if (!st.owned && !st.approval) {
    // tell an already-injected script to hide; never inject just to hide
    if (
      await chrome.tabs.sendMessage(tabId, message, { frameId: 0 }).then(
        () => true,
        () => false,
      )
    )
      delivered.set(tabId, key);
    return;
  }
  try {
    await chrome.tabs.sendMessage(tabId, message, { frameId: 0 });
    delivered.set(tabId, key);
  } catch {
    if (!inject && !st.approval) return;
    try {
      await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ["content.js"] });
      await chrome.tabs.sendMessage(tabId, message, { frameId: 0 });
      delivered.set(tabId, key);
    } catch {
      /* page not scriptable */
    }
  }
}

let overlayTimer: ReturnType<typeof setTimeout> | null = null;
export function syncOverlays(): void {
  if (overlayTimer) return;
  overlayTimer = setTimeout(async () => {
    overlayTimer = null;
    const ids = new Set<number>();
    for (const [id, m] of store.tabs) if (m.owned || m.grantOnce) ids.add(id);
    for (const a of store.approvals.values()) ids.add(a.tabId);
    for (const t of await chrome.tabs.query({}).catch(() => [])) {
      if (t.id !== undefined && store.isSiteGranted(t.url)) ids.add(t.id);
    }
    await Promise.all([...ids].map((id) => pushOverlay(id)));
  }, OVERLAY_DEBOUNCE_MS);
}

// ───────── lifecycle listeners ─────────

/** Drop everything Helm knew about a closed tab (registered with core/lifecycle). */
export function forgetTabState(tabId: number): void {
  delivered.delete(tabId);
  dropApprovalsForTab(tabId);
  if (isAttached(tabId)) void detach(tabId);
  store.tabs.delete(tabId);
  store.lastSnapshot.delete(tabId);
  store.changed();
}

export function initTabListeners(): void {
  chrome.tabs.onUpdated.addListener((tabId, info) => {
    if (info.status === "complete") notifyLoaded(tabId);
    if (info.title || info.favIconUrl || info.url || info.status || info.pinned !== undefined || info.mutedInfo) store.changed();
  });
  chrome.tabs.onActivated.addListener(() => store.changed());
  chrome.tabs.onReplaced?.addListener((added, removed) => {
    const m = store.tabs.get(removed);
    if (m) {
      store.tabs.set(added, m);
      store.tabs.delete(removed);
      store.changed();
    }
  });
  chrome.windows.onFocusChanged.addListener(() => store.changed());

  chrome.webNavigation.onCommitted.addListener((d) => {
    if (d.frameId === 0) {
      bumpNav(d.tabId);
      // page state follows the document: a page back/forward restores keeps its id and its state
      onTopCommit(d.tabId, { documentId: d.documentId, url: d.url, backForward: d.transitionQualifiers?.includes("forward_back") });
      delivered.delete(d.tabId); // a new document has no overlay yet
    }
    const m = store.peek(d.tabId);
    if (m?.owned || m?.grantOnce || store.isSiteGranted(d.url)) {
      void injectHooks(d.tabId, [d.frameId]);
    }
  });
  chrome.webNavigation.onDOMContentLoaded.addListener((d) => {
    if (d.frameId !== 0) return;
    const m = store.peek(d.tabId);
    if (m?.owned || m?.grantOnce || store.isSiteGranted(d.url)) void pushOverlay(d.tabId, true);
  });
  chrome.webNavigation.onCompleted.addListener((d) => {
    if (d.frameId === 0) notifyLoaded(d.tabId);
  });
}
