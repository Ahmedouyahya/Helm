import { sessionReady } from "./carry.ts";

/**
 * Which agent sessions are still there. A bridge does not say that its agent quit, so this goes by the calls:
 * a session that has a call running, or made one after another session showed up, is there next to it.
 * An agent that was restarted has a new session, and its old one never calls again. The order of the calls is
 * kept in session storage, so it outlives the worker, and a session nothing is known of counts as there.
 */
interface Seen {
  first: number;
  last: number;
  running: number;
}
const KEY = "agentSessions";
const KEPT = 50;
const sessions = new Map<string, Seen>();
let calls = 0;

/** Calls may come in before what was kept is read: those are counted on from there. */
export const sessionsKnown: Promise<void> = sessionReady
  .then(() => chrome.storage.session.get(KEY))
  .then((got) => {
    const kept = got[KEY] as { calls: number; list: [string, number, number][] } | undefined;
    if (!kept || !Array.isArray(kept.list)) return;
    for (const s of sessions.values()) {
      s.first += kept.calls;
      s.last += kept.calls;
    }
    calls += kept.calls;
    for (const [id, first, last] of kept.list) {
      const now = sessions.get(id);
      if (now) now.first = first;
      else sessions.set(id, { first, last, running: 0 });
    }
  })
  .catch(() => {});

function save(): void {
  void sessionsKnown
    .then(() => {
      const list = [...sessions].map(([id, s]) => [id, s.first, s.last] as const).sort((a, b) => b[2] - a[2]);
      return chrome.storage.session.set({ [KEY]: { calls, list: list.slice(0, KEPT) } });
    })
    .catch(() => {});
}

/** A call of this session begins. Returns what to run when it ends. */
export function sessionCall(id: string | undefined): () => void {
  if (id === undefined) return () => {};
  calls++;
  const s = sessions.get(id) ?? { first: calls, last: calls, running: 0 };
  sessions.set(id, s);
  s.last = calls;
  s.running++;
  save();
  return () => void s.running--;
}

/** May the session `id` be running at the same time as `by`? Only one that is known to have stopped calling before is not. */
export function alongside(id: string | undefined, by: string): boolean {
  const s = id === undefined ? undefined : sessions.get(id);
  const me = sessions.get(by);
  return !s || !me || s.running > 0 || s.last > me.first;
}
