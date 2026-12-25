/** Tasks that come back: every N minutes or hours, or once a day at a time of this computer's clock. */

export type When = { every: number } | { daily: string };

export interface Job {
  id: number;
  when: When;
  text: string;
  next: number;
}

const UNIT: Record<string, number> = { m: 60_000, h: 3_600_000 };

/** "30m", "2h" for /every; "08:00" for /daily. Null for anything else. */
export function parseWhen(kind: "every" | "daily", s: string): When | null {
  if (kind === "daily") return /^([01]\d|2[0-3]):[0-5]\d$/.test(s) ? { daily: s } : null;
  const m = /^([1-9]\d{0,3})([mh])$/.exec(s);
  return m ? { every: Number(m[1]) * UNIT[m[2]!]! } : null;
}

export function nextRun(when: When, now: number): number {
  if ("every" in when) return now + when.every;
  const [h = 0, m = 0] = when.daily.split(":").map(Number);
  const d = new Date(now);
  d.setHours(h, m, 0, 0);
  if (d.getTime() <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

export function describeWhen(w: When): string {
  if ("daily" in w) return `daily at ${w.daily}`;
  return w.every % 3_600_000 === 0 ? `every ${w.every / 3_600_000}h` : `every ${w.every / 60_000}m`;
}

/** The jobs that are due, each moved on to its next time. Runs missed while the runner was off count once. */
export function takeDue(jobs: Job[], now: number): Job[] {
  const due = jobs.filter((j) => j.next <= now);
  for (const j of due) j.next = nextRun(j.when, now);
  return due;
}
