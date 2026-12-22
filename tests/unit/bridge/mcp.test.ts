import { mkdtempSync, readFileSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HelmError, type SessionInfo, type ToolResultData } from "@helm/shared";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import { MAX_UPLOAD_BYTES } from "../../../packages/bridge/src/files.ts";
import type { ToolCaller } from "../../../packages/bridge/src/hub/hub.ts";
import { callTool, createMcpServer, prettyClient, requestedPaths } from "../../../packages/bridge/src/mcp.ts";

const session: SessionInfo = { id: "s1", label: "Test" };

function caller(reply: (tool: string, args: Record<string, unknown>) => ToolResultData | Promise<ToolResultData>) {
  const calls: { tool: string; args: Record<string, unknown>; timeoutMs: number }[] = [];
  const hub: ToolCaller = {
    async call(tool, args, timeoutMs) {
      calls.push({ tool, args: args as Record<string, unknown>, timeoutMs });
      return reply(tool, args as Record<string, unknown>);
    },
  };
  return { hub, calls };
}
const text = (r: Awaited<ReturnType<typeof callTool>>) => (r.content[0] as { text: string }).text;

describe("callTool", () => {
  it("validates before calling the browser", async () => {
    const { hub, calls } = caller(() => ({ text: "x" }));
    const unknown = await callTool(hub, session, "browser_nope", {});
    expect(unknown.isError).toBe(true);
    expect(text(unknown)).toContain("ERROR [INVALID_ARGS]");
    expect(text(unknown)).toContain("tools/list");
    const bad = await callTool(hub, session, "browser_navigate", {});
    expect(text(bad)).toContain("url");
    expect(calls).toHaveLength(0);
  });

  it("passes validated args with the tool's timeout and returns text and images", async () => {
    const { hub, calls } = caller(() => ({ text: "done", images: [{ data: "AAA", mimeType: "image/png" }] }));
    const r = await callTool(hub, session, "browser_screenshot", {});
    expect(r.isError).toBeUndefined();
    expect(r.content).toEqual([
      { type: "text", text: "done" },
      { type: "image", data: "AAA", mimeType: "image/png" },
    ]);
    expect(calls[0]?.timeoutMs).toBeGreaterThan(0);
  });

  it("formats browser errors for the agent", async () => {
    const { hub } = caller(() => {
      throw new HelmError("PAUSED", "The user pressed Stop.");
    });
    const r = await callTool(hub, session, "browser_click", { ref: "e1" });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/^ERROR \[PAUSED\]: The user pressed Stop\./);
  });

  it("writes requested files and keeps the action's text when a write fails", async () => {
    const d = mkdtempSync(join(tmpdir(), "helm-mcp-"));
    const ok = join(d, "shot.png");
    const { hub } = caller(() => ({ text: "Captured", files: [{ path: ok, base64: Buffer.from("png").toString("base64") }] }));
    const r = await callTool(hub, session, "browser_screenshot", { path: ok });
    expect(text(r)).toMatch(/^Captured\nSaved .*shot\.png/);
    expect(readFileSync(ok, "utf8")).toBe("png");

    const bad = "/proc/helm-cannot-write-here.png";
    const { hub: hub2 } = caller(() => ({ text: "Captured", files: [{ path: bad, base64: "AA==" }] }));
    const r2 = await callTool(hub2, session, "browser_screenshot", { path: bad });
    expect(r2.isError).toBeUndefined();
    expect(text(r2)).toMatch(/^Captured\nCould not save/);
  });

  it("reads upload files inside batch steps", async () => {
    const d = mkdtempSync(join(tmpdir(), "helm-mcp-"));
    const file = join(d, "a.txt");
    writeFileSync(file, "hi");
    const { hub, calls } = caller(() => ({ text: "ok" }));
    await callTool(hub, session, "browser_batch", { steps: [{ tool: "browser_upload", args: { ref: "e1", paths: [file] } }] });
    const steps = (calls[0]?.args.steps ?? []) as { args: { files: { name: string }[] } }[];
    const step = steps[0];
    expect(step?.args.files[0]?.name).toBe("a.txt");
  });
});

describe("the MCP server", () => {
  it("tells the browser when the client cancels a request", async () => {
    let signal: AbortSignal | undefined;
    const hub: ToolCaller = {
      call: (_t, _a, _ms, _s, sig) => {
        signal = sig;
        return new Promise(() => {});
      },
    };
    const [ours, theirs] = InMemoryTransport.createLinkedPair();
    await createMcpServer(hub).connect(theirs);
    const client = new Client({ name: "test", version: "1" });
    await client.connect(ours);
    const agent = new AbortController();
    const call = client.callTool({ name: "browser_tabs", arguments: {} }, undefined, { signal: agent.signal }).catch(() => "ended");
    await vi.waitFor(() => expect(signal).toBeDefined());
    agent.abort();
    expect(await call).toBe("ended");
    await vi.waitFor(() => expect(signal?.aborted).toBe(true));
    await client.close();
  });

  it("refuses batch uploads that together do not fit in one message", async () => {
    const d = mkdtempSync(join(tmpdir(), "helm-mcp-"));
    const file = join(d, "big.bin");
    // sparse: it takes no space on disk
    writeFileSync(file, "");
    truncateSync(file, Math.floor(MAX_UPLOAD_BYTES * 0.6));
    const step = { tool: "browser_upload", args: { ref: "e1", paths: [file] } };
    const { hub, calls } = caller(() => ({ text: "ok" }));
    const r = await callTool(hub, session, "browser_batch", { steps: [step, step] });
    expect(text(r)).toMatch(/INVALID_ARGS.*too large/);
    expect(calls).toHaveLength(0);
  });
});

describe("helpers", () => {
  it("collects requested paths from batch steps", () => {
    expect([...requestedPaths("browser_batch", { path: "/a", steps: [{ tool: "x", args: { path: "/b" } }, { tool: "y" }] })]).toEqual([
      "/a",
      "/b",
    ]);
    expect([...requestedPaths("browser_pdf", {})]).toEqual([]);
  });

  it("names known clients", () => {
    expect(prettyClient("opencode-cli")).toBe("OpenCode");
    expect(prettyClient("claude-code")).toBe("Claude Code");
    expect(prettyClient("claude-ai")).toBe("Claude");
    expect(prettyClient("x".repeat(40))).toHaveLength(24);
  });
});

describe("progress", () => {
  it("tells a client that asked for it what the call is doing, and that it is still alive", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      let say: ((t: string) => void) | undefined;
      let finish: (() => void) | undefined;
      const hub: ToolCaller = {
        call: (_t, _a, _ms, _s, _signal, onProgress) =>
          new Promise((resolve) => {
            say = onProgress;
            finish = () => resolve({ text: "done" });
          }),
      };
      const load = { active: 0, last: 0 };
      const [ours, theirs] = InMemoryTransport.createLinkedPair();
      await createMcpServer(hub, session, load).connect(theirs);
      const client = new Client({ name: "test", version: "1" });
      await client.connect(ours);
      const heard: { progress: number; message?: string }[] = [];
      const call = client.callTool({ name: "browser_tabs", arguments: {} }, undefined, { onprogress: (p) => heard.push(p) });
      await vi.waitFor(() => expect(say).toBeDefined());
      expect(load.active).toBe(1);
      say?.("Waiting for you to allow mail.test");
      await vi.advanceTimersByTimeAsync(5000);
      await vi.waitFor(() => expect(heard).toHaveLength(2));
      expect(heard[0]?.message).toBe("Waiting for you to allow mail.test");
      expect(heard[1]?.message).toMatch(/^Waiting for you to allow mail\.test \(\d+ s\)$/);
      expect(heard[1]?.progress).toBeGreaterThan(heard[0]?.progress ?? 0);
      finish?.();
      await call;
      expect(load.active).toBe(0);
      expect(load.last).toBeGreaterThan(0);
      // nobody asked: nothing is reported
      const quiet = client.callTool({ name: "browser_tabs", arguments: {} });
      say = undefined;
      await new Promise((r) => setTimeout(r, 20));
      expect(say).toBeUndefined();
      finish?.();
      await quiet;
      await client.close();
    } finally {
      vi.useRealTimers();
    }
  });
});
