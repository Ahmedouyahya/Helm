import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { log } from "./log.ts";

/** The cloned Helm folder this bridge runs from, or null (a downloaded bridge file, a checkout without git). */
export function helmFolder(entry: string = fileURLToPath(import.meta.url)): string | null {
  const root = resolve(dirname(entry), "../../..");
  return existsSync(join(root, "scripts/update.mjs")) && existsSync(join(root, ".git")) ? root : null;
}

const OUTPUT_CHARS = 1500;
let running: Promise<{ ok: boolean; text: string }> | null = null;

export const updating = (): boolean => running !== null;

/**
 * Run `npm run update` in the folder this bridge was started from. The request carries nothing: what is
 * run, and where it pulls from (the checkout's own upstream), was fixed when the user cloned Helm.
 */
export function runUpdate(root: string | null = helmFolder()): Promise<{ ok: boolean; text: string }> {
  if (!root)
    return Promise.resolve({
      ok: false,
      text: "This bridge does not run from a cloned Helm folder, so it cannot update itself. Download the newest release instead.",
    });
  running ??= new Promise<{ ok: boolean; text: string }>((done) => {
    log.info("updating Helm", { root });
    let out = "";
    const p = spawn(process.execPath, [join(root, "scripts/update.mjs")], {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    // stdout of this process is the MCP channel: the script's output only goes into the answer
    const add = (b: Buffer) => {
      out = `${out}${b}`.slice(-OUTPUT_CHARS * 4);
    };
    p.stdout.on("data", add);
    p.stderr.on("data", add);
    p.on("error", (e) => done({ ok: false, text: `Could not start the update: ${e.message}` }));
    p.on("close", (code) => {
      // what matters is at the end: the version, or the reason it stopped
      const lines = out.trim().split("\n");
      const why = lines.findLast((l) => l.startsWith("✗"));
      const tail = lines
        .filter((l) => l !== why)
        .slice(-12)
        .join("\n")
        .slice(-OUTPUT_CHARS);
      const text = [why, tail].filter(Boolean).join("\n");
      log.info("update finished", { code });
      done({ ok: code === 0, text: text || `The update ended with code ${code}.` });
    });
  }).finally(() => {
    running = null;
  });
  return running;
}
