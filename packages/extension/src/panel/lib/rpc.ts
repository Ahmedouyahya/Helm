import type { PanelEvent, PanelRequest, PanelResponses, Settings } from "../../common/types.ts";
import { applyEvent, useStore } from "../store.ts";

/**
 * The panel's link to the service worker: one long-lived port, requests with ids and timeouts,
 * and a quick reconnect when the worker restarts (pending requests then fail at once).
 */

const REQUEST_TIMEOUT_MS = 20_000;
/** The element picker waits for the user; the worker gives up at 120 s. */
const PICK_TIMEOUT_MS = 125_000;
/** Commands that wait on the user or run tools: they get the long timeout. */
const LONG: ReadonlySet<string> = new Set(["pick", "flowRun", "flowResume", "chatCall"]);
const RECONNECT_MS = 250;

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

let port: chrome.runtime.Port | null = null;
let nextId = 1;
const pending = new Map<number, Pending>();

function settle(id: number): Pending | undefined {
  const p = pending.get(id);
  if (!p) return undefined;
  pending.delete(id);
  clearTimeout(p.timer);
  return p;
}

function onMessage(ev: PanelEvent): void {
  if (ev.type !== "res") return applyEvent(ev);
  const p = settle(ev.id);
  if (!p) return;
  if (ev.ok) p.resolve(ev.data);
  else p.reject(new Error(ev.error ?? "failed"));
}

export function link(connect: () => chrome.runtime.Port = () => chrome.runtime.connect({ name: "panel" })): void {
  try {
    port = connect();
  } catch {
    setTimeout(() => link(connect), RECONNECT_MS * 2);
    return;
  }
  port.onMessage.addListener(onMessage);
  port.onDisconnect.addListener(() => {
    port = null;
    useStore.setState({ linked: false });
    for (const id of [...pending.keys()]) settle(id)?.reject(new Error("Helm restarted"));
    // the service worker restarted; reconnect quickly
    setTimeout(() => link(connect), RECONNECT_MS);
  });
}

/** Send a command to the service worker; the result type follows from the command (PanelResponses). */
export function req<R extends PanelRequest>(r: R): Promise<PanelResponses[R["cmd"]]> {
  return new Promise((resolve, reject) => {
    if (!port) return reject(new Error("Helm is starting…"));
    const id = nextId++;
    const timer = setTimeout(() => settle(id)?.reject(new Error("Timed out")), LONG.has(r.cmd) ? PICK_TIMEOUT_MS : REQUEST_TIMEOUT_MS);
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
    port.postMessage({ type: "req", id, req: r });
  });
}

/** Requests still waiting for an answer (tests and diagnostics). */
export function pendingRequests(): number {
  return pending.size;
}

/** Change settings; a failure is shown as a toast instead of disappearing. */
export function setSettings(patch: Partial<Settings>): Promise<void> {
  return req({ cmd: "settings", patch }).then(
    () => undefined,
    (e: Error) => useStore.getState().toast(`Could not save settings: ${e.message}`, "error"),
  );
}
