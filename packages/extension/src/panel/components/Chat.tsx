import { ArrowUp, Check, KeyRound, RotateCcw, Settings2, Square, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CHAT_KEY } from "../../common/types.ts";
import { t } from "../i18n/index.ts";
import { type ChatConfig, DEFAULT_MODEL, DEFAULT_URL, type Provider, reason, runTurn } from "../lib/assistant.ts";
import { useStore } from "../store.ts";
import { Sea } from "./Sea.tsx";
import { Button, cx, IconButton, Spinner, shortTool, toolIcon } from "./ui.tsx";

type Item =
  | { kind: "user"; text: string }
  | { kind: "assistant"; text: string }
  | { kind: "tool"; tool: string; state: "run" | "ok" | "error"; text?: string }
  | { kind: "note"; text: string; tone?: "warn" | "error" };

interface Saved {
  items: Item[];
  history: unknown[];
  provider: Provider;
  /** last used: an automatic update leaves a recent chat alone (services/update.ts) */
  at: number;
}

/** The key stays in this browser's local storage; the chat itself only lives as long as the browser session. */
const CONFIG_KEY = "assistant";
/** Most chat lines kept on screen and in the session copy. */
const MAX_ITEMS = 200;

const EXAMPLES = ["chat.ex1", "chat.ex2", "chat.ex3"] as const;

async function loadConfig(): Promise<ChatConfig | null> {
  const got = (await chrome.storage.local.get(CONFIG_KEY))[CONFIG_KEY] as ChatConfig | undefined;
  return got?.provider ? got : null;
}

export function ChatView() {
  const [cfg, setCfg] = useState<ChatConfig | null | undefined>(undefined);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    void loadConfig().then(setCfg);
  }, []);
  if (cfg === undefined) return <div className="flex-1" />;
  if (!cfg || editing)
    return (
      <Setup
        initial={cfg}
        onDone={(c) => {
          setCfg(c);
          setEditing(false);
        }}
        onForget={() => setCfg(null)}
        onCancel={cfg ? () => setEditing(false) : undefined}
      />
    );
  return <Conversation cfg={cfg} onEdit={() => setEditing(true)} />;
}

// ───────── setup ─────────

function Setup({
  initial,
  onDone,
  onForget,
  onCancel,
}: {
  initial: ChatConfig | null;
  onDone: (c: ChatConfig) => void;
  onForget: () => void;
  onCancel?: () => void;
}) {
  const [provider, setProvider] = useState<Provider>(initial?.provider ?? "anthropic");
  const [model, setModel] = useState(initial?.model ?? DEFAULT_MODEL.anthropic);
  const [url, setUrl] = useState(initial?.url ?? "");
  const [key, setKey] = useState(initial?.key ?? "");
  const pick = (p: Provider) => {
    setProvider(p);
    setModel(initial?.provider === p ? initial.model : DEFAULT_MODEL[p]);
    setUrl(initial?.provider === p ? initial.url : DEFAULT_URL[p]);
  };
  const ok = provider === "anthropic" ? key.trim().length > 0 : model.trim().length > 0 && url.trim().length > 0;
  const save = async () => {
    const c: ChatConfig = { provider, model: model.trim(), url: url.trim(), key: key.trim() };
    await chrome.storage.local.set({ [CONFIG_KEY]: c });
    onDone(c);
  };
  const forget = async () => {
    await chrome.storage.local.remove([CONFIG_KEY]);
    await chrome.storage.session.remove([CHAT_KEY]);
    setKey("");
    // the copy in memory goes too, or Cancel would carry on with the forgotten key
    onForget();
    useStore.getState().toast(t("chat.forgotten"));
  };
  const field = "h-8 w-full rounded-lg border hairline bg-ink px-2.5 text-[12.5px] outline-none focus:border-[var(--accent)]";
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
      <Sea className="mx-auto mb-2 max-w-[300px]" label={t("sea.label")} />
      <h2 className="text-[14px] font-semibold">{t("chat.setupTitle")}</h2>
      <p className="mt-1 text-[12px] text-muted">{t("chat.setupBody")}</p>
      <div role="radiogroup" aria-label={t("chat.provider")} className="mt-3 grid grid-cols-2 gap-1 rounded-lg bg-[var(--press)] p-0.5">
        {(
          [
            ["anthropic", "Claude"],
            ["openai", t("chat.compatible")],
          ] as const
        ).map(([p, name]) => (
          // biome-ignore lint/a11y/useSemanticElements: a segmented control
          <button
            key={p}
            type="button"
            role="radio"
            aria-checked={provider === p}
            onClick={() => pick(p)}
            className={cx(
              "h-7 truncate rounded-md px-2 text-[12px] font-semibold",
              provider === p ? "bg-surface text-[var(--accent-text)] shadow-soft" : "text-faint hover:text-fg",
            )}
          >
            {name}
          </button>
        ))}
      </div>
      <div className="mt-3 space-y-2.5">
        <label className="block text-[11.5px] font-medium text-muted">
          {t("chat.model")}
          <input
            className={cx(field, "mt-1")}
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder={provider === "anthropic" ? DEFAULT_MODEL.anthropic : "llama3.1, qwen2.5, gpt-4.1-mini"}
            list={provider === "anthropic" ? "claude-models" : undefined}
            spellCheck={false}
          />
          <datalist id="claude-models">
            <option value="claude-opus-5-6" />
            <option value="claude-sonnet-5-6" />
            <option value="claude-haiku-5-5" />
          </datalist>
        </label>
        <label className="block text-[11.5px] font-medium text-muted">
          {provider === "anthropic" ? t("chat.key") : t("chat.keyLocal")}
          <input
            className={cx(field, "mt-1 font-mono")}
            type="password"
            autoComplete="off"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder={provider === "anthropic" ? "sk-ant-…" : t("chat.optional")}
          />
        </label>
        <label className="block text-[11.5px] font-medium text-muted">
          {provider === "anthropic" ? t("chat.addressClaude") : t("chat.address")}
          <input
            className={cx(field, "mt-1 font-mono")}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder={provider === "anthropic" ? "https://api.anthropic.com" : DEFAULT_URL.openai}
            spellCheck={false}
          />
        </label>
      </div>
      <p className="mt-2.5 flex gap-1.5 text-[11.5px] text-faint">
        <KeyRound className="mt-0.5 size-3.5 shrink-0" />
        {t("chat.keyNote")}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button tone="primary" disabled={!ok} onClick={() => void save()}>
          <Check className="size-3.5" /> {t("chat.save")}
        </Button>
        {onCancel && (
          <Button tone="subtle" onClick={onCancel}>
            {t("chat.cancel")}
          </Button>
        )}
        {initial && (
          <Button tone="subtle" className="ms-auto" onClick={() => void forget()}>
            {t("chat.forget")}
          </Button>
        )}
      </div>
    </div>
  );
}

// ───────── conversation ─────────

function Conversation({ cfg, onEdit }: { cfg: ChatConfig; onEdit: () => void }) {
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  const history = useRef<unknown[]>([]);
  const ctrl = useRef<AbortController | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const eco = useStore((s) => s.state?.settings.mode === "eco");
  const paused = useStore((s) => Boolean(s.state?.paused));

  // the chat survives closing the panel, for this browser session only
  useEffect(() => {
    void chrome.storage.session.get(CHAT_KEY).then((r) => {
      const s = r[CHAT_KEY] as Saved | undefined;
      if (s && s.provider === cfg.provider) {
        setItems(s.items);
        history.current = s.history;
      }
    });
  }, [cfg.provider]);
  const persist = (next: Item[]) => {
    const saved: Saved = { items: next.slice(-MAX_ITEMS), history: history.current, provider: cfg.provider, at: Date.now() };
    // pictures make the copy large; past the session quota it is simply not kept
    void chrome.storage.session.set({ [CHAT_KEY]: saved }).catch(() => {});
  };

  // Stop in the header pauses Helm: the assistant stops with it
  useEffect(() => {
    if (paused) ctrl.current?.abort();
  }, [paused]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 160) el.scrollTop = el.scrollHeight;
  });

  const send = async (raw: string) => {
    const msg = raw.trim();
    if (!msg || busy) return;
    if (paused) {
      useStore.getState().toast(t("chat.paused"), "warn");
      return;
    }
    setText("");
    const c = new AbortController();
    ctrl.current = c;
    setBusy(true);
    let live: Item[] = [...items, { kind: "user", text: msg }];
    // a new chat was started meanwhile: what this reply still says belongs to no chat on screen
    const current = () => ctrl.current === c;
    const show = (next: Item[]) => {
      if (!current()) return;
      live = next.slice(-MAX_ITEMS);
      setItems(live);
    };
    show(live);
    try {
      await runTurn(cfg, history.current, msg, eco, {
        signal: c.signal,
        text: (d) => {
          const last = live.at(-1);
          show(
            last?.kind === "assistant"
              ? [...live.slice(0, -1), { kind: "assistant", text: last.text + d }]
              : [...live, { kind: "assistant", text: d }],
          );
        },
        tool: (name) => {
          const at = live.length;
          show([...live, { kind: "tool", tool: name, state: "run" }]);
          return (r) => {
            const first = r.text.split("\n").find((l) => l.trim()) ?? "";
            show(
              live.map((it, i) => (i === at ? { kind: "tool", tool: name, state: r.ok ? "ok" : "error", text: first.slice(0, 140) } : it)),
            );
          };
        },
        note: (t, tone) => show([...live, { kind: "note", text: t, ...(tone ? { tone } : {}) }]),
      });
    } catch (e) {
      show([...live, { kind: "note", text: reason(e), tone: c.signal.aborted ? "warn" : "error" }]);
    } finally {
      if (current()) {
        setBusy(false);
        ctrl.current = null;
        persist(live);
        requestAnimationFrame(() => box.current?.focus());
      }
    }
  };

  const reset = () => {
    ctrl.current?.abort();
    ctrl.current = null;
    setBusy(false);
    history.current = [];
    setItems([]);
    void chrome.storage.session.remove(CHAT_KEY);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b hairline px-3 py-1.5">
        <span className="min-w-0 flex-1 truncate text-[11.5px] text-faint">
          {cfg.model || DEFAULT_MODEL[cfg.provider]}
          {eco && " · eco"}
        </span>
        <IconButton label={t("chat.new")} onClick={reset} disabled={!items.length && !busy}>
          <RotateCcw className="size-3.5" />
        </IconButton>
        <IconButton label={t("chat.settings")} onClick={onEdit} disabled={busy}>
          <Settings2 className="size-3.5" />
        </IconButton>
      </div>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-3 py-3" aria-live="polite">
        {!items.length ? (
          <div className="mx-auto flex h-full max-w-[340px] flex-col justify-center text-center">
            <Sea className="mb-2" label={t("sea.label")} />
            <div className="text-[14px] font-semibold">{t("chat.where")}</div>
            <p className="mt-1 text-[12px] text-muted">{t("chat.ask")}</p>
            <div className="mt-3 flex flex-col gap-1.5">
              {EXAMPLES.map((e) => (
                <button
                  key={e}
                  type="button"
                  onClick={() => void send(t(e))}
                  className="truncate rounded-lg border hairline bg-surface px-3 py-1.5 text-start text-[12px] text-fg hover-bg"
                >
                  {t(e)}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <ol className="space-y-2">
            {items.map((it, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the list only grows at the end
              <li key={i}>
                <Line item={it} />
              </li>
            ))}
            {busy && items.at(-1)?.kind === "user" && (
              <li className="flex items-center gap-2 text-[12px] text-faint">
                <Spinner className="size-3.5" /> {t("chat.thinking")}
              </li>
            )}
          </ol>
        )}
      </div>
      <form
        className="shrink-0 border-t hairline p-2"
        onSubmit={(e) => {
          e.preventDefault();
          void send(text);
        }}
      >
        <div className="flex items-end gap-1.5 rounded-[12px] border hairline bg-surface p-1.5 focus-within:border-[var(--accent)]">
          <textarea
            ref={box}
            data-plain
            value={text}
            rows={1}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send(text);
              }
            }}
            placeholder={busy ? t("chat.working") : t("chat.placeholder")}
            aria-label={t("chat.message")}
            className="max-h-[30vh] min-h-[28px] flex-1 resize-none bg-transparent px-1.5 py-1 text-[13px] outline-none [field-sizing:content] placeholder:text-faint"
          />
          {busy ? (
            <IconButton label={t("chat.stop")} onClick={() => ctrl.current?.abort()} className="bg-bad/12 text-bad">
              <Square className="size-3.5 fill-current" />
            </IconButton>
          ) : (
            <IconButton label={t("chat.send")} type="submit" disabled={!text.trim()} className="accent-grad text-[#04211f]">
              <ArrowUp className="size-4" />
            </IconButton>
          )}
        </div>
      </form>
    </div>
  );
}

function Line({ item }: { item: Item }) {
  if (item.kind === "user")
    return (
      <div className="ms-auto w-fit max-w-[88%] whitespace-pre-wrap break-words rounded-[12px] rounded-ee-[4px] bg-[var(--press)] px-3 py-1.5 text-[13px]">
        {item.text}
      </div>
    );
  if (item.kind === "assistant") return <div className="whitespace-pre-wrap break-words text-[13px] leading-relaxed">{item.text}</div>;
  if (item.kind === "note")
    return (
      <div className={cx("rounded-lg px-2.5 py-1.5 text-[12px]", item.tone === "error" ? "bg-bad/10 text-bad" : "bg-warn/10 text-warn")}>
        {item.text}
      </div>
    );
  const Icon = toolIcon(item.tool);
  return (
    <div className="flex min-w-0 items-center gap-2 text-[12px] text-muted">
      {item.state === "run" ? (
        <Spinner className="size-3.5 shrink-0" />
      ) : item.state === "ok" ? (
        <Icon className="size-3.5 shrink-0 text-[var(--accent-text)]" />
      ) : (
        <X className="size-3.5 shrink-0 text-bad" />
      )}
      <span className="shrink-0 font-medium text-fg">{shortTool(item.tool)}</span>
      {item.text && <span className="min-w-0 truncate text-faint">{item.text}</span>}
    </div>
  );
}
