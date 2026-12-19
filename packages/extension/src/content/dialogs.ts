/**
 * Dialogs the page showed while an action ran. The MAIN-world hook (background/services/tabs.ts
 * installHooks) reports each one with a "__helm_dialog" event. That event comes from the page's own
 * world, so a report is page content, not a fact: the worker presents it as such.
 */
export interface DialogReport {
  type: string;
  message: string;
  handled: string;
}

const MAX_KEPT = 50;
const reports: { seq: number; report: DialogReport }[] = [];
let seq = 0;

export function listenForDialogs(): void {
  document.addEventListener("__helm_dialog", (e) => {
    try {
      const d = JSON.parse(String((e as CustomEvent).detail)) as Partial<DialogReport>;
      if (typeof d.type !== "string") return;
      reports.push({
        seq: ++seq,
        report: { type: d.type.slice(0, 20), message: String(d.message ?? "").slice(0, 300), handled: String(d.handled ?? "") },
      });
      if (reports.length > MAX_KEPT) reports.shift();
    } catch {
      /* page noise */
    }
  });
}

/** Run an action and attach the dialogs that appeared while it ran. Counts by sequence number, so it keeps working after the buffer is full. */
export function withDialogs<A, R extends object>(fn: (a: A) => Promise<R>): (a: A) => Promise<R & { dialogs?: DialogReport[] }> {
  return async (a: A) => {
    const before = seq;
    const r = await fn(a);
    const fresh = reports.filter((x) => x.seq > before).map((x) => x.report);
    return fresh.length ? { ...r, dialogs: fresh } : r;
  };
}

/** Tell the MAIN-world hook an agent action is under way: it answers dialogs only while this is recent. */
export function markAgentActive(): void {
  document.dispatchEvent(new CustomEvent("__helm_agent", { detail: Date.now() }));
}
