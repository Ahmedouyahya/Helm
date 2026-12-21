import {
  acceptsFirefox,
  encodeFrame,
  extensionOrigin,
  isAllowedExtensionOrigin,
  MAX_FRAME_BYTES,
  PROTOCOL_VERSION,
  parseBridgeFrame,
  parseExtFrame,
  parseFrame,
  parsePeerFrame,
  parsePrimaryFrame,
} from "@helm/shared";
import { describe, expect, it } from "vitest";

const j = (o: unknown) => JSON.stringify(o);
const hello = { type: "hello", protocol: 1, extensionId: "x", browser: { name: "Brave", version: "1" } };
const call = { type: "call", id: "1", tool: "browser_tabs", args: {}, timeoutMs: 1000 };
const okResult = { type: "result", id: "x", ok: true, data: { text: "hi" } };
const errResult = { type: "result", id: "x", ok: false, error: { code: "TIMEOUT", message: "m" } };

describe("parseFrame", () => {
  it("round-trips valid frames from strings and bytes", () => {
    expect(parseFrame(encodeFrame(call as never))).toEqual(call);
    expect(parseFrame(new TextEncoder().encode(j({ type: "pong", t: 3 })))).toEqual({ type: "pong", t: 3 });
    expect(parseFrame(new TextEncoder().encode(j({ type: "ping" })).buffer as ArrayBuffer)).toEqual({ type: "ping" });
    expect(PROTOCOL_VERSION).toBe(1);
  });

  it("rejects garbage and malformed frames", () => {
    for (const bad of [
      "not json",
      "42",
      "null",
      "[]",
      j({ type: "evil" }),
      j({ type: "hello", protocol: "1" }),
      j({ type: "result", id: "x", ok: true, data: {} }),
      j({ type: "result", id: "x", ok: false, error: {} }),
      j({ type: "call", id: "x", tool: "t" }),
      j({ type: "cancel" }),
      j({ type: "welcome" }),
      j({ type: "ping", t: "soon" }),
    ]) {
      expect(parseFrame(bad), bad).toBeNull();
    }
  });

  it("accepts results with data or a known error", () => {
    expect(parseFrame(j(okResult))).not.toBeNull();
    expect(parseFrame(j(errResult))).not.toBeNull();
  });

  it("validates nested shapes the receiver relies on", () => {
    // hello without browser used to crash the hub when it read frame.browser.name
    expect(parseFrame(j({ type: "hello", protocol: 1, extensionId: "x" }))).toBeNull();
    // unknown error codes and missing messages are refused
    expect(parseFrame(j({ ...errResult, error: { code: "NOPE", message: "m" } }))).toBeNull();
    expect(parseFrame(j({ ...errResult, error: { code: "TIMEOUT" } }))).toBeNull();
    expect(parseFrame(j({ ...errResult, error: { code: "TIMEOUT", message: "m", hint: 3 } }))).toBeNull();
    // files and images must carry strings
    expect(parseFrame(j({ ...okResult, data: { text: "t", files: [{ path: "/a" }] } }))).toBeNull();
    expect(parseFrame(j({ ...okResult, data: { text: "t", images: [{ data: "x" }] } }))).toBeNull();
    expect(parseFrame(j({ ...okResult, data: { text: "t", files: [{ path: "/a", base64: "AA==" }] } }))).not.toBeNull();
    // session must be complete when present
    expect(parseFrame(j({ ...call, session: { id: "s" } }))).toBeNull();
    expect(parseFrame(j({ ...call, session: { id: "s", label: "OpenCode" } }))).not.toBeNull();
  });

  it("refuses frames over the size cap", () => {
    expect(parseFrame(" ".repeat(MAX_FRAME_BYTES + 1))).toBeNull();
  });
});

describe("directional parsers", () => {
  it("each link accepts only its own frame types", () => {
    expect(parseExtFrame(j(hello))).not.toBeNull();
    expect(parseExtFrame(j(okResult))).not.toBeNull();
    expect(parseExtFrame(j(call))).toBeNull();

    expect(parseBridgeFrame(j(call))).not.toBeNull();
    expect(parseBridgeFrame(j({ type: "welcome", protocol: 1, serverVersion: "0.1.0" }))).not.toBeNull();
    expect(parseBridgeFrame(j(okResult))).toBeNull();
    expect(parseBridgeFrame(j(hello))).toBeNull();

    expect(parsePeerFrame(j(call))).not.toBeNull();
    expect(parsePeerFrame(j({ type: "cancel", id: "1" }))).not.toBeNull();
    expect(parsePeerFrame(j(hello))).toBeNull();
    expect(parsePeerFrame(j(okResult))).toBeNull();

    expect(parsePrimaryFrame(j(errResult))).not.toBeNull();
    expect(parsePrimaryFrame(j(call))).toBeNull();
  });
});

describe("origin pinning", () => {
  const id = "nflnhgbiiphleccimmfgdfkdmbpkneae";
  it("accepts only the pinned extension origin", () => {
    expect(isAllowedExtensionOrigin(`chrome-extension://${id}`, [id])).toBe(true);
    expect(isAllowedExtensionOrigin(undefined, [id])).toBe(false);
    expect(isAllowedExtensionOrigin("https://evil.example", [id])).toBe(false);
    expect(isAllowedExtensionOrigin("chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", [id])).toBe(false);
    expect(isAllowedExtensionOrigin(`chrome-extension://${id}.evil.com`, [id])).toBe(false);
    expect(isAllowedExtensionOrigin("null", [id])).toBe(false);
  });

  const uuid = "3f2b8c1e-0a4d-4c7e-9b6f-5d1e2a3b4c5d";
  const firefox = `moz-extension://${uuid}`;
  it("refuses Firefox unless it is turned on", () => {
    expect(isAllowedExtensionOrigin(firefox, [id])).toBe(false);
    expect(isAllowedExtensionOrigin(firefox, [id], true)).toBe(true);
    expect(isAllowedExtensionOrigin(`chrome-extension://${id}`, [id], true)).toBe(true);
  });
  it("turning Firefox on lets in nothing but well-formed Firefox extension origins", () => {
    for (const origin of [
      undefined,
      "null",
      "https://evil.example",
      "moz-extension://",
      "moz-extension://evil.example",
      `${firefox}.evil.example`,
      `${firefox}/panel.html`,
      `https://${uuid}`,
      `chrome-extension://${uuid}`,
      "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    ])
      expect(isAllowedExtensionOrigin(origin, [id], true), String(origin)).toBe(false);
  });
  it("pins one Firefox install by its UUID", () => {
    expect(extensionOrigin(uuid)).toBe(firefox);
    expect(isAllowedExtensionOrigin(firefox, [id, uuid])).toBe(true);
    expect(isAllowedExtensionOrigin(firefox.replace("3f", "4f"), [id, uuid])).toBe(false);
    expect([acceptsFirefox([id]), acceptsFirefox([id, uuid]), acceptsFirefox([id], true)]).toEqual([false, true, true]);
  });
});
