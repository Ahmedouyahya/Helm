import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { published, upgrader } from "../../../packages/runner/src/upgrade.ts";

const HOUR = 3600_000;
const temp = () => mkdtempSync(join(tmpdir(), "helm-up-"));

describe("a server updates itself", () => {
  function setup(o: { ok?: boolean; version?: string } = {}) {
    const entry = join(temp(), "index.js");
    writeFileSync(entry, "old");
    let clock = 0;
    const state = { busy: false };
    const deps = {
      current: "1.0.0",
      check: vi.fn(async () => o.version),
      install: vi.fn(async () => {
        if (o.ok !== false) writeFileSync(entry, "new");
        return { ok: o.ok !== false, text: "✗ You have local changes." };
      }),
      busy: () => state.busy,
      entry,
      starts: async () => true,
      restart: vi.fn(async () => {}),
      tell: vi.fn(),
    };
    const tick = upgrader(deps, () => clock);
    const pass = async (ms: number) => {
      clock += ms;
      await tick();
    };
    return { deps, state, pass, entry };
  }

  it("installs a new version when idle and restarts once the build is left alone", async () => {
    const { deps, state, pass } = setup({ version: "1.0.1" });
    state.busy = true;
    await pass(HOUR);
    expect(deps.check).not.toHaveBeenCalled();
    state.busy = false;
    await pass(0);
    expect(deps.install).toHaveBeenCalledOnce();
    expect(deps.restart).not.toHaveBeenCalled();
    await pass(5000);
    expect(deps.restart).toHaveBeenCalledOnce();
  });

  it("restarts into a build somebody else made, never into one that does not start", async () => {
    const { deps, pass, entry } = setup();
    writeFileSync(entry, "broken");
    deps.starts = async () => false;
    await pass(5000);
    await pass(5000);
    expect(deps.restart).not.toHaveBeenCalled();
    deps.starts = async () => true;
    await pass(5000);
    expect(deps.restart).toHaveBeenCalledOnce();
    expect(deps.install).not.toHaveBeenCalled();
  });

  it("tells the phone once when a version cannot be installed", async () => {
    const { deps, pass } = setup({ version: "1.0.1", ok: false });
    await pass(HOUR);
    await pass(7 * HOUR);
    expect(deps.install).toHaveBeenCalledTimes(2);
    expect(deps.tell).toHaveBeenCalledOnce();
    expect(deps.tell.mock.calls[0]?.[0]).toMatch(/1\.0\.1 is out[\s\S]*local changes/);
  });

  it("sees a new version number on the branch it follows, not a new commit", async () => {
    const [origin, clone] = [temp(), temp()];
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", ["-c", "user.email=a@b.c", "-c", "user.name=a", ...args], { cwd, stdio: "pipe" });
    const release = (version: string, note: string) => {
      writeFileSync(join(origin, "package.json"), JSON.stringify({ version, note }));
      git(origin, "add", "-A");
      git(origin, "commit", "-qm", note);
    };
    git(origin, "init", "-q");
    release("1.0.0", "first");
    git(clone, "clone", "-q", origin, ".");
    release("1.0.0", "work");
    expect(await published(clone, "1.0.0")).toBeUndefined();
    release("1.0.1", "fix");
    expect(await published(clone, "1.0.0")).toBe("1.0.1");
  });
});
