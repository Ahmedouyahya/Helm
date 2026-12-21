import { DEFAULT_PORT } from "./constants.ts";

/**
 * OpenCode waits 5 s for an MCP request by default. Helm calls can legitimately take longer
 * (waiting for a page, a one-click approval, a batch), so the entry raises it above the longest tool timeout.
 */
export const OPENCODE_MCP_TIMEOUT_MS = 180_000;

/** What a bridge needs to be told, as environment variables; undefined when the defaults do. */
function bridgeEnv(port: number, firefox: boolean): Record<string, string> | undefined {
  const env = { ...(port !== DEFAULT_PORT ? { HELM_PORT: String(port) } : {}), ...(firefox ? { HELM_FIREFOX: "1" } : {}) };
  return Object.keys(env).length ? env : undefined;
}

/**
 * The stdio server entry most MCP clients read (Claude Desktop, Cursor, Windsurf, Gemini CLI, Cline,
 * and VS Code with type "stdio"). scripts/setup.mjs writes the same shape.
 */
export function commonEntry(bridgeEntry: string, port: number = DEFAULT_PORT, firefox = false): Record<string, unknown> {
  const env = bridgeEnv(port, firefox);
  return { command: "node", args: [bridgeEntry], ...(env ? { env } : {}) };
}

/** The `mcp.servers.helm` entry for OpenCode's config. */
export function opencodeEntry(bridgeEntry: string, port: number = DEFAULT_PORT, firefox = false): Record<string, unknown> {
  const environment = bridgeEnv(port, firefox);
  return {
    type: "local",
    command: ["node", bridgeEntry],
    enabled: true,
    timeout: OPENCODE_MCP_TIMEOUT_MS,
    ...(environment ? { environment } : {}),
  };
}
