#!/usr/bin/env node
// One command from a fresh clone to a working Helm: install, build, add Helm to the agents found
// on this machine, open the browser's extensions page, and wait until the extension connects.
// Usage: npm run quickstart [-- --client auto|opencode|claude-code|cursor|...|print] [-- --browser brave] [-- --port 8788]
//                           [-- --no-open] [-- --no-wait] [-- --wait-seconds 180] [-- --no-build] [-- --dry-run]
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const extDir = join(root, "packages/extension/dist");
const bridgeEntry = join(root, "packages/bridge/dist/index.js");
const argv = process.argv.slice(2);
/** @param {string} n */
const flag = (n) => argv.includes(n);
/** @param {string} n */
const opt = (n) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : undefined;
};
const DRY = flag("--dry-run");
const port = Number(opt("--port") ?? process.env.HELM_PORT ?? 8777);
const win = process.platform === "win32";
const mac = process.platform === "darwin";
const WAIT_MS = Number(opt("--wait-seconds") ?? 180) * 1000;

/** @param {string} msg */
const step = (msg) => console.log(`\n▸ ${msg}`);
/**
 * @param {string} msg
 * @returns {never}
 */
function fail(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}
if (!Number.isInteger(port) || port < 1 || port > 65535) fail(`bad port ${opt("--port")}`);

/**
 * @param {string} cmd
 * @param {string[]} args
 */
function run(cmd, args) {
  const r = spawnSync(cmd, args, { cwd: root, stdio: "inherit", shell: win });
  if (r.error || r.status !== 0) fail(`${cmd} ${args.join(" ")} failed`);
}

/** Is this command on PATH? */
/** @param {string} cmd */
function has(cmd) {
  const r = spawnSync(win ? "where" : "which", [cmd], { stdio: "ignore" });
  return r.status === 0;
}

// ───────── 1. install and build ─────────

if (!flag("--no-build") && !DRY) {
  if (!existsSync(join(root, "node_modules"))) {
    step("Installing dependencies");
    run("npm", ["install", "--no-audit", "--no-fund"]);
  }
  step("Building the bridge and the extension");
  run("npm", ["run", "-s", "build"]);
}

// ───────── 2. add Helm to the agents on this machine ─────────

step("Adding Helm to the agents on this machine");
{
  // setup.mjs knows every supported client (OpenCode, Claude Code, Claude Desktop, Cursor, Windsurf,
  // VS Code, Gemini CLI, Zed, Cline, Codex); "auto" sets up each one it finds, or prints the entry
  const args = [join(root, "scripts/setup.mjs"), "--client", opt("--client") ?? "auto", "--quiet", "--port", String(port)];
  if (DRY) args.push("--dry-run");
  const config = opt("--config");
  if (config) args.push("--config", config);
  const r = spawnSync(process.execPath, args, { stdio: "inherit" });
  if (r.status !== 0) fail("could not add Helm to an agent; see the message above");
}

// ───────── 3. the browser ─────────

const BROWSERS = [
  { key: "brave", name: "Brave", bins: ["brave-browser", "brave"], app: "Brave Browser", url: "brave://extensions" },
  { key: "chrome", name: "Chrome", bins: ["google-chrome", "google-chrome-stable"], app: "Google Chrome", url: "chrome://extensions" },
  { key: "chromium", name: "Chromium", bins: ["chromium", "chromium-browser"], app: "Chromium", url: "chrome://extensions" },
  { key: "edge", name: "Edge", bins: ["microsoft-edge", "microsoft-edge-stable"], app: "Microsoft Edge", url: "edge://extensions" },
  { key: "vivaldi", name: "Vivaldi", bins: ["vivaldi", "vivaldi-stable"], app: "Vivaldi", url: "vivaldi://extensions" },
];

function findBrowser() {
  const want = opt("--browser")?.toLowerCase();
  for (const b of BROWSERS) {
    if (want && b.key !== want) continue;
    if (mac) {
      if (existsSync(`/Applications/${b.app}.app`)) return { ...b, launch: ["open", "-a", b.app, b.url] };
    } else if (!win) {
      const bin = b.bins.find(has);
      if (bin) return { ...b, launch: [bin, b.url] };
    }
  }
  return null;
}

/** Put text on the clipboard if a tool for it exists. */
/** @param {string} text */
function toClipboard(text) {
  const tools = win
    ? [["clip"]]
    : mac
      ? [["pbcopy"]]
      : [["wl-copy"], ["xclip", "-selection", "clipboard"], ["xsel", "--clipboard", "--input"]];
  for (const [cmd, ...args] of tools) {
    if (!cmd || !has(cmd)) continue;
    const r = spawnSync(cmd, args, { input: text, stdio: ["pipe", "ignore", "ignore"], timeout: 3000 });
    if (r.status === 0) return true;
  }
  return false;
}

async function health() {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) });
    return /** @type {{ extension?: boolean }} */ (await r.json());
  } catch {
    return null;
  }
}

step("Add the extension to your browser (one time)");
const browser = findBrowser();
const page = browser?.url ?? "chrome://extensions";
const copied = !DRY && toClipboard(extDir);
console.log(`  1. On ${page}, turn on "Developer mode" (top right).
  2. Click "Load unpacked" and choose this folder${copied ? " (its path is on your clipboard)" : ""}:
       ${extDir}`);

const already = DRY ? null : await health();
if (already?.extension) console.log("\n✓ The extension is already loaded and connected.");
else if (!DRY) {
  if (browser && !flag("--no-open")) {
    console.log(`\n  Opening ${page} in ${browser.name}.`);
    const [cmd, ...args] = browser.launch;
    if (cmd)
      spawn(cmd, args, { detached: true, stdio: "ignore" })
        .on("error", () => {})
        .unref();
  }
  if (!flag("--no-wait") && existsSync(bridgeEntry)) await waitForExtension(already !== null);
}

/**
 * Wait until the extension reports in. A bridge is needed for it to connect to: the agent's if
 * one is running, else a temporary one that is stopped again here.
 */
/** @param {boolean} bridgeRunning */
async function waitForExtension(bridgeRunning) {
  const own = bridgeRunning
    ? null
    : spawn(process.execPath, [bridgeEntry], { stdio: ["pipe", "ignore", "ignore"], env: { ...process.env, HELM_PORT: String(port) } });
  const stop = () => own?.kill();
  process.on("exit", stop);
  process.on("SIGINT", () => process.exit(130));
  process.stdout.write("\n  Waiting for the extension to connect (Ctrl+C to skip) ");
  const t0 = Date.now();
  let ok = false;
  while (Date.now() - t0 < WAIT_MS) {
    if ((await health())?.extension) {
      ok = true;
      break;
    }
    process.stdout.write(".");
    await new Promise((r) => setTimeout(r, 1000));
  }
  stop();
  console.log(
    ok
      ? "\n✓ The extension is connected."
      : "\n! The extension did not connect yet. Load it as described above; it connects by itself once an agent is running.",
  );
}

// ───────── 4. what to do now ─────────

console.log(`
Done. To use it:
  1. Restart your agent so it starts Helm (another client later: npm run setup -- --list).
  2. Click the Helm icon in the browser toolbar (or press Alt+Shift+H) to open the panel.
  3. Ask your agent: "Open example.com with Helm and tell me what's there."
`);
