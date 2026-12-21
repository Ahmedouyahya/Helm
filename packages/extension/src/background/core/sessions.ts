import { sleep } from "./cancellation.ts";

/**
 * Which agent sessions are there, as the bridge tells it whenever that changes. A session is taken for gone only
 * when the bridge is sure, and only a moment later: when the process that holds the port ends, the bridges of the
 * other agents need a second to find each other again. With a bridge that does not tell, nobody is ever gone.
 */
const SETTLE_MS = 3_000;

/** The panel's own: they are there as long as Helm is, and no bridge knows of them. */
const BUILT_IN = new Set(["panel", "assistant"]);

let there: { ids: Set<string>; sure: boolean; since: number } | null = null;
const left = new Map<string, number>();

/** The bridge's list. `sure`: every bridge that shares it has said who it speaks for. */
export function sessionsThere(ids: string[], sure: boolean): void {
  const now = Date.now();
  for (const id of there?.ids ?? []) if (!ids.includes(id)) left.set(id, now);
  for (const id of ids) left.delete(id);
  there = { ids: new Set(ids), sure, since: there?.since ?? now };
}

/** The link to the bridge closed: what comes next starts from nothing. */
export function sessionsLost(): void {
  there = null;
  left.clear();
}

/** How long until a session that is not on the list counts as gone; 0 when it is, undefined when it is there or nobody knows. */
function goneIn(id: string): number | undefined {
  if (!there?.sure || there.ids.has(id) || BUILT_IN.has(id)) return undefined;
  return Math.max(0, (left.get(id) ?? there.since) + SETTLE_MS - Date.now());
}

export const sessionGone = (id: string | undefined): boolean => id !== undefined && goneIn(id) === 0;

/** Wait until it is clear whether these sessions are gone. */
export async function sessionsSettled(ids: string[], signal?: AbortSignal): Promise<void> {
  const ms = Math.max(0, ...ids.map((id) => goneIn(id) ?? 0));
  if (ms) await sleep(ms + 5, signal);
}
