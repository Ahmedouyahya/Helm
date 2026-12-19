#!/usr/bin/env node
// Builds the files a release ships, into release/: the extension as a zip to unpack and load, and
// the bridge as one file that needs only Node.
// Usage: npm run package
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const out = join(root, "release");
const extDir = join(root, "packages/extension/dist");
const win = process.platform === "win32";

/**
 * @param {string} cmd
 * @param {string[]} args
 * @param {string} cwd
 */
const run = (cmd, args, cwd) => spawnSync(cmd, args, { cwd, stdio: "inherit", shell: win }).status === 0;

if (!run("npm", ["run", "-s", "build"], root)) process.exit(1);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const zip = join(out, `helm-extension-${version}.zip`);
// zip where it exists; bsdtar (macOS, Windows) writes zip too
const zipped = run("zip", ["-qr", zip, ".", "-x", "*.map"], extDir) || run("tar", ["-a", "-cf", zip, "--exclude=*.map", "."], extDir);
if (!zipped || !existsSync(zip)) {
  console.error("✗ could not create the zip: install zip (or use bsdtar)");
  process.exit(1);
}
const bridge = join(out, `helm-bridge-${version}.mjs`);
copyFileSync(join(root, "packages/bridge/dist/index.js"), bridge);
console.log(`release/\n  ${zip}\n  ${bridge}`);
