import { HelmError, type ResultFrame, type ToolResultData } from "@helm/shared";

interface Entry {
  tool: string;
  started: number;
  /** the link the call was sent on; a link that goes away fails exactly its own calls */
  link: object;
  timer: NodeJS.Timeout;
  onProgress?: (text: string) => void;
  resolve: (d: ToolResultData) => void;
  reject: (e: HelmError) => void;
}

export interface Settled {
  tool: string;
  ms: number;
}

/**
 * Calls this bridge sent and is waiting on. One place owns their timers, so every exit path
 * (result, timeout, link loss, shutdown) clears them exactly once.
 */
export class PendingCalls {
  private readonly calls = new Map<string, Entry>();

  get size(): number {
    return this.calls.size;
  }

  /** Register a call; `onTimeout` runs (after the entry is gone) when it outlives `timeoutMs`. */
  add(
    id: string,
    tool: string,
    link: object,
    timeoutMs: number,
    onTimeout: () => void,
    onProgress?: (text: string) => void,
  ): Promise<ToolResultData> {
    return new Promise<ToolResultData>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.calls.delete(id)) return;
        onTimeout();
        reject(new HelmError("TIMEOUT", `${tool} did not finish within ${Math.round(timeoutMs / 1000)} s.`));
      }, timeoutMs);
      this.calls.set(id, { tool, started: Date.now(), link, timer, onProgress, resolve, reject });
    });
  }

  /** The browser says what a call is doing now. */
  progress(id: string, text: string): void {
    this.calls.get(id)?.onProgress?.(text);
  }

  /** Settle a call from a result frame. Returns what settled, or null for an unknown id. */
  settle(frame: ResultFrame): Settled | null {
    const e = this.take(frame.id);
    if (!e) return null;
    if (frame.ok) e.resolve(frame.data);
    else e.reject(new HelmError(frame.error.code, frame.error.message, frame.error.hint));
    return { tool: e.tool, ms: Date.now() - e.started };
  }

  /** Fail one call (e.g. the send itself threw). */
  fail(id: string, error: HelmError): void {
    this.take(id)?.reject(error);
  }

  /** Fail every call sent on `link` (or all calls when link is omitted). */
  failAll(error: (tool: string) => HelmError, link?: object): number {
    let n = 0;
    for (const [id, e] of [...this.calls]) {
      if (link && e.link !== link) continue;
      this.take(id);
      e.reject(error(e.tool));
      n++;
    }
    return n;
  }

  private take(id: string): Entry | undefined {
    const e = this.calls.get(id);
    if (!e) return undefined;
    clearTimeout(e.timer);
    this.calls.delete(id);
    return e;
  }
}
