import { DEFAULT_PORT } from "./constants.ts";

/**
 * OpenCode waits 5 s for an MCP request by default. Helm calls can legitimately take longer
 * (waiting for a page, a one-click approval, a batch), so the entry raises it above the longest tool timeout.
 */
export const OPENCODE_MCP_TIMEOUT_MS = 180_000;

/**
 * The stdio server entry most MCP clients read (Claude Desktop, Cursor, Windsurf, Gemini CLI, Cline,
 * and VS Code with type "stdio"). scripts/setup.mjs writes the same shape.
 */
export function commonEntry(bridgeEntry: string, port: number = DEFAULT_PORT): Record<string, unknown> {
  return { command: "node", args: [bridgeEntry], ...(port !== DEFAULT_PORT ? { env: { HELM_PORT: String(port) } } : {}) };
}

/** The `mcp.servers.helm` entry for OpenCode's config. */
export function opencodeEntry(bridgeEntry: string, port: number = DEFAULT_PORT): Record<string, unknown> {
  return {
    type: "local",
    command: ["node", bridgeEntry],
    enabled: true,
    timeout: OPENCODE_MCP_TIMEOUT_MS,
    ...(port !== DEFAULT_PORT ? { environment: { HELM_PORT: String(port) } } : {}),
  };
}
