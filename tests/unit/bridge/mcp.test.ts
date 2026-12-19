import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HelmError, type SessionInfo, type ToolResultData } from "@helm/shared";
import { describe, expect, it } from "vitest";
import type { ToolCaller } from "../../../packages/bridge/src/hub/hub.ts";
import { callTool, prettyClient, requestedPaths } from "../../../packages/bridge/src/mcp.ts";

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
