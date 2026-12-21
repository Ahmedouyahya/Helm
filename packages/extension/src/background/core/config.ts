/**
 * Extension-side tuning knobs in one place. Cross-package limits live in @helm/shared constants.
 * Values are chosen for responsiveness on a typical laptop; each says what it trades off.
 */

/** A session keeps a tab for this long after its last call; another session gets TAB_BUSY meanwhile. */
export const LEASE_MS = 30_000;
/** An aborted call that ignores its signal still holds the tab's queue for at most this long. */
export const ABORT_RELEASE_GRACE_MS = 2_000;
/** Calls closer together than this count as one task in the panel header. */
export const TASK_GAP_MS = 90_000;
/** Label for calls that carry no session (should not happen with a current bridge). */
export const DEFAULT_AGENT = "Agent";

/** Panel/overlay state pushes are coalesced over this window. */
export const STATE_DEBOUNCE_MS = 30;
/** Storage writes are coalesced over this window. */
export const PERSIST_DEBOUNCE_MS = 250;
/** Overlay sync is coalesced over this window. */
export const OVERLAY_DEBOUNCE_MS = 40;

/** Characters of a tool result kept in the activity entry (in memory / persisted). */
export const ACTIVITY_RESULT_CHARS = 4_000;
export const PERSISTED_RESULT_CHARS = 2_000;
/** Screenshots kept for the Inspect tab (in memory / persisted across worker restarts). */
export const SHOTS_KEPT = 12;
export const SHOTS_PERSISTED = 6;
/** Characters of screenshot data URLs persisted at most (session storage holds 10 MB in total). */
export const SHOTS_PERSIST_BUDGET = 4 * 1024 * 1024;

/** Default wait for a content-script answer, and for page actions that may trigger work. */
export const PAGE_SEND_TIMEOUT_MS = 15_000;
export const ACTION_TIMEOUT_MS = 20_000;
/** Default wait for a top-level load after an action navigated; navigate/history wait longer. */
export const LOAD_TIMEOUT_MS = 15_000;
export const NAV_LOAD_TIMEOUT_MS = 30_000;
export const OPEN_LOAD_TIMEOUT_MS = 20_000;

/** Tabs Helm closed and files it saved that the panel lists. */
export const CLOSED_TABS_KEPT = 10;
export const DOWNLOADS_KEPT = 20;
/** From this many open tabs on, opening another reminds the agent to close what it is done with. */
export const TABS_NUDGE = 6;
/** A download that starts this long after an agent action on its page is still the action's. */
export const DOWNLOAD_GRACE_MS = 10_000;
/** browser_download wait returns a file that started up to this long before the call. */
export const DOWNLOAD_RECENT_MS = 5 * 60_000;

/** Site memory writes are coalesced over this window. */
export const MEMORY_SAVE_DEBOUNCE_MS = 400;
/** Sites remembered at most; the ones used longest ago are forgotten first. */
export const MEMORY_SITES_MAX = 150;
