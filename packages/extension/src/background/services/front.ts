/**
 * Which tab is in front is the user's to decide. Helm brings one forward in demo mode, when it follows the agent,
 * or when an agent asks; but once the user has gone to another tab, they are not pulled back. That holds until
 * they look at a tab the agent works on again, or until the agents have been quiet for a while (a new task).
 */
const NEW_TASK_MS = 5 * 60_000;
/** The browser may report a switch a moment after the call that made it returns. */
const SETTLE_MS = 150;

/** What each window shows, and what it showed before that. */
const shown = new Map<number, { now: number; before?: number }>();
/** Windows in which the user went away from an agent's tab, and the tab they went to. */
const away = new Map<number, number>();
/** Switches Helm is making itself: of this tab, or of any while a tab opens or closes. */
const making = new Set<{ tabId?: number }>();
let lastStep = 0;
/** Whose turn it is in a window: with two agents at work, the tab in front would change at every step of either. */
const turns = new Map<number, { session?: string; at: number }>();
const TURN_MS = 8000;

/** Run something that switches tabs, so that it does not count as the user's doing. */
export async function asHelm<T>(run: () => Promise<T>, tabId?: number): Promise<T> {
  const mark = { tabId };
  making.add(mark);
  try {
    return await run();
  } finally {
    setTimeout(() => making.delete(mark), SETTLE_MS);
  }
}

const show = (tabId: number) => asHelm(() => chrome.tabs.update(tabId, { active: true }), tabId).catch(() => {});

/** A tab came to the front. `isAgents`: does an agent work in this tab? */
export function onShown(tabId: number, windowId: number, isAgents: (tabId: number) => boolean): void {
  const before = shown.get(windowId)?.now;
  shown.set(windowId, { now: tabId, before });
  if (before === undefined || before === tabId) return;
  for (const m of making) if (m.tabId === undefined || m.tabId === tabId) return;
  if (isAgents(before)) away.set(windowId, tabId);
}

export function onWindowGone(windowId: number): void {
  shown.delete(windowId);
  away.delete(windowId);
  turns.delete(windowId);
}

/** The user asked to be shown what the agent does: that counts from now. */
export const followAgain = (): void => away.clear();

/** Did the user go away from the agent's tab, in this window or, without one, in any? */
export function isAway(windowId?: number): boolean {
  if (Date.now() - lastStep > NEW_TASK_MS) away.clear();
  return windowId === undefined ? away.size > 0 : away.has(windowId);
}

/** The agent takes a step in this tab. Bring it forward if it is to be `followed` and the user has not gone elsewhere. */
export async function onStep(tab: chrome.tabs.Tab, followed: boolean, session?: string): Promise<void> {
  const gone = isAway(tab.windowId);
  const now = Date.now();
  lastStep = now;
  const turn = turns.get(tab.windowId);
  const others = turn !== undefined && turn.session !== session && now - turn.at < TURN_MS;
  if (tab.active) away.delete(tab.windowId);
  else if (followed && !gone && !others && tab.id !== undefined) await show(tab.id);
  else return;
  if (!others) turns.set(tab.windowId, { session, at: now });
}

/**
 * Do something for which the browser puts another tab in front, then put the user's back. `brought` is the tab that
 * came forward: when any other is there by then, the user moved on and is left where they are.
 */
export async function keepingPlace<T>(
  windowId: number | undefined,
  run: () => Promise<T>,
  brought: number | ((result: T) => number | undefined),
): Promise<T> {
  const front = async () =>
    (await chrome.tabs.query({ active: true, ...(windowId !== undefined ? { windowId } : { lastFocusedWindow: true }) }))[0];
  const was = await front().catch(() => undefined);
  let came = typeof brought === "number" ? brought : undefined;
  try {
    const r = await asHelm(run, came);
    if (typeof brought === "function") came = brought(r);
    return r;
  } finally {
    if (was?.id !== undefined && came !== undefined && came !== was.id && (await front().catch(() => undefined))?.id === came)
      await show(was.id);
  }
}

/** A page the agent acted on opened a tab in front. The user sees it only if they were looking at that page. */
export async function returnFrom(tab: chrome.tabs.Tab, source: number): Promise<void> {
  const s = shown.get(tab.windowId);
  // the switch was the page's, not the user's
  if (away.get(tab.windowId) === tab.id) away.delete(tab.windowId);
  if (tab.active && s?.now === tab.id && s?.before !== undefined && s.before !== source) await show(s.before);
}

/** Learn what is in front when the worker starts. */
export async function initFront(): Promise<void> {
  for (const t of await chrome.tabs.query({ active: true }))
    if (t.id !== undefined && !shown.has(t.windowId)) shown.set(t.windowId, { now: t.id });
}
