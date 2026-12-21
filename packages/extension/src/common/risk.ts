/** Something about a click or key press that the user is asked about: a name, and the very element that has it. */
export interface Risk {
  name: string;
  ref: string;
}

/** What was looked at before an action, and what the user said yes to, if there was anything to ask about. */
export interface Allowed {
  /** the control it presses */
  control: string;
  risky: Risk[];
}

/** Does what was allowed cover what is there now? The same control, and nothing on it that was not asked about. */
export function covers(allowed: Allowed | undefined, now: Allowed): boolean {
  if (!now.risky.length) return true;
  return allowed?.control === now.control && now.risky.every((r) => allowed.risky.some((a) => a.ref === r.ref && a.name === r.name));
}
