#!/usr/bin/env node
/** helm-runner: a browser, the Helm bridge and an agent on a server, taking orders from your phone. */
import { execFile } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXTENSION_ID, type SessionInfo, type ToolName, toolTimeout, VERSION } from "@helm/shared";
import { Hub } from "../../bridge/src/hub/hub.ts";
import { Pairing } from "../../bridge/src/pair.ts";
import { helmFolder, runUpdate, updating } from "../../bridge/src/update.ts";
import { runAgent } from "./agent.ts";
import { App, type Work } from "./app.ts";
import { startBrowser } from "./browser.ts";
import { loadConfig } from "./config.ts";
import { Store } from "./state.ts";
import { Telegram } from "./telegram.ts";
import { published, upgrader } from "./upgrade.ts";

const TICK_MS = 5000;
const RETRY_MS = 5000;
/** Under systemd with Restart=on-failure, this exit status starts the new version where execve cannot. */
const RESTART_STATUS = 75;

async function main(): Promise<void> {
  // asked by an update before it switches to a new build: does this file run at all?
  if (process.argv.includes("--version")) return void console.log(VERSION);
  const config = loadConfig();
  // read once: the browser, the agent and anything they start must not inherit the bot's token
  delete process.env.HELM_TELEGRAM_TOKEN;
  delete process.env.HELM_TELEGRAM_TOKEN_FILE;
  // the bridge an agent starts inherits this: no local files by path
  process.env.HELM_NO_LOCAL_FILES = "1";
  const packages = join(dirname(realpathSync(fileURLToPath(import.meta.url))), "..", "..");
  const store = new Store(config.stateDir);
  const work = join(config.stateDir, "work");
  mkdirSync(work, { recursive: true });
  const mcpConfig = join(config.stateDir, "mcp.json");
  writeFileSync(
    mcpConfig,
    JSON.stringify({
      mcpServers: {
        helm: {
          command: process.execPath,
          args: [join(packages, "bridge", "dist", "index.js")],
          env: { HELM_PORT: String(config.port), HELM_AGENT_LABEL: "Phone", HELM_NO_LOCAL_FILES: "1" },
        },
      },
    }),
  );

  // the runner holds the link to the browser the whole time; each task's bridge attaches to it
  const hub = new Hub({ port: config.port, allowedIds: [EXTENSION_ID], pairing: new Pairing() });
  // attached to somebody else's bridge, tasks from the phone would drive their browser, with their logins
  if ((await hub.start()) === "peer" && config.browser) {
    await hub.stop();
    throw new Error(
      `Another Helm bridge already uses port ${config.port}. Stop it, or set HELM_PORT to a free port (see docs/SERVER.md). To drive that browser on purpose, set HELM_BROWSER="".`,
    );
  }
  const closeBrowser = config.browser
    ? startBrowser(config.browser, config.stateDir, join(packages, "extension", "dist"), config.headful)
    : async () => {};

  const session: SessionInfo = { id: "runner", label: "Phone" };
  const call = (tool: ToolName, args: Record<string, unknown>, signal: AbortSignal) =>
    hub.call(tool, args, toolTimeout(tool), session, signal);
  const flowWork: Pick<Work, "flow" | "flows"> = {
    flows: async (signal) => (await call("browser_flow", { action: "list" }, signal)).text,
    flow: async (name, vars, signal) => {
      const opened = (await call("browser_tab_open", { new: true, snapshot: false }, signal)).text;
      const tabId = Number(/tab (\d+)/i.exec(opened)?.[1]);
      try {
        return (await call("browser_flow", { action: "run", name, vars, tabId }, signal)).text;
      } finally {
        // also after /stop: its own signal is spent
        await call("browser_tab_close", { all: true }, AbortSignal.timeout(10_000)).catch(() => {});
      }
    },
  };

  const phone = new Telegram(config.telegramToken, config.telegramApi);
  const options = { claude: config.claude, model: config.model, cwd: work, mcpConfig };
  const app = new App(
    phone,
    { ...flowWork, agent: (task, resume, on, signal) => runAgent(options, task, resume, on, signal) },
    store,
    config.taskTimeoutMs,
  );
  if (store.data.chatId === undefined) console.error(`Pair your phone: send this to your bot in Telegram:\n\n  /pair ${app.code}\n`);

  const ctrl = new AbortController();
  const close = async () => {
    ctrl.abort();
    clearInterval(ticker);
    app.stop(false);
    await app.idle;
    await closeBrowser();
    await hub.stop().catch(() => {});
  };
  const shutdown = async () => {
    if (ctrl.signal.aborted) return;
    await close();
    process.exit(0);
  };

  // where this process runs from, for the restart into a newer build
  const entry = realpathSync(fileURLToPath(import.meta.url));
  const root = helmFolder(entry);
  const upgrade = upgrader({
    current: VERSION,
    check: config.autoUpdate && root ? () => published(root, VERSION) : null,
    install: () => runUpdate(root),
    busy: () => app.busy || hub.busy || updating(),
    entry,
    starts: () => new Promise((done) => execFile(process.execPath, [entry, "--version"], { timeout: 15_000 }, (e) => done(!e))),
    restart: async () => {
      console.error("a newer helm-runner was built: restarting into it");
      await close();
      const env = { ...process.env, HELM_TELEGRAM_TOKEN: config.telegramToken };
      try {
        process.execve?.(process.execPath, [process.execPath, ...process.execArgv, ...process.argv.slice(1)], env);
      } catch (e) {
        console.error(String((e as Error).message ?? e));
      }
      process.exit(RESTART_STATUS);
    },
    tell: (text) => app.say(text),
  });
  const ticker = setInterval(() => {
    app.tick();
    void upgrade();
  }, TICK_MS);
  if (store.data.version !== VERSION) {
    if (store.data.version) app.say(`Helm was updated to ${VERSION} on the server.`);
    store.data.version = VERSION;
    store.save();
  }
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  console.error("helm-runner ready");
  while (!ctrl.signal.aborted) {
    try {
      for (const m of await phone.updates(ctrl.signal)) app.handle(m);
    } catch (e) {
      if (ctrl.signal.aborted) break;
      console.error(String((e as Error).message ?? e));
      await new Promise((r) => setTimeout(r, RETRY_MS));
    }
  }
}

main().catch((e) => {
  console.error(String(e?.message ?? e));
  process.exit(1);
});
