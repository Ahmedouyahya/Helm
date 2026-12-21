/**
 * Session state across a reload of the extension itself. Browsers empty session storage when an extension
 * reloads, while the tabs it worked in stay open: without this, an update would take the agent's tabs,
 * its watches and a recording away from it. What is needed is written to local storage for the seconds the
 * reload takes, and removed as it is read back. What a page or a chat said is not part of it.
 */
const KEY = "carried";
/** A reload takes a second or two; anything older is from a reload that never came back. */
const MAX_AGE_MS = 120_000;
const KEEP = ["tabs", "takeover", "everConnected", "closedTabs", "downloads", "documents", "watches", "agentSessions", "flowRec"];

export async function carryOver(): Promise<void> {
  const session = await chrome.storage.session.get(KEEP);
  await chrome.storage.local.set({ [KEY]: { at: Date.now(), session } });
}

async function restore(): Promise<boolean> {
  const got = (await chrome.storage.local.get(KEY))[KEY] as { at?: number; session?: Record<string, unknown> } | undefined;
  if (!got) return false;
  await chrome.storage.local.remove(KEY);
  if (!got.session || Date.now() - (got.at ?? 0) >= MAX_AGE_MS) return false;
  await chrome.storage.session.set(got.session);
  return true;
}

/** Everything that reads session storage at startup waits for this first. True when state came over from before a reload. */
export const sessionReady: Promise<boolean> = restore().catch(() => false);
