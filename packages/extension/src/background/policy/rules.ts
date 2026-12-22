import { type HelmError, shortUrl, type ToolDef } from "@helm/shared";
import type { Settings } from "../../common/types.ts";
import { NO_DEEP, NO_DEEP_HINT } from "../core/firefox.ts";

/**
 * Every rule about whether a call may touch a page, in one place and as one pure function.
 *
 * Tools do not check flags themselves. They declare what they can do (`caps` on their spec), the
 * executor gathers facts about the page (policy/facts.ts), and `decide` answers. An answer that
 * needs the user or the browser (ask, attach deep mode) is carried out by policy/enforce.ts, which
 * then asks again with the new facts, so a rule is never skipped by the order things happen in.
 */

/** What a call can do, beyond reading the page through Helm's own masked reads. */
export type Capability =
  /** runs code the agent wrote in the page, or changes what the page runs */
  | "script"
  /** takes a picture of the page (screenshot, PDF) */
  | "picture"
  /** types a saved secret into the page */
  | "secret";

export type Moment =
  /** right after the target tab is chosen, before waiting for its turn: fail fast */
  | "resolve"
  /** in the tab's turn, right before the call runs: the page may have changed while queued */
  | "before"
  /** after the call ran, on the page it ended on, before the result goes back */
  | "after";

export interface Facts {
  moment: Moment;
  tabId: number;
  url: string | undefined;
  caps: readonly Capability[];
  /** the call can change something on the page or its site, and the page's host when the user made it read-only */
  changes: boolean;
  readOnlyHost?: string;
  deep: ToolDef["deep"];
  /** may this tab be driven at all (owned, granted once, or a granted site) */
  granted: boolean;
  /** the agent session making the call, and the lease on the tab */
  session?: string;
  lease?: { session: string; agent: string; at: number };
  leaseMs: number;
  now: number;
  /** the page's host is on the sensitive-sites list, and whether the user already said yes here */
  sensitiveHost?: string;
  sensitiveOk: boolean;
  /** a saved secret was typed into the page showing (core/documents.ts) */
  holdsSecret: boolean;
  /** agent code ran in this tab since it opened: it may have left a listener or a hook behind */
  scripted: boolean;
  vision: Settings["vision"];
  /** the browser has a debugger API at all (Firefox does not) */
  deepSupported: boolean;
  deepAttached: boolean;
  deepAllowed: boolean;
}

export type Verdict =
  | { kind: "allow" }
  | { kind: "deny"; code: ConstructorParameters<typeof HelmError>[0]; message: string; hint?: string }
  | { kind: "ask"; approval: "sensitive"; host: string }
  | { kind: "attach-deep" };

const ALLOW: Verdict = { kind: "allow" };

export function readOnlyVerdict(host: string): Extract<Verdict, { kind: "deny" }> {
  return {
    kind: "deny",
    code: "DENIED",
    message: `${host} is on the user's read-only list: Helm changes nothing there.`,
    hint: "Looking is fine: browser_snapshot, browser_read, browser_find, browser_extract, browser_screenshot, browser_scroll. Go to a link with browser_navigate and its address. Only the user can change the list, in the Helm panel under Settings.",
  };
}

export function decide(f: Facts): Verdict {
  // the grant is checked before a call runs; after it ran, the question is only what may go back
  if (!f.granted && f.moment !== "after")
    return {
      kind: "deny",
      code: "NEED_GRANT",
      message: `Tab ${f.tabId} (${shortUrl(f.url ?? "")}) is not granted to Helm.`,
      hint: `Call browser_tab_claim with tabId ${f.tabId}; the user approves with one click. Or use browser_tab_open for your own tab.`,
    };
  if (f.moment === "resolve") return ALLOW;

  // two agent sessions must not fight over one tab (checked first: the user is never asked about a call that cannot run)
  if (f.moment === "before" && f.session && f.lease && f.lease.session !== f.session && f.now - f.lease.at < f.leaseMs)
    return { kind: "deny", code: "TAB_BUSY", message: `${f.lease.agent} (another session) is driving tab ${f.tabId}.` };

  // the user said "look, don't touch"; also before they are asked about a call that cannot run
  if (f.readOnlyHost && f.changes && f.moment === "before") return readOnlyVerdict(f.readOnlyHost);

  // a sensitive page is asked about before a call acts on it, and before what a call found there goes back
  if (f.sensitiveHost && !f.sensitiveOk) return { kind: "ask", approval: "sensitive", host: f.sensitiveHost };
  if (f.moment === "after") return ALLOW;

  // a typed secret is scrubbed from text by value; code in the page could read the field and send it anywhere
  if (f.holdsSecret && f.caps.includes("script"))
    return {
      kind: "deny",
      code: "DENIED",
      message: "A saved secret was typed into this page, so Helm runs no scripts on it.",
      hint: "A script could read the value back. Submit the form or leave the page first; scripts work again on the next page.",
    };

  // the other order: code that ran earlier could be waiting for the value (a key listener, a CDP hook, a mock)
  if (f.scripted && f.caps.includes("secret"))
    return {
      kind: "deny",
      code: "DENIED",
      message: "Agent code ran in this tab earlier, so Helm types no saved secret here.",
      hint: "That code could still be listening on the page. Open the page in a new tab with browser_tab_open and type the secret there, before running any script in it.",
    };

  if (f.caps.includes("picture")) {
    if (f.vision === "off")
      return {
        kind: "deny",
        code: "DENIED",
        message: "The user turned screen view off, so Helm takes no screenshots or PDFs.",
        hint: "Work from browser_snapshot, browser_read and browser_inspect. Only the user can turn it on, in the Helm panel under Settings.",
      };
    // text can be scrubbed, pixels cannot
    if (f.holdsSecret)
      return {
        kind: "deny",
        code: "DENIED",
        message: "A saved secret was typed into this page, so Helm takes no pictures of it.",
        hint: "Work from browser_snapshot. Pictures are available again on the next page.",
      };
  }

  if (f.deep === "required" && !f.deepAttached) {
    if (!f.deepSupported) return { kind: "deny", code: "UNSUPPORTED", message: `This needs deep mode. ${NO_DEEP}`, hint: NO_DEEP_HINT };
    if (!f.deepAllowed)
      return {
        kind: "deny",
        code: "DEEP_MODE_REQUIRED",
        message: `This needs deep mode on tab ${f.tabId}.`,
        hint: "Call browser_deep_mode {enable:true} (the user approves with one click), or ask the user to enable it in the Helm panel's Tabs view.",
      };
    return { kind: "attach-deep" };
  }
  return ALLOW;
}
