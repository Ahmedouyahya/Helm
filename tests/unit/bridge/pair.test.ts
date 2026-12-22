import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { configDir, Pairing, pairProof } from "../../../packages/bridge/src/pair.ts";
import { configDir as buildDir, userToken, writePair } from "../../../scripts/pair.mjs";

const nonce = "a".repeat(64);

describe("pairing", () => {
  it("looks for the secret where the build puts it", () => {
    for (const [env, platform] of [
      [{ HELM_CONFIG_DIR: "/x" }, "linux"],
      [{ XDG_CONFIG_HOME: "/cfg" }, "linux"],
      [{}, "darwin"],
      [{ APPDATA: "C:/Users/d" }, "win32"],
    ] as const)
      expect(configDir(env, platform)).toBe(buildDir(env, platform));
  });

  it("makes one secret per user, closed to others, and keeps it over builds", () => {
    const dir = join(mkdtempSync(join(tmpdir(), "helm-pair-")), "helm");
    const token = userToken(dir);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(userToken(dir)).toBe(token);
    expect(statSync(join(dir, "token")).mode & 0o777).toBe(0o600);
    writePair(dir, token);
    expect(JSON.parse(readFileSync(join(dir, "pair.json"), "utf8"))).toEqual({ token });
    expect(statSync(join(dir, "pair.json")).mode & 0o777).toBe(0o600);
    writePair(dir, null);
    expect(existsSync(join(dir, "pair.json"))).toBe(false);
    // a folder that cannot be made: Helm works as before pairing
    expect(userToken(join(dir, "token", "helm"))).toBeNull();
  });

  it("accepts the answer to its own nonce, or the secret typed into Settings", () => {
    const dir = mkdtempSync(join(tmpdir(), "helm-pair-"));
    const p = new Pairing(dir);
    expect(p.accepts(pairProof("", nonce), nonce, "")).toBe(false);
    const token = userToken(dir) as string;
    expect(p.accepts(pairProof(token, nonce), nonce, null)).toBe(true);
    expect(p.accepts(null, nonce, token)).toBe(true);
    expect(p.accepts(pairProof(token, "b".repeat(64)), nonce, null)).toBe(false);
    expect(p.accepts(null, nonce, null)).toBe(false);
    expect(p.needed).toBe(false);
    p.settle();
    expect(p.needed).toBe(true);
  });

  it("does not trust a secret other users can read", () => {
    const dir = mkdtempSync(join(tmpdir(), "helm-pair-"));
    userToken(dir);
    chmodSync(join(dir, "token"), 0o644);
    expect(new Pairing(dir).token()).toBeUndefined();
  });
});
