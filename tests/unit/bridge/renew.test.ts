import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { takeCarried } from "../../../packages/bridge/src/renew.ts";

describe("what a bridge hands to the one after it", () => {
  it("is read once and not left for other programs", () => {
    const session = { id: "s1", label: "Agent" };
    const env: Record<string, string | undefined> = { HELM_CARRIED: JSON.stringify({ session, sessions: ["s1", 3] }) };
    expect(takeCarried(env)).toEqual({ session, sessions: ["s1"] });
    expect(env).toEqual({});
    expect(takeCarried(env)).toBeUndefined();
    for (const bad of ["{", "{}", '{"session":{"id":1,"label":"x"},"sessions":[]}'])
      expect(takeCarried({ HELM_CARRIED: bad }), bad).toBeUndefined();
  });
});

// a real bridge process, because what is tested is that the process survives becoming another program
describe.skipIf(typeof process.execve !== "function")("a bridge whose file was rebuilt", () => {
  const dir = mkdtempSync(join(tmpdir(), "helm-renew-"));
  const entry = join(dir, "index.mjs");
  const port = 20000 + Math.floor(Math.random() * 12000);
  const health = () =>
    fetch(`http://127.0.0.1:${port}/health`).then(
      (r) => r.json() as Promise<{ version: string }>,
      () => null,
    );
  let client: Client;
  let transport: StdioClientTransport;
  let code = "";
  let changed = 0;

  beforeAll(async () => {
    const root = fileURLToPath(new URL("../../..", import.meta.url));
    const out = await build({
      entryPoints: [join(root, "packages/bridge/src/index.ts")],
      bundle: true,
      platform: "node",
      format: "esm",
      write: false,
      external: ["bufferutil", "utf-8-validate"],
      banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    });
    code = out.outputFiles[0]?.text ?? "";
    writeFileSync(entry, code);
    transport = new StdioClientTransport({
      command: process.execPath,
      args: [entry],
      env: { ...process.env, HELM_PORT: String(port), XDG_RUNTIME_DIR: dir, HELM_CONFIG_DIR: dir, HELM_LOG_LEVEL: "error" } as Record<
        string,
        string
      >,
      stderr: "ignore",
    });
    client = new Client({ name: "test", version: "1" });
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
      changed++;
    });
    await client.connect(transport);
  });
  afterAll(() => client?.close());

  it("becomes the new one without the agent noticing, and stays as it is when the new one does not start", async () => {
    const { pid } = transport;
    const was = (await health())?.version ?? "?";
    writeFileSync(entry, "this is no program");
    await new Promise((r) => setTimeout(r, 5000));
    expect((await health())?.version).toBe(was);

    writeFileSync(entry, code.replaceAll(`"${was}"`, '"99.1.0"'));
    appendFileSync(entry, "\n// newer\n");
    const t0 = Date.now();
    let asked = 0;
    // the agent keeps asking the whole time: nothing it says may get lost
    while ((await health())?.version !== "99.1.0") {
      if (Date.now() - t0 > 20_000) throw new Error("the bridge did not switch");
      expect((await client.listTools()).tools.length).toBeGreaterThan(40);
      asked++;
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(asked).toBeGreaterThan(10);
    expect(transport.pid).toBe(pid);
    expect((await client.listTools()).tools.length).toBeGreaterThan(40);
    expect(changed).toBeGreaterThan(0);
  }, 40_000);
});
