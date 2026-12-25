/** The server's browser: Helm loaded, a profile of its own that keeps the logins, started again if it dies. */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function browserArgs(profile: string, extension: string, headful: boolean): string[] {
  return [
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-sync",
    `--disable-extensions-except=${extension}`,
    `--load-extension=${extension}`,
    "--window-size=1280,900",
    ...(headful ? [] : ["--headless=new"]),
    "about:blank",
  ];
}

const RESTART_MS = 3000;

export function startBrowser(path: string, stateDir: string, extension: string, headful: boolean): () => Promise<void> {
  if (!existsSync(join(extension, "manifest.json"))) throw new Error(`No built extension in ${extension}. Run: npm run build`);
  const profile = join(stateDir, "profile");
  const prefs = join(profile, "Default", "Preferences");
  if (!existsSync(prefs)) {
    mkdirSync(join(profile, "Default"), { recursive: true, mode: 0o700 });
    // without developer mode the browser turns an unpacked extension off when it reloads
    writeFileSync(prefs, JSON.stringify({ extensions: { ui: { developer_mode: true } } }));
  }
  let child: ChildProcess;
  let stopping = false;
  let timer: NodeJS.Timeout | undefined;
  const signal = (sig: NodeJS.Signals) => {
    try {
      if (child.pid) process.kill(-child.pid, sig);
    } catch {
      // already gone
    }
  };
  const start = () => {
    child = spawn(path, browserArgs(profile, extension, headful), { stdio: "ignore", detached: true });
    child.on("error", (e) => console.error(`browser: ${e.message}`));
    child.on("close", (code) => {
      if (stopping) return;
      console.error(`browser ended (${code}); starting it again`);
      signal("SIGKILL");
      timer = setTimeout(start, RESTART_MS);
    });
  };
  start();
  return async () => {
    stopping = true;
    clearTimeout(timer);
    // a browser ended by a signal has no exit code, and will not close a second time
    if (child.exitCode !== null || child.signalCode !== null) return;
    const closed = new Promise((r) => child.once("close", r));
    signal("SIGTERM");
    const force = setTimeout(() => signal("SIGKILL"), 3000);
    await closed;
    clearTimeout(force);
  };
}
