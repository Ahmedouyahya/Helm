import { DEFAULT_PORT } from "@helm/shared/constants";
import { Check, Copy, RotateCw } from "lucide-react";
import { motion } from "motion/react";
import { useState } from "react";
import { inFirefox } from "../../common/browser.ts";
import { t } from "../i18n/index.ts";
import { copy } from "../lib/clipboard.ts";
import { mcpSnippet } from "../lib/mcp-snippet.ts";
import { req } from "../lib/rpc.ts";
import { useStore } from "../store.ts";
import { Button, cx, Mark, Spinner, useNow } from "./ui.tsx";

const COMMAND = inFirefox() ? "npm run quickstart -- --browser firefox" : "npm run quickstart";

export function Onboarding() {
  const conn = useStore((s) => s.state?.conn);
  // the retry countdown only ticks while there is one to show
  const now = useNow(Boolean(conn?.nextRetryAt) && conn?.status !== "connected", 250);
  const [showCfg, setShowCfg] = useState(false);
  // a bridge that is running but turns this browser away needs the user, not another retry
  const refused = conn?.refused ? conn.lastError : undefined;
  const retryIn = conn?.nextRetryAt ? Math.max(0, Math.ceil((conn.nextRetryAt - now) / 1000)) : 0;
  const steps = [
    { title: t("start.1"), body: t("start.1b"), code: COMMAND },
    { title: t("start.2"), body: t("start.2b") },
    { title: t("start.3"), body: t("start.3b") },
  ];
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6 pt-6">
      <div className="flex flex-col items-center text-center">
        <motion.div
          initial={{ scale: 0.85, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ duration: 0.4, ease: [0.2, 0.8, 0.2, 1] }}
          className="relative mb-4"
        >
          <div className="absolute inset-0 rounded-full bg-cyan/20 blur-2xl" />
          <div className="relative grid size-16 place-items-center rounded-2xl border hairline bg-surface">
            <Mark size={36} spin />
          </div>
        </motion.div>
        <h1 className="text-[17px] font-semibold tracking-[-0.01em]">
          {t("start.title1")} <span className="text-grad">{t("start.title2")}</span>
        </h1>
        <p className="mt-1 max-w-[280px] text-[12.5px] text-muted">{t("start.intro")}</p>
      </div>

      <ol className="mt-6 space-y-2">
        {steps.map((s, i) => (
          <motion.li
            key={s.title}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.08 * i + 0.15, duration: 0.2 }}
            className="flex gap-3 rounded-[12px] border hairline bg-surface p-3"
          >
            <span className="grid size-6 shrink-0 place-items-center rounded-full border hairline text-[11px] font-semibold text-muted">
              {i + 1}
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[12.5px] font-semibold">{s.title}</div>
              <p className="mt-0.5 text-[12px] leading-snug text-muted">{s.body}</p>
              {s.code && (
                <button
                  type="button"
                  onClick={() => void copy(s.code ?? "", t("start.cmdCopied"))}
                  className="mt-2 flex w-full items-center gap-2 rounded-lg border hairline bg-ink px-2.5 py-1.5 text-start font-mono text-[12px] hover-bg"
                >
                  <span className="text-faint">$</span>
                  <span className="flex-1">{s.code}</span>
                  <Copy className="size-3.5 text-faint" />
                </button>
              )}
            </div>
          </motion.li>
        ))}
      </ol>

      <div
        className={cx(
          "mt-4 flex items-center gap-2.5 rounded-[12px] border p-3",
          conn?.status === "connected" ? "border-ok/30 bg-ok/[.06]" : "hairline bg-surface",
        )}
        aria-live="polite"
      >
        {conn?.status === "connected" ? <Check className="size-4 text-ok" /> : <Spinner className="text-warn" />}
        <div className="min-w-0 flex-1 text-[12px]">
          <div className="font-medium">
            {conn?.status === "connected" ? t("start.connected") : t("start.waiting", { port: conn?.port ?? DEFAULT_PORT })}
          </div>
          <div className="text-[11.5px] text-muted">
            {conn?.status === "connected"
              ? t("start.set")
              : (refused ?? (retryIn ? t("bar.retryIn", { n: retryIn }) : t("start.checking")))}
          </div>
        </div>
        <Button size="sm" onClick={() => void req({ cmd: "reconnect" })}>
          <RotateCw className="size-3.5" /> {t("common.retry")}
        </Button>
      </div>

      <div className="mt-3 text-center">
        <button
          type="button"
          className="text-[11.5px] text-muted underline-offset-2 hover:text-fg hover:underline"
          onClick={() => setShowCfg((v) => !v)}
        >
          {showCfg ? t("start.hide") : t("start.manual")}
        </button>
        {showCfg && (
          <div className="relative mt-2 text-start">
            <pre className="mono overflow-x-auto rounded-lg border hairline bg-surface p-2.5 text-muted">
              {mcpSnippet(conn?.port ?? DEFAULT_PORT)}
            </pre>
            <button
              type="button"
              aria-label={t("start.copySnippet")}
              onClick={() => void copy(mcpSnippet(conn?.port ?? DEFAULT_PORT), t("start.snippetCopied"))}
              className="absolute right-2 top-2 text-faint hover:text-fg"
            >
              <Copy className="size-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
