import { describe, expect, it } from "vitest";
import { decide, type Facts } from "../../../packages/extension/src/background/policy/rules.ts";

/** A plain call on a granted, ordinary page: everything allowed. Each case changes only what it tests. */
const base: Facts = {
  moment: "before",
  tabId: 7,
  url: "https://shop.test/",
  caps: [],
  changes: false,
  deep: undefined,
  granted: true,
  session: "s1",
  lease: undefined,
  leaseMs: 60_000,
  now: 1_000_000,
  sensitiveHost: undefined,
  sensitiveOk: false,
  holdsSecret: false,
  scripted: false,
  vision: "ask",
  deepSupported: true,
  deepAttached: false,
  deepAllowed: false,
};

const cases: [string, Partial<Facts>, string][] = [
  ["an ordinary call", {}, "allow"],
  ["a tab Helm may not drive", { granted: false }, "deny NEED_GRANT"],
  ["a tab Helm may not drive, at resolve time", { granted: false, moment: "resolve" }, "deny NEED_GRANT"],
  ["resolve only checks the grant", { moment: "resolve", holdsSecret: true, caps: ["script"] }, "allow"],
  ["another session holds the tab", { lease: { session: "s2", agent: "B", at: 999_000 } }, "deny TAB_BUSY"],
  ["another session's lease has lapsed", { lease: { session: "s2", agent: "B", at: 1 } }, "allow"],
  ["the same session holds the tab", { lease: { session: "s1", agent: "A", at: 999_000 } }, "allow"],
  [
    "a busy tab is refused before the user is asked",
    { lease: { session: "s2", agent: "B", at: 999_000 }, sensitiveHost: "bank.test" },
    "deny TAB_BUSY",
  ],
  ["a sensitive page not yet approved", { sensitiveHost: "bank.test" }, "ask sensitive"],
  ["a sensitive page already approved", { sensitiveHost: "bank.test", sensitiveOk: true }, "allow"],
  ["landing on a sensitive page", { moment: "after", sensitiveHost: "bank.test" }, "ask sensitive"],
  ["after a call, only the page it ended on matters", { moment: "after", holdsSecret: true, caps: ["script"] }, "allow"],
  ["after a call, the grant was already checked", { moment: "after", granted: false }, "allow"],
  ["a script on a page holding a secret", { holdsSecret: true, caps: ["script"] }, "deny DENIED"],
  ["a plain read on a page holding a secret", { holdsSecret: true }, "allow"],
  ["a secret typed into a tab where agent code ran", { scripted: true, caps: ["secret"] }, "deny DENIED"],
  ["a secret typed into a clean tab", { caps: ["secret"] }, "allow"],
  ["ordinary typing in a tab where agent code ran", { scripted: true }, "allow"],
  ["a picture on a page holding a secret", { holdsSecret: true, caps: ["picture"] }, "deny DENIED"],
  ["a picture with screen view off", { vision: "off", caps: ["picture"] }, "deny DENIED"],
  ["a picture with screen view on", { caps: ["picture"] }, "allow"],
  ["a change on a read-only site", { readOnlyHost: "shop.test", changes: true }, "deny DENIED"],
  ["a look at a read-only site", { readOnlyHost: "shop.test" }, "allow"],
  ["a change that led to a read-only site", { moment: "after", readOnlyHost: "shop.test", changes: true }, "allow"],
  ["a refused change is not asked about first", { readOnlyHost: "bank.test", sensitiveHost: "bank.test", changes: true }, "deny DENIED"],
  ["deep mode needed, not allowed", { deep: "required" }, "deny DEEP_MODE_REQUIRED"],
  ["deep mode needed and allowed", { deep: "required", deepAllowed: true }, "attach-deep"],
  ["deep mode needed and attached", { deep: "required", deepAttached: true }, "allow"],
  ["deep mode not needed", { deep: "none" }, "allow"],
  ["deep mode needed in a browser without it", { deep: "required", deepSupported: false }, "deny UNSUPPORTED"],
  ["deep mode allowed in a browser without it", { deep: "required", deepSupported: false, deepAllowed: true }, "deny UNSUPPORTED"],
];

describe("policy: one function answers every 'may this call touch this page'", () => {
  it.each(cases)("%s", (_name, change, want) => {
    const v = decide({ ...base, ...change });
    const got = v.kind === "deny" ? `deny ${v.code}` : v.kind === "ask" ? `ask ${v.approval}` : v.kind;
    expect(got).toBe(want);
  });

  it("names the page in a refusal for an ungranted tab", () => {
    const v = decide({ ...base, granted: false, url: "https://other.test/path" });
    expect(v.kind === "deny" && v.message).toMatch(/other\.test/);
  });
});
