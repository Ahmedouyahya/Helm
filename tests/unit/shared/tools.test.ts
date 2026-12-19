import {
  getTool,
  isToolName,
  MAX_TOOL_TIMEOUT_MS,
  OPENCODE_MCP_TIMEOUT_MS,
  TOOL_TIMEOUT_SLACK_MS,
  TOOLS,
  toolJsonSchema,
  toolTimeout,
  validateArgs,
} from "@helm/shared";
import { describe, expect, it } from "vitest";

const msg = (r: ReturnType<typeof validateArgs>) => (r.ok ? "" : r.message);

describe("tool catalogue", () => {
  it("has unique browser_* names, descriptions and object schemas", () => {
    const names = TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names.length).toBeGreaterThanOrEqual(45);
    for (const t of TOOLS) {
      expect(t.name).toMatch(/^browser_[a-z_]+$/);
      expect(t.title.length).toBeGreaterThan(2);
      expect(t.description.length).toBeGreaterThan(20);
      const js = toolJsonSchema(t);
      expect(js.type).toBe("object");
      expect(JSON.stringify(js)).not.toContain("$schema");
    }
  });

  it("looks tools up by name", () => {
    expect(isToolName("browser_click")).toBe(true);
    expect(isToolName("browser_nope")).toBe(false);
    expect(getTool("browser_click")?.title).toBe("Click");
  });

  it("never lets a tool outlive the MCP client's request timeout", () => {
    expect(MAX_TOOL_TIMEOUT_MS).toBeLessThan(OPENCODE_MCP_TIMEOUT_MS);
    for (const t of TOOLS) expect(toolTimeout(t.name), t.name).toBeLessThanOrEqual(MAX_TOOL_TIMEOUT_MS);
  });

  it("gives every tool enough time for the longest wait its arguments allow", () => {
    for (const t of TOOLS) {
      const prop = toolJsonSchema(t).properties.timeoutMs as { maximum?: number } | undefined;
      if (prop?.maximum === undefined) continue;
      expect(toolTimeout(t.name), t.name).toBeGreaterThanOrEqual(prop.maximum + TOOL_TIMEOUT_SLACK_MS);
    }
  });

  it("gives a batch at least as long as any step it may contain", () => {
    const longest = Math.max(...TOOLS.filter((t) => t.name !== "browser_batch").map((t) => toolTimeout(t.name)));
    expect(toolTimeout("browser_batch")).toBeGreaterThanOrEqual(longest);
  });

  it("teaches batch steps with arguments that validate", () => {
    const desc = getTool("browser_batch")?.description ?? "";
    expect(desc).toContain('args:{ref:"e3", text:"x"}');
    expect(validateArgs("browser_type", { ref: "e3", text: "x" }).ok).toBe(true);
  });
});

describe("validateArgs", () => {
  it("validates args with readable messages", () => {
    expect(validateArgs("browser_navigate", { url: "example.com" }).ok).toBe(true);
    expect(msg(validateArgs("browser_navigate", {}))).toContain("url");
    expect(validateArgs("browser_click", {}).ok).toBe(false);
    expect(validateArgs("browser_click", { ref: "e1" }).ok).toBe(true);
    expect(validateArgs("browser_click", { x: 1, y: 2 }).ok).toBe(true);
    expect(msg(validateArgs("browser_nope", {}))).toContain("Unknown tool");
  });

  it("treats missing args as an empty object", () => {
    expect(validateArgs("browser_tabs", undefined).ok).toBe(true);
  });

  it.each([
    ["browser_drag", { from: "e1" }, "to"],
    ["browser_clipboard", { action: "write" }, "text"],
    ["browser_cookies", { action: "set" }, "cookie"],
    ["browser_cookies", { action: "remove" }, "name"],
    ["browser_intercept", { action: "add" }, "rule"],
    ["browser_intercept", { action: "remove" }, "id"],
    ["browser_intercept", { action: "add", rule: { url: "*", do: "redirect" } }, "redirectUrl"],
    ["browser_checkpoint", { action: "save" }, "name"],
    ["browser_checkpoint", { action: "restore", name: "" }, "name"],
    ["browser_network", { action: "har" }, "path"],
    ["browser_download", { action: "save" }, "url"],
    ["browser_press", { key: "" }, "key"],
    ["browser_extract", { kind: "markdown", maxChars: 5 }, "maxChars"],
  ])("%s %j needs %s", (tool, args, field) => {
    const r = validateArgs(tool, args);
    expect(r.ok).toBe(false);
    expect(msg(r)).toContain(field);
  });

  it.each([
    ["browser_drag", { from: "e1", to: "e2" }],
    ["browser_drag", { from: "e1", toX: 1, toY: 2 }],
    ["browser_clipboard", { action: "read" }],
    ["browser_cookies", { action: "list" }],
    ["browser_cookies", { action: "clear" }],
    ["browser_intercept", { action: "add", rule: { url: "*", do: "block" } }],
    ["browser_checkpoint", { action: "list" }],
    ["browser_network", { action: "dump" }],
    ["browser_download", { action: "wait", timeoutMs: 100_000 }],
  ])("%s %j is valid", (tool, args) => {
    expect(validateArgs(tool, args)).toMatchObject({ ok: true });
  });
});
