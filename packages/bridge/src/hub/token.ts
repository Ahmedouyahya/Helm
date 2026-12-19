import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The peer token proves that a bridge on our port is one of ours: only processes of the same
 * user can read it. That only holds if nobody else can write or replace the file, so it lives in
 * a private directory and is trusted only when it is a regular file we own with mode 0600.
 */

const uid = () => process.getuid?.();

/** XDG_RUNTIME_DIR (per-user, 0700 by spec) or a private helm-<uid> directory under the temp dir. */
export function privateRuntimeDir(env: Readonly<Record<string, string | undefined>> = process.env): string {
  if (env.XDG_RUNTIME_DIR) return env.XDG_RUNTIME_DIR;
  const dir = join(tmpdir(), `helm-${uid() ?? "user"}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  assertPrivate(dir, "directory");
  return dir;
}

/** Throws unless `path` is ours: not a symlink, owned by this user, and closed to group and others. */
export function assertPrivate(path: string, kind: "file" | "directory"): void {
  const s = lstatSync(path);
  if (s.isSymbolicLink()) throw new Error(`${path} is a symlink; refusing to trust it`);
  if (kind === "file" ? !s.isFile() : !s.isDirectory()) throw new Error(`${path} is not a ${kind}`);
  const me = uid();
  if (me === undefined) return; // Windows: no POSIX ownership or modes to check
  if (s.uid !== me) throw new Error(`${path} belongs to another user`);
  if (s.mode & 0o077) throw new Error(`${path} is accessible to other users (mode ${(s.mode & 0o777).toString(8)})`);
}

export function writeToken(path: string, secret: string): void {
  rmSync(path, { force: true }); // never write through a planted file or symlink
  writeFileSync(path, secret, { mode: 0o600, flag: "wx" });
  chmodSync(path, 0o600);
}

/** The token of the bridge holding the port, or an error saying why it cannot be trusted. */
export function readTrustedToken(path: string): string {
  assertPrivate(path, "file");
  return readFileSync(path, "utf8").trim();
}

/** A fresh 32-byte nonce for the peer handshake, as 64 hex characters. */
export function newNonce(): string {
  return randomBytes(32).toString("hex");
}

/**
 * What a side sends to prove it knows the secret, for the other side's nonce. The role is part of
 * the message, so a primary's proof can never be replayed as a peer's, or the other way round.
 */
export function peerProof(secret: string, role: "primary" | "peer", nonce: string): string {
  return createHmac("sha256", secret).update(`helm-peer|${role}|${nonce}`).digest("hex");
}

export function proofMatches(got: string, secret: string, role: "primary" | "peer", nonce: string): boolean {
  const want = Buffer.from(peerProof(secret, role, nonce));
  const have = Buffer.from(got);
  return have.length === want.length && timingSafeEqual(have, want);
}
