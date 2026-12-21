import { Activity as ActivityIcon, AppWindow, Gauge, MessageSquare, Route, Settings as SettingsIcon } from "lucide-react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { lazy, Suspense, useEffect, useState } from "react";
import { ActivityFeed } from "./components/Activity.tsx";
import { Approvals, Header, Hero, OfflineBanner, PausedBanner, TabStrip, UpdateBanner, WatchBar } from "./components/Cockpit.tsx";
import { FlowsView } from "./components/Flows.tsx";
import { Inspector } from "./components/inspector/Inspector.tsx";
import { Onboarding } from "./components/Onboarding.tsx";
import { Palette } from "./components/Palette.tsx";
import { SettingsView } from "./components/Settings.tsx";
import { TabsView } from "./components/TabsView.tsx";
import { Button, cx, Mark } from "./components/ui.tsx";
import { type Key, t } from "./i18n/index.ts";
import { req } from "./lib/rpc.ts";
import { useStore, type View } from "./store.ts";

// the assistant and its model client load only when the Chat view is first opened
const ChatView = lazy(() => import("./components/Chat.tsx").then((m) => ({ default: m.ChatView })));

const NAV: { id: View; label: Key; icon: typeof ActivityIcon }[] = [
  { id: "activity", label: "nav.activity", icon: ActivityIcon },
  { id: "chat", label: "nav.chat", icon: MessageSquare },
  { id: "flows", label: "nav.flows", icon: Route },
  { id: "tabs", label: "nav.tabs", icon: AppWindow },
  { id: "inspector", label: "nav.inspect", icon: Gauge },
  { id: "settings", label: "nav.settings", icon: SettingsIcon },
];

export function App() {
  const state = useStore((s) => s.state);
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  const hasActivity = useStore((s) => s.activity.length > 0);
  const eco = state?.settings.mode === "eco";
  // once opened, the chat stays: a reply goes on, and stays stoppable, while the user looks at another view
  const [chat, setChat] = useState(false);
  if (view === "chat" && !chat) setChat(true);
  useEffect(() => {
    document.documentElement.classList.toggle("eco", eco);
  }, [eco]);
  if (!state) return <Boot />;
  const onboarding = !state.conn.everConnected && state.conn.status !== "connected" && !hasActivity;
  return (
    <MotionConfig reducedMotion={eco ? "always" : "user"}>
      <div className="flex h-full flex-col">
        <Header />
        <AnimatePresence initial={false}>
          <PausedBanner key="paused" />
          <OfflineBanner key="offline" />
        </AnimatePresence>
        <UpdateBanner />
        <WatchBar />
        {onboarding && view === "activity" ? (
          <Onboarding />
        ) : (
          <>
            <TabStrip />
            <Hero />
            <Approvals />
            <main className="relative flex min-h-0 flex-1 flex-col">
              {view === "activity" && <ActivityFeed />}
              {chat && (
                <div className={view === "chat" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
                  <Suspense fallback={<div className="flex-1" />}>
                    <ChatView />
                  </Suspense>
                </div>
              )}
              {view === "flows" && <FlowsView />}
              {view === "tabs" && <TabsView />}
              {view === "inspector" && <Inspector />}
              {view === "settings" && <SettingsView />}
            </main>
          </>
        )}
        {onboarding && view === "activity" && <Approvals />}
        <Tour />
        <nav className="shrink-0 border-t hairline" aria-label={t("nav.label")}>
          <div className="flex px-1.5 pt-1">
            {NAV.map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => setView(n.id)}
                aria-current={view === n.id ? "page" : undefined}
                aria-label={t(n.label)}
                title={t(n.label)}
                className={cx(
                  "relative flex h-10 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-lg text-[10.5px] font-semibold transition-colors",
                  view === n.id ? "text-fg" : "text-faint hover:text-muted",
                )}
              >
                <n.icon className="size-[15px] shrink-0" />
                {/* a narrow panel keeps the icons and drops the words */}
                <span className="hidden max-w-full truncate px-0.5 min-[330px]:block">{t(n.label)}</span>
                {view === n.id && (
                  <motion.span
                    layoutId="nav-dot"
                    className="accent-grad absolute -top-1 h-[2px] w-6 rounded-full"
                    transition={{ duration: 0.18 }}
                  />
                )}
              </button>
            ))}
          </div>
          <footer className="flex min-w-0 items-center justify-center gap-1.5 truncate px-2 pb-1.5 pt-0.5 text-[11px] text-faint">
            <span className={cx("size-1.5 rounded-full", state.conn.status === "connected" ? "bg-ok/70" : "bg-faint")} aria-hidden />
            {t("footer.local")} · 127.0.0.1:{state.settings.port} · v{state.version}
          </footer>
        </nav>
        <Palette />
        <Toasts />
      </div>
    </MotionConfig>
  );
}

function Boot() {
  return (
    <div className="grid h-full place-items-center">
      <div className="breathe">
        <Mark size={28} />
      </div>
    </div>
  );
}

function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[72px] z-[60] flex flex-col items-center gap-1.5" aria-live="polite">
      <AnimatePresence>
        {toasts.map((t) => (
          <motion.div
            key={t.id}
            initial={{ opacity: 0, y: 8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4 }}
            transition={{ duration: 0.16 }}
            className={cx(
              "glass rounded-[10px] border px-3 py-1.5 text-[12px] font-medium shadow-soft",
              t.tone === "error" ? "border-bad/30 text-bad" : t.tone === "warn" ? "border-warn/30 text-warn" : "hairline text-fg",
            )}
          >
            {t.text}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

const TOUR = [
  { title: "tour.1.title", body: "tour.1.body" },
  { title: "tour.2.title", body: "tour.2.body" },
  { title: "tour.3.title", body: "tour.3.body" },
] as const;

function Tour() {
  const state = useStore((s) => s.state);
  const [step, setStep] = useState(0);
  const [gone, setGone] = useState(false);
  const view = useStore((s) => s.view);
  if (!state || state.tourSeen || gone || state.conn.status !== "connected" || view !== "activity") return null;
  const s = TOUR[step];
  if (!s) return null;
  const done = () => {
    setGone(true);
    void req({ cmd: "tourSeen" });
  };
  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      className="mx-3 mb-2 shrink-0 rounded-[12px] border border-cyan/30 bg-surface p-3 shadow-soft"
      role="dialog"
      aria-label={t("tour.label")}
    >
      <div className="flex items-center gap-2">
        <span className="text-[11px] font-medium text-muted">{t("tour.step", { n: step + 1, of: TOUR.length })}</span>
        <button type="button" className="ms-auto text-[11.5px] text-muted hover:text-fg" onClick={done}>
          {t("tour.skip")}
        </button>
      </div>
      <div className="mt-1 text-[13px] font-semibold">{t(s.title)}</div>
      <p className="mt-0.5 text-[12px] text-muted">{t(s.body)}</p>
      <div className="mt-2.5 flex justify-end">
        <Button size="sm" tone="primary" onClick={() => (step + 1 < TOUR.length ? setStep(step + 1) : done())}>
          {step + 1 < TOUR.length ? t("tour.next") : t("tour.done")}
        </Button>
      </div>
    </motion.div>
  );
}
