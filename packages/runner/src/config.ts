import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_PORT } from "@helm/shared";

export interface Config {
  telegramToken: string;
  telegramApi: string;
  port: number;
  stateDir: string;
  /** "": use a browser that is already running with Helm loaded */
  browser: string;
  headful: boolean;
  claude: string;
  model?: string;
  taskTimeoutMs: number;
  autoUpdate: boolean;
}

const BROWSERS = ["/usr/bin/brave-browser", "/usr/bin/brave", "/usr/bin/chromium-browser", "/usr/bin/chromium"];

export function loadConfig(env: Readonly<Record<string, string | undefined>> = process.env): Config {
  const token = env.HELM_TELEGRAM_TOKEN ?? (env.HELM_TELEGRAM_TOKEN_FILE ? readFileSync(env.HELM_TELEGRAM_TOKEN_FILE, "utf8") : "");
  if (!token.trim()) throw new Error("Set HELM_TELEGRAM_TOKEN (from @BotFather) or HELM_TELEGRAM_TOKEN_FILE.");
  const port = Number(env.HELM_PORT ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`invalid port ${env.HELM_PORT}`);
  const minutes = Number(env.HELM_TASK_MINUTES ?? 15);
  if (!(minutes > 0)) throw new Error(`invalid HELM_TASK_MINUTES ${env.HELM_TASK_MINUTES}`);
  const browser = env.HELM_BROWSER ?? BROWSERS.find((p) => existsSync(p));
  if (browser === undefined) throw new Error('No Brave or Chromium found. Set HELM_BROWSER to its path, or to "" to start one yourself.');
  return {
    telegramToken: token.trim(),
    telegramApi: env.HELM_TELEGRAM_API ?? "https://api.telegram.org",
    port,
    // absolute: the agent runs in a folder inside it
    stateDir: resolve(env.HELM_STATE_DIR ?? join(homedir(), ".local", "state", "helm-runner")),
    browser,
    headful: env.HELM_HEADFUL === "1",
    claude: env.HELM_CLAUDE ?? "claude",
    model: env.HELM_MODEL || undefined,
    taskTimeoutMs: minutes * 60_000,
    autoUpdate: env.HELM_AUTO_UPDATE !== "0",
  };
}
