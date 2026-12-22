import { HelmError, type ToolDef } from "@helm/shared";
import { LEASE_MS } from "../core/config.ts";
import { holdsSecret, markScripted, tabScripted } from "../core/documents.ts";
import { deepSupported } from "../core/firefox.ts";
import { store } from "../core/store.ts";
import { requestApproval } from "../services/approvals.ts";
import { isAttached } from "../services/cdp.ts";
import { enableDeep } from "../services/deep/lifecycle.ts";
import { type Capability, decide, type Facts, type Moment, type Verdict } from "./rules.ts";

/**
 * Carries out policy/rules.ts: gathers the facts about a call and its page, asks `decide`, and acts
 * on the answer. An answer that changes the facts (the user said yes, deep mode attached) is followed
 * by a fresh decision, so every rule is judged on the page as it is at that moment.
 */

export interface CallFacts {
  moment: Moment;
  tabId: number;
  caps?: readonly Capability[];
  /** the call can change something on the page or its site */
  changes?: boolean;
  deep?: ToolDef["deep"];
  session?: string;
  agent: string;
  signal?: AbortSignal;
  /** the page address when the caller already knows it (otherwise the tab is asked) */
  url?: string;
  /** what the approval card says the agent wants, when it is not the page itself (cookies of a host) */
  reason?: string;
}

/** The facts `decide` needs, read from the store, the page state and the debugger. */
export async function factsFor(c: CallFacts): Promise<Facts> {
  return factsAt(c, c.url ?? (await chrome.tabs.get(c.tabId).catch(() => null))?.url);
}

/** The same, for a page address already known: no waiting, for checks that run inside event handlers. */
export function factsAt(c: CallFacts, url: string | undefined): Facts {
  const m = store.peek(c.tabId);
  const host = store.isSensitive(url) ? hostOf(url) : undefined;
  return {
    moment: c.moment,
    tabId: c.tabId,
    url,
    caps: c.caps ?? [],
    changes: c.changes ?? false,
    readOnlyHost: store.isReadOnly(url) ? hostOf(url) : undefined,
    deep: c.deep,
    granted: store.isGranted(c.tabId, url),
    session: c.session,
    lease: m?.lease,
    leaseMs: LEASE_MS,
    now: Date.now(),
    sensitiveHost: host,
    sensitiveOk: host !== undefined && Boolean(m?.okHosts.includes(host)),
    holdsSecret: holdsSecret(c.tabId),
    scripted: tabScripted(c.tabId),
    vision: store.settings.vision,
    deepSupported: deepSupported(),
    deepAttached: isAttached(c.tabId),
    deepAllowed: store.deepAllowed(url),
  };
}

/** Decide, act, and decide again until the call is allowed or refused. Throws the refusal. */
export async function enforce(c: CallFacts): Promise<void> {
  // each step changes one fact for good (a yes is remembered, a debugger stays attached), so this ends
  for (let step = 0; step < 4; step++) {
    // after the first answer the page is read again: an approval can take a while, and the tab may move
    const v = decide(await factsFor(step === 0 || c.reason ? c : { ...c, url: undefined }));
    if (v.kind === "allow") {
      // from here on the tab may carry what that code left behind
      if (c.moment === "before" && c.caps?.includes("script")) markScripted(c.tabId);
      return;
    }
    await act(v, c);
  }
  throw new HelmError("INTERNAL", "Helm could not settle whether this call may run.");
}

/** Only answers, never asks or attaches: for work Helm does on its own (the picture after a step, a watch). */
export async function allowed(c: CallFacts): Promise<boolean> {
  return decide(await factsFor(c)).kind === "allow";
}

export function allowedAt(c: CallFacts, url: string | undefined): boolean {
  return decide(factsAt(c, url)).kind === "allow";
}

async function act(v: Exclude<Verdict, { kind: "allow" }>, c: CallFacts): Promise<void> {
  if (v.kind === "deny") throw new HelmError(v.code, v.message, v.hint);
  if (v.kind === "attach-deep") return enableDeep(c.tabId);
  const d = await requestApproval("sensitive", c.tabId, {
    agent: c.agent,
    signal: c.signal,
    reason: c.reason ?? `${v.host} is on your sensitive-sites list.`,
  });
  if (d === "deny") throw new HelmError("DENIED", `The user did not allow Helm on ${v.host}${c.reason ? " for this" : ""}.`);
  const m = store.meta(c.tabId);
  if (!m.okHosts.includes(v.host)) m.okHosts.push(v.host);
}

function hostOf(url: string | undefined): string | undefined {
  try {
    return new URL(url ?? "").hostname || undefined;
  } catch {
    return undefined;
  }
}
