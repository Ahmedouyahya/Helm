import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { helmFolder, runUpdate } from "../../../packages/bridge/src/update.ts";

const root = mkdtempSync(join(tmpdir(), "helm-update-"));
mkdirSync(join(root, "scripts"));
mkdirSync(join(root, ".git"));
const script = (code: string) => writeFileSync(join(root, "scripts/update.mjs"), code);
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("updating from the browser", () => {
  it("runs only from a cloned folder", async () => {
    script("");
    expect(helmFolder(join(root, "packages/bridge/dist/index.js"))).toBe(root);
    expect(helmFolder(join(tmpdir(), "a/b/c/d/index.js"))).toBeNull();
    expect(await runUpdate(null)).toMatchObject({ ok: false });
  });

  it("runs the update script once for several requests, and passes on how it ended", async () => {
    script("console.log('✓ Helm 0.1.0 → 0.2.0')");
    const [a, b] = await Promise.all([runUpdate(root), runUpdate(root)]);
    expect(a).toEqual({ ok: true, text: "✓ Helm 0.1.0 → 0.2.0" });
    expect(b).toBe(a);
    script("console.error('✗ You have local changes.'); process.exit(1)");
    expect(await runUpdate(root)).toEqual({ ok: false, text: "✗ You have local changes." });
    script("console.log('at a (b.js:1)'); console.error('✗ The build failed.'); console.log('Node.js v22'); process.exit(1)");
    expect((await runUpdate(root)).text).toMatch(/^✗ The build failed\.\n/);
  });
});
