import { DEFAULT_PORT, EXTENSION_ID } from "@helm/shared";
import { describe, expect, it } from "vitest";
import { configSnippet, parseCli, parsePort } from "../../../packages/bridge/src/cli.ts";

describe("parsePort", () => {
  it("accepts TCP ports only", () => {
    expect(parsePort("8777")).toBe(8777);
    expect(parsePort(" 1 ")).toBe(1);
    for (const bad of [undefined, "", "0", "65536", "8.5", "abc", "-1", "1e3"]) expect(parsePort(bad), String(bad)).toBeNull();
  });
});

describe("parseCli", () => {
  it("defaults to serving on the default port", () => {
    expect(parseCli([], {})).toEqual({
      command: "serve",
      port: DEFAULT_PORT,
      allowedIds: [EXTENSION_ID],
      token: undefined,
      firefox: false,
    });
  });

  it("reads flags before env", () => {
    expect(parseCli(["--port", "9000"], { HELM_PORT: "9100" }).port).toBe(9000);
    expect(parseCli([], { HELM_PORT: "9100" }).port).toBe(9100);
  });

  it("picks the command", () => {
    expect(parseCli(["-h"], {}).command).toBe("help");
    expect(parseCli(["--version"], {}).command).toBe("version");
    expect(parseCli(["--print-config"], {}).command).toBe("print-config");
  });

  it("adds extra extension ids and a token", () => {
    const o = parseCli([], { HELM_EXTENSION_ID: " a , ,b", HELM_TOKEN: "s" });
    expect(o.allowedIds).toEqual([EXTENSION_ID, "a", "b"]);
    expect(o.token).toBe("s");
    expect(parseCli([], { HELM_TOKEN: "" }).token).toBeUndefined();
  });

  it("accepts Firefox only when asked to", () => {
    expect(parseCli(["--firefox"], {}).firefox).toBe(true);
    expect(parseCli([], { HELM_FIREFOX: "1" }).firefox).toBe(true);
    expect(parseCli([], { HELM_FIREFOX: "" }).firefox).toBe(false);
  });

  it("refuses a bad port", () => {
    expect(() => parseCli(["--port", "nope"], {})).toThrow(/invalid port/);
  });
});

describe("configSnippet", () => {
  it("tells the bridge about Firefox in both shapes", () => {
    const common = configSnippet("/x/index.js", 8790, "common", true) as { mcpServers: { helm: { env: unknown } } };
    expect(common.mcpServers.helm.env).toEqual({ HELM_PORT: "8790", HELM_FIREFOX: "1" });
    expect(configSnippet("/x/index.js", 8777, "opencode", true)).toMatchObject({
      mcp: { servers: { helm: { environment: { HELM_FIREFOX: "1" } } } },
    });
    expect(JSON.stringify(configSnippet("/x/index.js", 8777))).not.toContain("env");
  });

  it("nests the entry under mcp.servers.helm", () => {
    expect(configSnippet("/x/index.js", 8790, "opencode")).toMatchObject({
      mcp: { servers: { helm: { command: ["node", "/x/index.js"] } } },
    });
    expect(configSnippet("/x/index.js", 8790)).toEqual({
      mcpServers: { helm: { command: "node", args: ["/x/index.js"], env: { HELM_PORT: "8790" } } },
    });
    expect(configSnippet("/x/index.js", 8777)).toEqual({ mcpServers: { helm: { command: "node", args: ["/x/index.js"] } } });
  });
});
