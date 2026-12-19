import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { privateRuntimeDir, readTrustedToken, writeToken } from "../../../packages/bridge/src/hub/token.ts";

const dir = () => {
  const d = mkdtempSync(join(tmpdir(), "helm-token-"));
  chmodSync(d, 0o700);
  return d;
};

describe("peer token files", () => {
  it("round-trips a private token", () => {
    const f = join(dir(), "t");
    writeToken(f, "secret");
    expect(readTrustedToken(f)).toBe("secret");
  });

  it("replaces a planted file instead of writing through it", () => {
    const f = join(dir(), "t");
    writeFileSync(f, "planted", { mode: 0o666 });
    writeToken(f, "mine");
    expect(readTrustedToken(f)).toBe("mine");
  });

  it("does not trust a world-readable token", () => {
    const f = join(dir(), "t");
    writeFileSync(f, "x");
    chmodSync(f, 0o644);
    expect(() => readTrustedToken(f)).toThrow(/other users/);
  });

  it("uses XDG_RUNTIME_DIR when set, else a private directory", () => {
    expect(privateRuntimeDir({ XDG_RUNTIME_DIR: "/run/user/1" })).toBe("/run/user/1");
    const d = privateRuntimeDir({});
    expect(d).toMatch(/helm-/);
  });
});
