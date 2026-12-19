/** stderr-only logger: stdout belongs to the MCP stdio transport. */
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 } as const;
type Level = keyof typeof LEVELS;
const envLevel = (process.env.HELM_LOG_LEVEL ?? "info").toLowerCase();
const threshold: number = LEVELS[(envLevel in LEVELS ? envLevel : "info") as Level];

// If stderr goes away (the parent died), logging must not raise errors that are logged again.
let stderrBroken = false;
process.stderr.on("error", () => {
  stderrBroken = true;
});

function emit(level: Level, msg: string, extra?: Record<string, unknown>): void {
  if (stderrBroken || LEVELS[level] < threshold) return;
  const ts = new Date().toISOString().slice(11, 23);
  const tail = extra && Object.keys(extra).length ? ` ${JSON.stringify(extra)}` : "";
  try {
    process.stderr.write(`[helm ${ts}] ${level.padEnd(5)} ${msg}${tail}\n`);
  } catch {
    stderrBroken = true;
  }
}

export const log = {
  debug: (m: string, e?: Record<string, unknown>) => emit("debug", m, e),
  info: (m: string, e?: Record<string, unknown>) => emit("info", m, e),
  warn: (m: string, e?: Record<string, unknown>) => emit("warn", m, e),
  error: (m: string, e?: Record<string, unknown>) => emit("error", m, e),
};
