import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  forgetFailure,
  loadFailure,
  onCommitted,
  onFailed,
  onParsed,
  onStarting,
  usableIn,
} from "../../../packages/extension/src/background/core/load-state.ts";
import { LOAD_GRACE_MS } from "../../../packages/extension/src/common/types.ts";

let tab = 1000;
beforeEach(() => {
  tab++;
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("when a page can be used", () => {
  it("is a grace period after its document was parsed, whatever is still loading", () => {
    expect(usableIn(tab)).toBeNull();
    onStarting(tab);
    onCommitted(tab, "https://a.test/");
    expect(usableIn(tab)).toBeNull();
    onParsed(tab, "https://a.test/");
    expect(usableIn(tab)).toBe(LOAD_GRACE_MS);
    vi.advanceTimersByTime(LOAD_GRACE_MS + 5);
    expect(usableIn(tab)).toBe(0);
  });

  it("starts over when a navigation begins", () => {
    onCommitted(tab, "https://a.test/");
    onParsed(tab, "https://a.test/");
    vi.advanceTimersByTime(LOAD_GRACE_MS);
    onStarting(tab);
    expect(usableIn(tab)).toBeNull();
    // a link that turned out to be a download leaves the page as it was
    onFailed(tab, "https://a.test/file.zip", "net::ERR_ABORTED");
    expect(usableIn(tab)).toBe(0);
    expect(loadFailure(tab)).toBeUndefined();
  });
});

describe("why a page did not load", () => {
  it("is told in words, in Chromium's codes and in Firefox's", () => {
    for (const [code, words] of [
      ["net::ERR_CONNECTION_REFUSED", "refused"],
      ["Error code 2152398861", "refused"],
      ["net::ERR_NAME_NOT_RESOLVED", "no server has that name"],
      ["net::ERR_CERT_DATE_INVALID", "secure connection"],
      ["net::ERR_UNSAFE_PORT", "refuse that port"],
    ] as const) {
      onStarting(tab);
      onFailed(tab, "http://x.test/", code);
      expect(loadFailure(tab)).toContain(words);
      expect(loadFailure(tab)).toContain(code);
    }
    onFailed(tab, "http://x.test/", "net::ERR_SOMETHING_NEW");
    expect(loadFailure(tab)).toBe("net::ERR_SOMETHING_NEW");
  });

  it("is read from the address of Firefox's error page, which commits at the address that failed", () => {
    onFailed(tab, "http://x.test/", "Error code 2152398878");
    onCommitted(tab, "http://x.test/");
    expect(loadFailure(tab)).toContain("no server has that name");
    onParsed(tab, "about:neterror?e=dnsNotFound&u=http%3A//x.test/&c=UTF-8");
    expect(loadFailure(tab)).toContain("dnsNotFound");
  });

  it("is forgotten when another page comes, or when Helm goes elsewhere", () => {
    onFailed(tab, "http://x.test/", "net::ERR_CONNECTION_REFUSED");
    onCommitted(tab, "http://y.test/");
    expect(loadFailure(tab)).toBeUndefined();
    onFailed(tab, "http://x.test/", "net::ERR_CONNECTION_REFUSED");
    forgetFailure(tab);
    expect(loadFailure(tab)).toBeUndefined();
  });
});
