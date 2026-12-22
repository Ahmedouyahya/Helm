#!/usr/bin/env node
// Builds the files a release ships, into release/: the extension for Chromium as a zip to unpack and
// load, for Firefox as an .xpi, and the bridge as one file that needs only Node.
// Usage: npm run package
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const out = join(root, "release");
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

/**
 * Zip a build folder. zip where it exists; bsdtar (macOS, Windows) writes zip too.
 * @param {string} dir under packages/extension
 * @param {string} name
 */
function pack(dir, name) {
  const from = join(root, "packages/extension", dir);
  const zip = join(out, `${name}.zip`);
  // pair.json holds this user's own secret (scripts/pair.mjs): it must not reach anybody else
  const zipped =
    run("zip", ["-qr", zip, ".", "-x", "*.map", "pair.json"], from) ||
    run("tar", ["-a", "-cf", zip, "--exclude=*.map", "--exclude=pair.json", "."], from);
  if (!zipped || !existsSync(zip)) {
    console.error("✗ could not create the zip: install zip (or use bsdtar)");
    process.exit(1);
  }
  // file names are stored as they are, so this finds it whichever program made the file
  if (readFileSync(zip).includes("pair.json")) {
    rmSync(zip, { force: true });
    console.error(`✗ ${name} held pair.json, which is private to this computer; it was not packaged`);
    process.exit(1);
  }
  return zip;
}
const zip = pack("dist", `helm-extension-${version}`);
// an .xpi is a zip; it is unsigned, so Firefox loads it as a temporary add-on until Mozilla signs it (docs/FIREFOX.md)
const xpi = join(out, `helm-firefox-${version}.xpi`);
renameSync(pack("dist-firefox", `helm-firefox-${version}`), xpi);
const bridge = join(out, `helm-bridge-${version}.mjs`);
copyFileSync(join(root, "packages/bridge/dist/index.js"), bridge);
console.log(`release/\n  ${zip}\n  ${xpi}\n  ${bridge}`);
