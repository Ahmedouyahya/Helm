import { DEFAULT_HINTS, ErrorCodes, formatError, HelmError, isErrorCode, toErrorShape } from "@helm/shared";
import { describe, expect, it } from "vitest";

describe("errors", () => {
  it("every code has a hint", () => {
    for (const c of ErrorCodes) expect(DEFAULT_HINTS[c]).toBeTruthy();
  });

  it("formats errors with code and hint", () => {
    const e = new HelmError("ELEMENT_NOT_FOUND", "Ref e3 is gone.");
    const s = formatError(e.toJSON());
    expect(s).toMatch(/^ERROR \[ELEMENT_NOT_FOUND\]: Ref e3 is gone\./);
    expect(s).toContain("Hint:");
    expect(formatError({ code: "INTERNAL", message: "x" })).toBe("ERROR [INTERNAL]: x");
  });

  it("keeps a specific hint over the default", () => {
    expect(new HelmError("TIMEOUT", "slow", "Try again later.").hint).toBe("Try again later.");
  });

  it("wraps unknown throwables as INTERNAL", () => {
    expect(toErrorShape(new Error("x")).code).toBe("INTERNAL");
    expect(toErrorShape("boom").message).toContain("boom");
    expect(toErrorShape({ code: "TIMEOUT", message: "slow" })).toMatchObject({ code: "TIMEOUT", message: "slow" });
    expect(toErrorShape({ code: "NOT_A_CODE", message: "x" }).code).toBe("INTERNAL");
    expect(toErrorShape(null).code).toBe("INTERNAL");
  });

  it("recognises error codes", () => {
    expect(isErrorCode("PAUSED")).toBe(true);
    expect(isErrorCode("paused")).toBe(false);
    expect(isErrorCode(3)).toBe(false);
  });
});
