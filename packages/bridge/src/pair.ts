import { createHmac, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readTrustedToken, writeToken } from "./hub/token.ts";
import { log } from "./log.ts";

/**
 * Pairing without a code to type. The build puts one secret per user in Helm's config folder and a copy in the
 * extension's folder; both can only be read by that user. The extension proves it has the copy, which a program of
 * another account on this computer cannot, although it can claim any Origin it likes.
 *
 * An extension from before pairing cannot prove anything, so the proof is only required once one was given:
 * updating never cuts off the browser that is connected.
 */

/** Where Helm keeps what belongs to this user (scripts/pair.mjs has the same rule for the build). */
export function configDir(env: Readonly<Record<string, string | undefined>> = process.env, platform: string = process.platform): string {
  if (env.HELM_CONFIG_DIR) return env.HELM_CONFIG_DIR;
  if (platform === "win32" && env.APPDATA) return join(env.APPDATA, "helm");
  return join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "helm");
}

/** What the extension sends: the secret itself never goes to whatever holds the port. */
export function pairProof(token: string, nonce: string): string {
  return createHmac("sha256", token).update(`helm-ext|${nonce}`).digest("hex");
}

/** Is this the answer to `nonce` of somebody who knows the secret? */
export const proves = (proof: string | null, secret: string, nonce: string) => same(proof ?? "", pairProof(secret, nonce));

export class Pairing {
  private warned = false;

  constructor(private readonly dir: string = configDir()) {}

  /** The secret, read each time: a build may make it while this bridge runs. */
  token(): string | undefined {
    const path = join(this.dir, "token");
    if (!existsSync(path)) return undefined;
    try {
      return readTrustedToken(path) || undefined;
    } catch (e) {
      if (!this.warned) log.warn("not using the pairing token", { error: String((e as Error).message ?? e) });
      this.warned = true;
      return undefined;
    }
  }

  /** An extension proved itself before, so every one has to. */
  get needed(): boolean {
    return existsSync(join(this.dir, "paired")) && this.token() !== undefined;
  }

  /** Does one of these answers to `nonce` come from this user's extension? */
  accepts(proofs: (string | null)[], nonce: string): boolean {
    const token = this.token();
    return token !== undefined && proofs.some((p) => proves(p, token, nonce));
  }

  /** Remember that pairing works here. */
  settle(): void {
    if (this.needed) return;
    try {
      writeToken(join(this.dir, "paired"), "1");
      log.info("the extension is paired with this bridge");
    } catch (e) {
      log.warn("could not remember the pairing", { error: String((e as Error).message ?? e) });
    }
  }
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
