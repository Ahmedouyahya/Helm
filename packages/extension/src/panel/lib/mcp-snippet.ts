import { commonEntry } from "@helm/shared/opencode";
import { inFirefox } from "../../common/browser.ts";

/** The MCP server entry shown in onboarding and Settings, in the shape most clients read. */
export function mcpSnippet(port: number): string {
  return JSON.stringify({ mcpServers: { helm: commonEntry("<helm folder>/packages/bridge/dist/index.js", port, inFirefox()) } }, null, 2);
}
