#!/usr/bin/env node
// Adds Helm to an agent's MCP configuration. Helm is a plain stdio MCP server, so any MCP client
// can use it; this script knows where the common ones keep their config and edits only Helm's entry.
//
//   npm run setup -- --client <id>      add Helm to one client (see --list)
//   npm run setup -- --client auto      add Helm to every client found on this machine
//   npm run setup -- --client print     print the entry to paste anywhere else
//   npm run setup -- --firefox          the same, for Helm in Firefox (the bridge accepts it only when told to)
//   other flags: --dry-run  --remove  --port 8788  --config /path/to/config  --quiet  --list
//
// JSON configs are edited with jsonc-parser (comments and formatting kept), checked so nothing but
// the helm entry changes, backed up, and written atomically. A file that does not parse is left alone.
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { applyEdits, modify, parse, printParseErrorCode } from "jsonc-parser";

const root = fileURLToPath(new URL("..", import.meta.url));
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
const REMOVE = flag("--remove");
// quickstart prints the next steps itself
const QUIET = flag("--quiet");
const port = Number(opt("--port") ?? process.env.HELM_PORT ?? 8777);
if (!Number.isInteger(port) || port < 1 || port > 65535) fail(`bad port ${opt("--port")}`);
/** Helm calls can take up to this long (approvals, waits, watches); clients that allow it get a longer request timeout. */
const TIMEOUT_MS = 180_000;
/** Firefox gives extensions a random origin, so the bridge accepts it only when told to (see SECURITY.md). */
const FIREFOX = flag("--firefox");
/** @type {Record<string, string> | undefined} */
const env =
  port !== 8777 || FIREFOX
    ? { ...(port !== 8777 ? { HELM_PORT: String(port) } : {}), ...(FIREFOX ? { HELM_FIREFOX: "1" } : {}) }
    : undefined;

/**
 * @param {string} msg
 * @returns {never}
 */
function fail(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

const home = homedir();
const win = process.platform === "win32";
const mac = process.platform === "darwin";
const xdg = process.env.XDG_CONFIG_HOME || join(home, ".config");
const appData = process.env.APPDATA || join(home, "AppData", "Roaming");
/** The per-user application config folder of this OS. */
const appDir = (/** @type {string} */ name) =>
  win ? join(appData, name) : mac ? join(home, "Library", "Application Support", name) : join(xdg, name);

/** A stdio server in the common shape (Claude Desktop, Cursor, Windsurf, Gemini CLI, Cline, ...). */
const common = () => ({ command: "node", args: [bridgeEntry], ...(env ? { env } : {}) });

/**
 * @typedef {{ name: string, kind: "json", files: () => string[], path: string[], entry: () => unknown, detect?: () => boolean, note?: string }} JsonClient
 * @typedef {{ name: string, kind: "cli" | "toml" | "print", detect?: () => boolean, note?: string, files?: () => string[] }} OtherClient
 * @type {Record<string, JsonClient | OtherClient>}
 */
const CLIENTS = {
  opencode: {
    name: "OpenCode",
    kind: "json",
    files: () => [join(xdg, "opencode", "opencode.jsonc"), join(xdg, "opencode", "opencode.json")],
    path: ["mcp", "servers", "helm"],
    // same shape as packages/shared/src/opencode.ts (kept dependency-free so setup runs before a build)
    entry: () => ({
      type: "local",
      command: ["node", bridgeEntry],
      enabled: true,
      timeout: TIMEOUT_MS,
      ...(env ? { environment: env } : {}),
    }),
    detect: () => has("opencode") || existsSync(join(xdg, "opencode")),
  },
  "claude-code": { name: "Claude Code", kind: "cli", detect: () => has("claude") },
  "claude-desktop": {
    name: "Claude Desktop",
    kind: "json",
    files: () => [join(appDir("Claude"), "claude_desktop_config.json")],
    path: ["mcpServers", "helm"],
    entry: common,
    detect: () => existsSync(appDir("Claude")),
  },
  cursor: {
    name: "Cursor",
    kind: "json",
    files: () => [join(home, ".cursor", "mcp.json")],
    path: ["mcpServers", "helm"],
    entry: common,
    detect: () => existsSync(join(home, ".cursor")),
  },
  windsurf: {
    name: "Windsurf",
    kind: "json",
    files: () => [join(home, ".codeium", "windsurf", "mcp_config.json")],
    path: ["mcpServers", "helm"],
    entry: common,
    detect: () => existsSync(join(home, ".codeium", "windsurf")),
  },
  vscode: {
    name: "VS Code (Copilot agent mode)",
    kind: "json",
    files: () => [join(appDir("Code"), "User", "mcp.json")],
    path: ["servers", "helm"],
    entry: () => ({ type: "stdio", ...common() }),
    detect: () => existsSync(join(appDir("Code"), "User")),
  },
  gemini: {
    name: "Gemini CLI",
    kind: "json",
    files: () => [join(home, ".gemini", "settings.json")],
    path: ["mcpServers", "helm"],
    entry: () => ({ ...common(), timeout: TIMEOUT_MS }),
    // ~/.gemini alone can be Antigravity's: the CLI is there when it has its own settings or command
    detect: () => has("gemini") || existsSync(join(home, ".gemini", "settings.json")),
  },
  antigravity: {
    name: "Google Antigravity",
    kind: "json",
    files: () => [join(home, ".gemini", "antigravity", "mcp_config.json")],
    path: ["mcpServers", "helm"],
    entry: common,
    detect: () => has("antigravity") || existsSync(join(home, ".gemini", "antigravity")),
  },
  zed: {
    name: "Zed",
    kind: "json",
    files: () => [mac || win ? join(appDir("Zed"), "settings.json") : join(xdg, "zed", "settings.json")],
    path: ["context_servers", "helm"],
    entry: () => ({ source: "custom", ...common() }),
    detect: () => existsSync(mac || win ? appDir("Zed") : join(xdg, "zed")),
  },
  cline: {
    name: "Cline (VS Code)",
    kind: "json",
    files: () => [join(appDir("Code"), "User", "globalStorage", "saoudrizwan.claude-dev", "settings", "cline_mcp_settings.json")],
    path: ["mcpServers", "helm"],
    entry: () => ({ ...common(), disabled: false, timeout: TIMEOUT_MS / 1000 }),
    detect: () => existsSync(join(appDir("Code"), "User", "globalStorage", "saoudrizwan.claude-dev")),
  },
  codex: {
    name: "Codex CLI",
    kind: "toml",
    files: () => [join(process.env.CODEX_HOME || join(home, ".codex"), "config.toml")],
    detect: () => has("codex") || existsSync(process.env.CODEX_HOME || join(home, ".codex")),
  },
  goose: {
    name: "Goose",
    kind: "print",
    note: "Run `goose configure`, choose Add Extension, Command-line Extension, and give it the command below.",
    detect: () => has("goose"),
  },
  print: { name: "any other MCP client", kind: "print" },
};

if (flag("--list")) {
  for (const [id, c] of Object.entries(CLIENTS)) {
    const where = "files" in c && c.files ? ` (${c.files()[0]})` : c.kind === "cli" ? " (claude mcp add)" : "";
    console.log(`  ${id.padEnd(15)} ${c.name}${where}${c.detect?.() ? "  · found" : ""}`);
  }
  process.exit(0);
}

// --config names one OpenCode file (the original meaning of the flag); without it, set up what is installed
const asked = opt("--client") ?? (opt("--config") ? "opencode" : "auto");
/** @type {string[]} */
let ids;
if (asked === "auto") {
  ids = Object.keys(CLIENTS).filter((id) => id !== "print" && id !== "goose" && CLIENTS[id]?.detect?.());
  if (!ids.length) {
    console.log("No known MCP client found. Add this server to your agent's MCP config:\n");
    ids = ["print"];
  } else if (!QUIET) console.log(`Found: ${ids.map((id) => CLIENTS[id]?.name).join(", ")}`);
} else {
  ids = asked.split(",").map((s) => s.trim());
  for (const id of ids) if (!CLIENTS[id]) fail(`unknown client "${id}". Known: ${Object.keys(CLIENTS).join(", ")} (or auto)`);
}

if (!REMOVE && !existsSync(bridgeEntry) && !ids.every((id) => CLIENTS[id]?.kind === "print"))
  console.warn(`! ${bridgeEntry} does not exist yet; run npm run build before starting your agent.`);

for (const id of ids) {
  const c = /** @type {JsonClient | OtherClient} */ (CLIENTS[id]);
  if (c.kind === "print") printEntry(c);
  else if (c.kind === "cli") claudeCode();
  else if (c.kind === "toml") codex(c);
  else editJson(/** @type {JsonClient} */ (c));
}
if (!REMOVE && !QUIET && !ids.every((id) => id === "print")) console.log(next(ids.map((id) => CLIENTS[id]?.name).join(" / ")));

// ───────── clients ─────────

/** Is this command on PATH? @param {string} cmd */
function has(cmd) {
  return spawnSync(win ? "where" : "which", [cmd], { stdio: "ignore" }).status === 0;
}

/** The bridge's environment as NAME=value. */
function envPairs() {
  return Object.entries(env ?? {}).map(([k, v]) => `${k}=${v}`);
}

/** @param {string} agent */
function next(agent) {
  const load = FIREFOX
    ? `  1. Load the extension: open about:debugging#/runtime/this-firefox, click "Load Temporary Add-on" and pick
     ${join(root, "packages/extension/dist-firefox/manifest.json")}
     Firefox forgets a temporary add-on when it closes; docs/FIREFOX.md shows how to keep it.`
    : `  1. Load the extension once: open brave://extensions (or chrome://extensions), turn on Developer mode,
     click "Load unpacked" and pick ${join(root, "packages/extension/dist")}`;
  return `
Next:
${load}
  2. Restart ${agent}. It starts the Helm bridge on 127.0.0.1:${port}; the Helm panel shows "Live".
  3. Ask your agent: "Open example.com with Helm and tell me what's there."`;
}

/** @param {{ name: string, note?: string }} c */
function printEntry(c) {
  console.log(JSON.stringify({ mcpServers: { helm: common() } }, null, 2));
  console.error(
    [
      "",
      c.note ?? "Paste the helm entry into your client's MCP servers. The shape above (command, args, env) is what most clients read.",
      `Command: node ${bridgeEntry}${env ? `  (environment: ${envPairs().join(" ")})` : ""}`,
      "Helm calls can take up to 180 s (approvals, waits): raise the client's MCP request timeout if it is shorter.",
    ].join("\n"),
  );
}

function claudeCode() {
  const args = REMOVE
    ? ["mcp", "remove", "--scope", "user", "helm"]
    : ["mcp", "add", "--scope", "user", "helm", ...envPairs().flatMap((p) => ["-e", p]), "--", "node", bridgeEntry];
  console.log(`${DRY ? "Would run" : "Running"}: claude ${args.join(" ")}`);
  if (DRY) return;
  // adding twice is an error in the CLI: drop an earlier entry first, so setup can be re-run
  if (!REMOVE) spawnSync("claude", ["mcp", "remove", "--scope", "user", "helm"], { stdio: "ignore", shell: win });
  // on Windows the CLI is a .cmd shim, which only a shell can start
  const r = spawnSync("claude", win ? args.map((a) => (/\s/.test(a) ? `"${a}"` : a)) : args, { stdio: "inherit", shell: win });
  if (r.error) fail(`could not run the claude CLI (${r.error.message}). Install Claude Code, or run the command above yourself.`);
  if (r.status !== 0)
    fail(`claude exited with ${r.status}. If Helm is already added, remove it first: npm run setup -- --client claude-code --remove`);
  if (!REMOVE) console.log("  Claude Code waits 60 s per tool call by default; for long watches start it with MCP_TOOL_TIMEOUT=180000.");
}

/** The file to edit: --config, else the first existing candidate, else the first candidate. @param {() => string[]} files */
function pick(files) {
  // --config names one file, so it only applies when one client is being set up
  const explicit =
    (ids.length === 1 ? opt("--config") : undefined) ?? (files === CLIENTS.opencode?.files ? process.env.OPENCODE_CONFIG : undefined);
  const f = explicit ?? files().find((x) => existsSync(x)) ?? /** @type {string} */ (files()[0]);
  // edit the real file behind a symlink (managed dotfiles), so the link survives the atomic rename
  return existsSync(f) ? realpathSync(f) : f;
}

/**
 * @param {string} text
 * @param {string} file
 * @returns {any}
 */
function parseStrict(text, file) {
  /** @type {import("jsonc-parser").ParseError[]} */
  const errors = [];
  const value = parse(text, errors, { allowTrailingComma: true, disallowComments: false });
  if (errors.length)
    fail(
      `${file} is not valid JSONC (${errors[0] ? printParseErrorCode(errors[0].error) : "unknown"} at offset ${errors[0]?.offset}); not touching it.`,
    );
  return value ?? {};
}

/** Only +/- lines: never echo the rest of the config (it may hold keys for other servers). @param {string} before @param {string} after */
function changedLines(before, after) {
  const a = before.split("\n");
  const b = after.split("\n");
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length - 1;
  let eb = b.length - 1;
  while (ea >= s && eb >= s && a[ea] === b[eb]) {
    ea--;
    eb--;
  }
  return [...a.slice(s, ea + 1).map((l) => `- ${l}`), ...b.slice(s, eb + 1).map((l) => `+ ${l}`)].join("\n");
}

/** Back up, then replace atomically with the same permissions. @param {string} file @param {string} text */
function write(file, text) {
  const exists = existsSync(file);
  mkdirSync(dirname(file), { recursive: true });
  const mode = exists ? statSync(file).mode & 0o777 : 0o600;
  if (exists) {
    const backup = `${file}.bak-helm-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    copyFileSync(file, backup);
    chmodSync(backup, mode);
    console.log(`✓ Backup: ${backup}`);
  }
  const tmp = `${file}.helm-tmp-${process.pid}`;
  writeFileSync(tmp, text, { mode });
  renameSync(tmp, file);
}

/** @param {JsonClient} c */
function editJson(c) {
  const file = pick(c.files);
  const exists = existsSync(file);
  const before = exists
    ? readFileSync(file, "utf8")
    : c === CLIENTS.opencode
      ? '{\n  "$schema": "https://opencode.ai/config.json"\n}\n'
      : "{}\n";
  const cfg = parseStrict(before, file);
  if (typeof cfg !== "object" || Array.isArray(cfg)) fail(`${file} does not hold a JSON object; not touching it.`);

  let path = c.path;
  // OpenCode v1 configs put servers directly under mcp
  if (c === CLIENTS.opencode && cfg.mcp && typeof cfg.mcp === "object" && !cfg.mcp.servers)
    if (Object.values(cfg.mcp).some((v) => v && typeof v === "object" && "type" in v)) path = ["mcp", "helm"];
  /** @param {any} o */
  const at = (o) => path.reduce((x, k) => (x && typeof x === "object" ? x[k] : undefined), o);
  const target = REMOVE ? undefined : c.entry();
  if (isDeepStrictEqual(at(cfg), target)) {
    console.log(
      REMOVE ? `✓ ${c.name}: Helm is not in ${file}; nothing to remove.` : `✓ ${c.name}: ${file} already has Helm; nothing to change.`,
    );
    return;
  }
  const fmt = { formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" } };
  let after = applyEdits(before, modify(before, path, target, fmt));
  // removing the last server leaves an empty table behind ("context_servers": {}): drop that too
  if (REMOVE && path.length > 1) {
    const parent = path.slice(0, -1);
    const left = parent.reduce((x, k) => (x && typeof x === "object" ? x[k] : undefined), parse(after));
    if (left && typeof left === "object" && !Object.keys(left).length) after = applyEdits(after, modify(after, parent, undefined, fmt));
  }
  const result = parseStrict(after, "the edited config");
  // everything except the helm entry must be untouched
  /** @param {any} o */
  const strip = (o) => {
    const copy = structuredClone(o);
    const parents = [];
    let p = copy;
    for (const k of path.slice(0, -1)) {
      parents.push([p, k]);
      p = p?.[k];
    }
    if (p && typeof p === "object") delete p.helm;
    for (const [obj, k] of parents.reverse()) if (obj?.[k] && typeof obj[k] === "object" && !Object.keys(obj[k]).length) delete obj[k];
    return copy;
  };
  if (!isDeepStrictEqual(strip(cfg), strip(result)))
    fail(`the edit to ${file} would change more than ${path.join(".")}; aborting without writing.`);
  if (!isDeepStrictEqual(at(result), target)) fail(`the edit to ${file} did not produce the expected entry; aborting without writing.`);
  console.log(`${DRY ? "Would change" : "Changing"} ${file} (${c.name}, ${path.join(".")}):\n${changedLines(before, after)}`);
  if (DRY) return;
  write(file, after);
  console.log(`✓ ${REMOVE ? "Removed Helm from" : "Added Helm to"} ${c.name}`);
}

/** Codex keeps servers in TOML. Helm's table is replaced or appended as a block; nothing else is touched. @param {OtherClient} c */
function codex(c) {
  const file = pick(/** @type {() => string[]} */ (c.files));
  const before = existsSync(file) ? readFileSync(file, "utf8") : "";
  const q = (/** @type {string} */ s) => JSON.stringify(s);
  const block = REMOVE
    ? ""
    : [
        "[mcp_servers.helm]",
        `command = "node"`,
        `args = [${q(bridgeEntry)}]`,
        `tool_timeout_sec = ${TIMEOUT_MS / 1000}`,
        ...(env
          ? [
              `env = { ${Object.entries(env)
                .map(([k, v]) => `${k} = ${q(v)}`)
                .join(", ")} }`,
            ]
          : []),
        "",
      ].join("\n");
  // the helm table and its sub-tables run until the next table that is not one of them
  const lines = before.split("\n");
  const start = lines.findIndex((l) => /^\s*\[mcp_servers\.helm\]\s*$/.test(l));
  let after;
  if (start < 0) {
    if (REMOVE) return void console.log(`✓ ${c.name}: Helm is not in ${file}; nothing to remove.`);
    after = `${before}${before && !before.endsWith("\n") ? "\n" : ""}${before.trim() ? "\n" : ""}${block}`;
  } else {
    let end = start + 1;
    while (end < lines.length && !/^\s*\[(?!mcp_servers\.helm[.\]])/.test(/** @type {string} */ (lines[end]))) end++;
    const rest = [...lines.slice(0, start), ...(block ? block.trimEnd().split("\n").concat("") : []), ...lines.slice(end)];
    after = rest.join("\n").replace(/\n{3,}/g, "\n\n");
  }
  if (after === before) return void console.log(`✓ ${c.name}: ${file} already has Helm; nothing to change.`);
  console.log(`${DRY ? "Would change" : "Changing"} ${file} (${c.name}, [mcp_servers.helm]):\n${changedLines(before, after)}`);
  if (DRY) return;
  write(file, after);
  console.log(`✓ ${REMOVE ? "Removed Helm from" : "Added Helm to"} ${c.name}`);
}
