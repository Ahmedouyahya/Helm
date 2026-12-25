import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { callTool } from "../../../packages/bridge/src/mcp.ts";
import { App, type Work } from "../../../packages/runner/src/app.ts";
import { startBrowser } from "../../../packages/runner/src/browser.ts";
import { loadConfig } from "../../../packages/runner/src/config.ts";
import { Store } from "../../../packages/runner/src/state.ts";
import { chunks } from "../../../packages/runner/src/telegram.ts";

const dir = () => mkdtempSync(join(tmpdir(), "helm-bug-"));

function app(agent: Work["agent"]) {
  const sent: string[] = [];
  const store = new Store(dir());
  let clock = 0;
  const a = new App(
    { send: async (_c, t) => sent.push(t), edit: async () => {}, photo: async () => {} },
    { agent, flow: async () => "", flows: async () => "" },
    store,
    60_000,
    () => clock,
  );
  const say = (text: string) => a.handle({ chatId: 1, private: true, text });
  say(`/pair ${a.code}`);
  return { a, say, store, sent, pass: (ms: number) => (clock += ms) };
}

describe("the runner", () => {
  it("/new while a task runs is kept", async () => {
    let done!: () => void;
    const { a, say, store } = app(() => new Promise((r) => (done = () => r({ text: "ok", sessionId: "old", failed: false }))));
    say("one");
    await vi.waitFor(() => expect(done).toBeDefined());
    say("/new");
    done();
    await a.idle;
    expect(store.data.sessionId).toBeUndefined();
  });

  it("a command that is no task cannot be scheduled", () => {
    const { say, store } = app(async () => ({ text: "", failed: false }));
    say("/every 30m /stop");
    expect(store.data.jobs).toEqual([]);
  });

  it("chunks never cut a character in half", () => {
    for (const part of chunks(`a${"😀".repeat(10)}`, 4)) expect(part).not.toMatch(/\p{Surrogate}/u);
  });

  it("a relative state dir becomes absolute", () => {
    const c = loadConfig({ HELM_TELEGRAM_TOKEN: "t", HELM_BROWSER: "", HELM_STATE_DIR: "state" });
    expect(isAbsolute(c.stateDir)).toBe(true);
  });

  it("closing returns after the browser was killed by a signal", async () => {
    const d = dir();
    mkdirSync(join(d, "ext"));
    writeFileSync(join(d, "ext", "manifest.json"), "{}");
    const bin = join(d, "browser");
    writeFileSync(bin, `#!/bin/sh\necho $$ > ${d}/pid\nexec sleep 60\n`);
    chmodSync(bin, 0o755);
    const close = startBrowser(bin, d, join(d, "ext"), false);
    await vi.waitFor(() => expect(existsSync(join(d, "pid")) && readFileSync(join(d, "pid"), "utf8").trim()).toBeTruthy());
    process.kill(Number(readFileSync(join(d, "pid"), "utf8")), "SIGKILL");
    await new Promise((r) => setTimeout(r, 500));
    await close();
  }, 8000);

  it("an unattended agent cannot update Helm, also not as a batch step", async () => {
    vi.stubEnv("HELM_NO_LOCAL_FILES", "1");
    const hub = { call: vi.fn(async () => ({ text: "done" })) };
    const session = { id: "s", label: "Phone" };
    for (const [name, args] of [
      ["browser_update", { action: "install" }],
      ["browser_batch", { steps: [{ tool: "browser_update", args: { action: "install" } }] }],
    ] as const) {
      const r = await callTool(hub, session, name, args);
      expect(r.isError).toBe(true);
    }
    expect(hub.call).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });
});
