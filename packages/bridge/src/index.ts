#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { VERSION } from "@helm/shared";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { configSnippet, parseCli, usage } from "./cli.ts";
import { Hub } from "./hub/hub.ts";
import { log } from "./log.ts";
import { createMcpServer, newSession } from "./mcp.ts";
import { Pairing } from "./pair.ts";
import { type Load, renewWhenBuilt, takeCarried } from "./renew.ts";

/** Never linger on shutdown: a stuck socket must not keep a stale bridge holding the port. */
const SHUTDOWN_DEADLINE_MS = 2_000;
/** How often to check whether the agent that started us (our parent) is still alive. */
const PARENT_POLL_MS = 2_000;

const isParentGone = (e: unknown) => ["EPIPE", "ERR_STREAM_DESTROYED", "ECONNRESET"].includes((e as NodeJS.ErrnoException)?.code ?? "");

async function main(): Promise<void> {
  const opts = parseCli(process.argv.slice(2), process.env);
  if (opts.command === "help") return void process.stderr.write(`${usage()}\n`);
  if (opts.command === "version") return void process.stdout.write(`${VERSION}\n`);
  if (opts.command === "print-config") {
    const entry = realpathSync(fileURLToPath(import.meta.url));
    return void process.stdout.write(`${JSON.stringify(configSnippet(entry, opts.port, opts.shape ?? "common", opts.firefox), null, 2)}\n`);
  }

  const carried = takeCarried();
  const session = carried?.session ?? newSession();
  const load: Load = { active: 0, last: Date.now() };
  const hub = new Hub({
    port: opts.port,
    allowedIds: opts.allowedIds,
    token: opts.token,
    firefox: opts.firefox,
    pairing: new Pairing(),
    sessions: carried?.sessions,
  });
  try {
    await hub.start();
  } catch (e) {
    // keep serving MCP so the agent gets a clear NOT_CONNECTED error instead of a dead server; calls retry the start
    log.error(String((e as Error).message ?? e));
  }
  const server = createMcpServer(hub, session, load);
  const transport = new StdioServerTransport();

  let stopping = false;
  const shutdown = async (why: string, code = 0) => {
    if (stopping) return;
    stopping = true;
    log.info(`shutting down (${why})`);
    setTimeout(() => process.exit(code), SHUTDOWN_DEADLINE_MS).unref();
    await hub.stop().catch(() => {});
    process.exit(code);
  };
  transport.onclose = () => void shutdown("stdio closed");
  process.stdin.on("end", () => void shutdown("stdin ended"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.stdout.on("error", (e) => void shutdown(`stdout ${(e as NodeJS.ErrnoException).code ?? "error"}`));
  process.on("uncaughtException", (e) => {
    if (isParentGone(e)) return void shutdown("stdio closed");
    // state after an uncaught exception cannot be trusted: release the port and let the client restart us
    log.error("uncaught exception", { error: String(e?.stack ?? e) });
    void shutdown("uncaught exception", 1);
  });
  process.on("unhandledRejection", (e) => log.error("unhandled rejection", { error: String((e as Error)?.stack ?? e) }));
  // the agent may die without closing our stdin cleanly: when we are re-parented, leave.
  const parent = process.ppid;
  setInterval(() => {
    if (process.ppid !== parent) void shutdown("parent exited");
  }, PARENT_POLL_MS).unref();

  await server.connect(transport);
  // the agent keeps the list it got from the bridge before this one: a new version may have other tools
  if (carried) await server.sendToolListChanged().catch(() => {});
  renewWhenBuilt({
    entry: realpathSync(fileURLToPath(import.meta.url)),
    load,
    busy: () => stopping || hub.busy,
    carried: () => ({ session, sessions: hub.sessions }),
    stop: () => hub.stop(),
    start: () => hub.start(),
  });
  log.info(`helm-bridge ${VERSION} ready (MCP on stdio, ${hub.mode})`);
}

main().catch((e) => {
  log.error(String(e?.stack ?? e));
  process.exit(1);
});
