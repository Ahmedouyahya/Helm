import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import type { SessionInfo } from "@helm/shared";
import { log } from "./log.ts";

/**
 * An update replaces the file this bridge was started from, and the agent would go on with the old bridge until it
 * is restarted. So the bridge replaces itself: when nothing is going on, the process becomes the new version
 * (execve). It keeps its id and its pipes to the agent, which does not notice; what the agent sends meanwhile waits
 * in the pipe. Where that is not possible (Windows, Node before 22.15) the old bridge goes on, as it always did.
 */

const POLL_MS = 2_000;
/** Nothing was asked for this long: the swap takes well under a second. */
const QUIET_MS = 3_000;
const TRY_MS = 15_000;
const CARRIED = "HELM_CARRIED";

/** What the new process has to know to be the same session: the tabs and watches of the agent belong to it. */
export interface Carried {
  session: SessionInfo;
  /** the sessions the extension was told about */
  sessions: string[];
}

/** What the process before this one handed over, if there was one. Not left for programs this one starts. */
export function takeCarried(env: Record<string, string | undefined> = process.env): Carried | undefined {
  const raw = env[CARRIED];
  delete env[CARRIED];
  if (!raw) return undefined;
  try {
    const c = JSON.parse(raw) as Partial<Carried>;
    const s = c.session;
    if (typeof s?.id !== "string" || typeof s.label !== "string" || !Array.isArray(c.sessions)) return undefined;
    return { session: { id: s.id, label: s.label }, sessions: c.sessions.filter((x) => typeof x === "string") };
  } catch {
    return undefined;
  }
}

/** How busy the MCP side is. */
export interface Load {
  active: number;
  /** when the last call ended */
  last: number;
}

export interface RenewOptions {
  /** the file this process runs */
  entry: string;
  load: Load;
  /** calls of other sessions, or an update in progress */
  busy(): boolean;
  carried(): Carried;
  stop(): Promise<void>;
  /** the swap did not work: go on as before */
  start(): Promise<unknown>;
}

export function renewWhenBuilt(o: RenewOptions): void {
  if (typeof process.execve !== "function") return;
  const hash = () => createHash("sha256").update(readFileSync(o.entry)).digest("hex");
  const stamp = () => {
    const s = statSync(o.entry);
    return `${s.ino} ${s.size} ${s.mtimeMs}`;
  };
  let mine: string;
  let seen: string;
  try {
    seen = stamp();
    mine = hash();
  } catch {
    return;
  }
  /** a build that is complete, starts, and is not this one */
  let next = "";
  let settling = "";
  let refused = "";
  let working = false;
  // half a message read here would be lost to the new process
  let partial = false;
  process.stdin.on("data", (b: Buffer | string) => {
    partial = !b.toString().endsWith("\n");
  });

  const look = async () => {
    const now = stamp();
    if (now !== seen) {
      seen = now;
      next = "";
      settling = hash();
      return;
    }
    if (settling) {
      // written, and left alone since the last look
      const built = settling;
      settling = "";
      if (built === mine || built === refused) return;
      if (await starts(o.entry)) next = built;
      else {
        refused = built;
        log.warn("the new bridge does not start; going on with this one");
      }
    }
    if (next && !o.load.active && !o.busy() && Date.now() - o.load.last > QUIET_MS) await swap();
  };

  const swap = async () => {
    process.stdin.pause();
    await new Promise((r) => setTimeout(r, 50));
    const clear = () => !partial && !process.stdin.readableLength && !process.stdout.writableLength && !o.load.active && !o.busy();
    if (!clear()) {
      process.stdin.resume();
      return;
    }
    const env = { ...process.env, [CARRIED]: JSON.stringify(o.carried()) };
    log.info("a newer bridge was built: switching to it");
    await o.stop().catch(() => {});
    try {
      process.execve?.(process.execPath, [process.execPath, ...process.execArgv, ...process.argv.slice(1)], env);
    } catch (e) {
      log.error("could not switch to the new bridge", { error: String((e as Error).message ?? e) });
    }
    refused = next;
    next = "";
    await o.start().catch(() => {});
    process.stdin.resume();
  };

  setInterval(() => {
    if (working) return;
    working = true;
    void look()
      // in the middle of a build the file is not there
      .catch(() => {})
      .finally(() => {
        working = false;
      });
  }, POLL_MS).unref();
}

/** Does this file run as a bridge at all? The Node it would run on may be gone too, after a system update. */
function starts(entry: string): Promise<boolean> {
  return new Promise((done) => {
    execFile(process.execPath, [entry, "--version"], { timeout: TRY_MS, windowsHide: true }, (e, out) =>
      done(!e && /^\d+\.\d+\.\d+/.test(String(out))),
    );
  });
}
