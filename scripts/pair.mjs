// The secret Helm's bridge and extension share, made once per user by the build. The bridge reads it from the
// config folder (packages/bridge/src/pair.ts has the same rule for where that is), the extension from pair.json in
// its own folder. Only this user can read either, and neither is ever part of a release.
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** @param {Readonly<Record<string, string | undefined>>} [env] @param {string} [platform] */
export function configDir(env = process.env, platform = process.platform) {
  if (env.HELM_CONFIG_DIR) return env.HELM_CONFIG_DIR;
  if (platform === "win32" && env.APPDATA) return join(env.APPDATA, "helm");
  return join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "helm");
}

/**
 * This user's token, made now if there is none. Null when the folder cannot be written: Helm then works as it did
 * before pairing.
 * @param {string} [dir]
 * @returns {string | null}
 */
export function userToken(dir = configDir()) {
  const path = join(dir, "token");
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      writeFileSync(path, randomBytes(32).toString("hex"), { mode: 0o600, flag: "wx" });
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code !== "EEXIST") throw e;
      chmodSync(path, 0o600);
    }
    return readFileSync(path, "utf8").trim() || null;
  } catch {
    return null;
  }
}

/** Put the extension's copy into a build folder. @param {string} dist @param {string | null} token */
export function writePair(dist, token) {
  const path = join(dist, "pair.json");
  rmSync(path, { force: true });
  if (token) writeFileSync(path, JSON.stringify({ token }), { mode: 0o600, flag: "wx" });
}
