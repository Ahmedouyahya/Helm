import type { ConsoleEntry } from "../../common/types.ts";

/** Console messages captured by the MAIN-world hooks (services/tabs.ts installHooks). */
export async function readHookLogs(tabId: number, clear: boolean): Promise<ConsoleEntry[]> {
  try {
    const [r] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      world: "MAIN",
      func: (doClear: boolean) => {
        const s = (window as unknown as Record<symbol, { logs: unknown[] } | undefined>)[Symbol.for("helm.hooks")];
        if (!s) return null;
        const out = JSON.stringify(s.logs);
        if (doClear) s.logs.length = 0;
        return out;
      },
      args: [clear],
    });
    if (!r?.result) return [];
    return JSON.parse(r.result as string) as ConsoleEntry[];
  } catch {
    return [];
  }
}

export async function consoleEntries(tabId: number): Promise<ConsoleEntry[]> {
  return readHookLogs(tabId, false);
}
