#!/usr/bin/env node
// Update a cloned Helm to the newest version: pull, install, rebuild.
// Usage: npm run update [-- --check]   (--check only says whether there is something newer)
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const win = process.platform === "win32";
const CHECK = process.argv.includes("--check");
const version = () => JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;

/**
 * @param {string} cmd
 * @param {string[]} args
 * @param {boolean} [quiet]
 */
function run(cmd, args, quiet = false) {
  const r = spawnSync(cmd, args, { cwd: root, encoding: "utf8", stdio: quiet ? "pipe" : "inherit", shell: win && cmd === "npm" });
  return { ok: r.status === 0, out: String(r.stdout ?? "").trim(), err: String(r.stderr ?? "").trim() };
}
/**
 * @param {string} msg
 * @returns {never}
 */
function fail(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

if (!existsSync(join(root, ".git")))
  fail("This copy of Helm is not a git checkout. Download the newest release instead: https://github.com/Ahmedouyahya/Helm/releases");

const before = version();
if (!run("git", ["fetch", "--quiet"], true).ok) fail("git fetch failed (no network, or no remote).");
const count = run("git", ["rev-list", "--count", "HEAD..@{upstream}"], true);
if (!count.ok) fail("This branch has no upstream to update from. Check out main, or set one with git branch --set-upstream-to.");
const behind = Number(count.out);
if (!behind) {
  console.log(`✓ Helm ${before} is up to date.`);
  process.exit(0);
}
if (CHECK) {
  console.log(`Helm ${before}: ${behind} newer commit${behind === 1 ? "" : "s"} available. Run npm run update to install.`);
  process.exit(0);
}
// local edits are the user's: never stash or overwrite them
if (run("git", ["status", "--porcelain", "--untracked-files=no"], true).out)
  fail("You have local changes. Commit or stash them, then run npm run update again.");
console.log(`▸ Updating Helm (${behind} new commit${behind === 1 ? "" : "s"})`);
const old = run("git", ["rev-parse", "HEAD"], true).out;
if (!run("git", ["pull", "--ff-only"]).ok) fail("git pull could not fast-forward. Resolve it by hand, then run npm run build.");
const install = () => {
  const ok = run("npm", ["install", "--no-audit", "--no-fund"]).ok;
  // npm may rewrite the lock file in its own way; left like that, the next update would see a local change
  run("git", ["checkout", "--", "package-lock.json"], true);
  return ok;
};
const problem = !install() ? "npm install failed" : !run("npm", ["run", "-s", "build"]).ok ? "The build failed" : "";
if (problem) {
  // the tree had no local changes (checked above), so going back loses nothing
  const back = run("git", ["reset", "--keep", old], true).ok && install() && run("npm", ["run", "-s", "build"], true).ok;
  fail(
    `${problem}. ${back ? `Helm ${before} is back in place.` : `Going back failed too: run git reset --keep ${old.slice(0, 10)}, npm install and npm run build.`}`,
  );
}
console.log(`
✓ Helm ${before} → ${version()}
  1. Reload the extension: the Helm panel offers it, or ask your agent to call browser_update {action:"reload"}.
  2. Restart your agent so it starts the new bridge.`);
