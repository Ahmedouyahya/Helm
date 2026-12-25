/**
 * Updates for a server nobody looks at. The extension asks for them too, but only while the browser and its link to
 * the bridge work; this looks by itself, and restarts the runner so that its own code is the new one as well.
 * A new version is a new version number on the branch the folder follows, as for the extension.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { compareVersions } from "@helm/shared";

function git(root: string, ...args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    // never stops to ask for a password: there is nobody to type it
    const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
    execFile("git", args, { cwd: root, env, timeout: 60_000 }, (e, out) => (e ? reject(e) : resolve(out)));
  });
}

/** The version published on the branch this folder follows, when it is newer than `current`. */
export async function published(root: string, current: string): Promise<string | undefined> {
  await git(root, "fetch", "--quiet");
  const { version } = JSON.parse(await git(root, "show", "@{upstream}:package.json")) as { version?: string };
  return version && compareVersions(version, current) > 0 ? version : undefined;
}

export interface Upgrader {
  current: string;
  /** null: not to be updated from here (turned off, or no cloned folder) */
  check: (() => Promise<string | undefined>) | null;
  install(): Promise<{ ok: boolean; text: string }>;
  /** a task runs, or an update is under way */
  busy(): boolean;
  /** the file this process runs */
  entry: string;
  /** does the build at `entry` start at all? */
  starts(): Promise<boolean>;
  restart(): Promise<void>;
  tell(text: string): void;
}

const CHECK_EVERY_MS = 6 * 3600_000;

const hash = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

/** Call every few seconds. */
export function upgrader(o: Upgrader, now: () => number = Date.now) {
  const mine = hash(o.entry);
  let next = now() + 60_000;
  let seen = mine;
  let failed = "";
  let working = false;

  return async (): Promise<void> => {
    if (working) return;
    working = true;
    try {
      if (o.busy()) return;
      if (o.check && now() >= next) {
        next = now() + CHECK_EVERY_MS;
        const version = await o.check();
        if (version) {
          const r = await o.install();
          // said once for each version, not every six hours
          if (!r.ok && failed !== version) {
            failed = version;
            o.tell(`Helm ${version} is out but could not be installed on the server, which stays on ${o.current}.\n${r.text}`);
          }
        }
      }
      // a build that was left alone since the last look, is not this one and starts
      const built = hash(o.entry);
      const settled = built === seen;
      seen = built;
      if (built !== mine && settled && !o.busy() && (await o.starts())) await o.restart();
    } catch (e) {
      // no network, or in the middle of a build: the next look will tell
      console.error(`update: ${(e as Error).message ?? e}`);
    } finally {
      working = false;
    }
  };
}
