import { describe, expect, it } from "vitest";
import { loadBackground } from "../../support/background.ts";

// privacy.ts checks bodies against the saved secrets, which live in chrome.storage
await loadBackground();
const { redactBody } = await import("../../../packages/extension/src/background/services/privacy.ts");

describe("redactBody", () => {
  it("hides credential fields in a form body and keeps the rest", () => {
    const out = redactBody("user=ada&password=hunter2&remember=1") ?? "";
    expect(out).not.toContain("hunter2");
    expect(out).toContain("user=ada");
    expect(out).toContain("remember=1");
  });
  it("walks JSON, including nested and encoded keys", () => {
    const out =
      redactBody(
        JSON.stringify({ login: { email: "a@b.c", pwd: "x1", card_number: 4242424242424242 }, otp: "123456", list: [{ api_key: "k" }] }),
      ) ?? "";
    expect(out).not.toMatch(/x1|4242|123456|"k"/);
    expect(JSON.parse(out).login.email).toBe("a@b.c");
    expect(redactBody("pass%77ord=x&a=b")).not.toContain("=x&"); // %77 is "w": an encoded key is still a password
    expect(redactBody("my%20password=x&a=b")).not.toContain("=x&");
  });
  it("still hides values in bodies it cannot parse (cut off at the capture limit)", () => {
    expect(redactBody('{"user":"ada","password":"hunt')).not.toContain("hunt");
    expect(redactBody(undefined)).toBeUndefined();
    expect(redactBody("plain text body")).toBe("plain text body");
  });
});
