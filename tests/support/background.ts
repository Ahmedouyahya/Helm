import { type ChromeFake, installChrome } from "./chrome-fake.ts";

/**
 * Load the background worker's modules against a fresh chrome fake.
 * Modules keep state at module level (the store singleton), so each test file gets its own copy.
 */
export async function loadBackground() {
  const fake: ChromeFake = installChrome();
  const store = (await import("../../packages/extension/src/background/core/store.ts")).store;
  await store.ready;
  const executor = await import("../../packages/extension/src/background/executor/index.ts");
  const control = await import("../../packages/extension/src/background/control.ts");
  const lifecycle = await import("../../packages/extension/src/background/core/lifecycle.ts");
  /** Reset shared state between tests. */
  const reset = () => {
    store.paused = false;
    store.takeover = false;
    store.tabs.clear();
    store.activity = [];
    store.running.clear();
    store.approvals.clear();
    store.grants.clear();
    fake.tabs.clear();
  };
  /** A tab Helm opened itself (auto-granted). */
  const ownedTab = (over: Parameters<ChromeFake["addTab"]>[0] = {}) => {
    const t = fake.addTab(over);
    const m = store.meta(t.id);
    m.owned = true;
    m.lastUsed = Date.now();
    return t;
  };
  return { fake, store, executor, control, lifecycle, reset, ownedTab };
}

export const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
