/**
 * Which agent sessions are still there. A bridge does not say that its agent quit, so this goes by the calls:
 * a session that has a call running, or made one after another session showed up, is there next to it.
 * An agent that was restarted has a new session, and its old one never calls again.
 */
const sessions = new Map<string, { first: number; last: number; running: number }>();
let calls = 0;

/** A call of this session begins. Returns what to run when it ends. */
export function sessionCall(id: string | undefined): () => void {
  if (id === undefined) return () => {};
  calls++;
  const s = sessions.get(id) ?? { first: calls, last: calls, running: 0 };
  sessions.set(id, s);
  s.last = calls;
  s.running++;
  return () => void s.running--;
}

/** Is the session `id` known to be running at the same time as `by`? */
export function alongside(id: string | undefined, by: string): boolean {
  const s = id === undefined ? undefined : sessions.get(id);
  return s !== undefined && (s.running > 0 || s.last > (sessions.get(by)?.first ?? 0));
}
