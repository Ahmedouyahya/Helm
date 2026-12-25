import { afterEach, describe, expect, it, vi } from "vitest";
import { preprocessArgs } from "../../../packages/bridge/src/files.ts";
import { agentArgs, agentEnv, readEvent } from "../../../packages/runner/src/agent.ts";
import { nextRun, parseWhen } from "../../../packages/runner/src/schedule.ts";
import { chunks } from "../../../packages/runner/src/telegram.ts";

afterEach(() => vi.unstubAllEnvs());

describe("an unattended agent", () => {
  it("has no tools but the browser's and never sees the bot's token", () => {
    const args = agentArgs({ claude: "claude", cwd: "/x", mcpConfig: "/x/mcp.json" }, "abc");
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    expect(args).toContain("--strict-mcp-config");
    expect(args.slice(-2)).toEqual(["--resume", "abc"]);
    expect(agentEnv({ HELM_TELEGRAM_TOKEN: "t", HELM_TELEGRAM_TOKEN_FILE: "f", PATH: "/bin" })).toEqual({ PATH: "/bin" });
  });

  it("cannot read or write a file of the server by path", async () => {
    vi.stubEnv("HELM_NO_LOCAL_FILES", "1");
    await expect(preprocessArgs("browser_upload", { paths: ["/etc/hostname"] })).rejects.toThrow("no local files");
    await expect(preprocessArgs("browser_screenshot", { path: "/tmp/x.png" })).rejects.toThrow("no local files");
    await expect(preprocessArgs("browser_upload", { files: [] })).resolves.toEqual({ files: [] });
  });

  it("reads steps, pictures and the answer from the stream", () => {
    const steps: string[] = [];
    const images: string[] = [];
    const on = { step: (s: string) => steps.push(s), image: (d: string) => images.push(d) };
    readEvent('{"type":"assistant","message":{"content":[{"type":"tool_use","name":"mcp__helm__browser_tab_open"}]}}', on);
    readEvent('{"type":"user","message":{"content":[{"type":"tool_result","content":[{"type":"image","source":{"data":"QQ=="}}]}]}}', on);
    expect(readEvent("not json", on)).toBeUndefined();
    expect(readEvent('{"type":"result","result":"done","session_id":"s","is_error":false}', on)).toEqual({
      text: "done",
      sessionId: "s",
      failed: false,
    });
    expect([steps, images]).toEqual([["tab open"], ["QQ=="]]);
  });
});

describe("schedules and messages", () => {
  it("reads intervals and times of day", () => {
    expect(parseWhen("every", "2h")).toEqual({ every: 7_200_000 });
    for (const bad of ["0m", "5s", "25:00"]) expect(parseWhen("every", bad)).toBeNull();
    expect(parseWhen("daily", "24:00")).toBeNull();
    const noon = new Date(2026, 0, 1, 12, 0).getTime();
    expect(nextRun({ daily: "13:00" }, noon)).toBe(new Date(2026, 0, 1, 13, 0).getTime());
    expect(nextRun({ daily: "12:00" }, noon)).toBe(new Date(2026, 0, 2, 12, 0).getTime());
  });

  it("cuts long answers into parts that fit", () => {
    expect(chunks("aaaa\nbbbb", 6)).toEqual(["aaaa", "bbbb"]);
    expect(chunks("abcdefgh", 3)).toEqual(["abc", "def", "gh"]);
  });
});
