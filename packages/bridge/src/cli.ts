import { commonEntry, DEFAULT_PORT, EXTENSION_ID, opencodeEntry, VERSION } from "@helm/shared";

export interface CliOptions {
  command: "serve" | "help" | "version" | "print-config";
  port: number;
  /** extension ids whose origin may connect: the pinned id plus HELM_EXTENSION_ID */
  allowedIds: string[];
  token?: string;
  /** accept Helm in Firefox, whose origin cannot be pinned in advance (--firefox or HELM_FIREFOX=1) */
  firefox: boolean;
  /** --print-config --opencode */
  shape?: "opencode";
}

export function usage(): string {
  return `helm-bridge ${VERSION} - MCP server that drives your browser through the Helm extension

Usage: node packages/bridge/dist/index.js [options]
  --port <n>        WebSocket port on 127.0.0.1 (env HELM_PORT, default ${DEFAULT_PORT})
  --firefox         Also accept Helm running in Firefox (env HELM_FIREFOX=1)
  --print-config    Print the MCP config entry (the mcpServers shape most clients read) and exit
                    add --opencode for OpenCode's shape, --firefox for use with Firefox
  --version         Print version
  --help            This help

Env: HELM_PORT, HELM_TOKEN (optional shared secret), HELM_EXTENSION_ID (extra allowed id, comma-separated;
     a Firefox install's UUID accepts just that install),
     HELM_CONFIG_DIR (where the secret shared with the extension is kept, default ~/.config/helm),
     HELM_LOG_LEVEL (debug|info|warn|error), HELM_AGENT_LABEL (label shown in the panel)`;
}

/** A TCP port, or null for anything else ("", "0", "8.5", "70000", "abc"). */
export function parsePort(v: string | undefined): number | null {
  if (v === undefined || !/^\d+$/.test(v.trim())) return null;
  const n = Number(v);
  return n >= 1 && n <= 65535 ? n : null;
}

/** Parse argv (without node and script) and the environment. Throws on an invalid port. */
export function parseCli(argv: readonly string[], env: Readonly<Record<string, string | undefined>>): CliOptions {
  const value = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const rawPort = value("--port") ?? env.HELM_PORT ?? String(DEFAULT_PORT);
  const port = parsePort(rawPort);
  if (port === null) throw new Error(`invalid port ${rawPort}`);
  const extra = (env.HELM_EXTENSION_ID ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const command =
    argv.includes("--help") || argv.includes("-h")
      ? "help"
      : argv.includes("--version")
        ? "version"
        : argv.includes("--print-config")
          ? "print-config"
          : "serve";
  return {
    command,
    port,
    allowedIds: [EXTENSION_ID, ...extra],
    token: env.HELM_TOKEN || undefined,
    firefox: argv.includes("--firefox") || env.HELM_FIREFOX === "1",
    ...(argv.includes("--opencode") ? { shape: "opencode" as const } : {}),
  };
}

/** The config entry --print-config prints: the common mcpServers shape, or OpenCode's. */
export function configSnippet(
  entry: string,
  port: number,
  shape: "common" | "opencode" = "common",
  firefox = false,
): Record<string, unknown> {
  if (shape === "opencode") return { mcp: { servers: { helm: opencodeEntry(entry, port, firefox) } } };
  return { mcpServers: { helm: commonEntry(entry, port, firefox) } };
}
