import { DEFAULT_PORT } from "@helm/shared/constants";
import { Check, Copy, Download, KeyRound, Plus, RotateCw, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { MemorySite, Settings as S, SecretInfo, Theme, UpdateInfo } from "../../common/types.ts";
import { copy } from "../lib/clipboard.ts";
import { exportActivity } from "../lib/export-activity.ts";
import { mcpSnippet } from "../lib/mcp-snippet.ts";
import { req, setSettings } from "../lib/rpc.ts";
import { useStore } from "../store.ts";

import { ModeSwitch } from "./Cockpit.tsx";
import { LanguageRow } from "./LanguageRow.tsx";
import { Button, cx, hostOf, IconButton, SectionTitle, Toggle } from "./ui.tsx";

function Row({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="text-[12.5px] font-medium">{title}</div>
        {hint && <div className="text-[11.5px] leading-snug text-muted">{hint}</div>}
      </div>
      {children}
    </div>
  );
}

function Card({ children }: { children: React.ReactNode }) {
  return <div className="divide-y divide-[var(--line)] rounded-[12px] border hairline bg-surface px-3">{children}</div>;
}

export function SettingsView() {
  const activityCount = useStore((s) => s.activity.length);
  const state = useStore((s) => s.state);
  const [port, setPort] = useState(String(state?.settings.port ?? DEFAULT_PORT));
  const [sens, setSens] = useState("");
  const [token, setToken] = useState(state?.settings.token ?? "");
  const [sites, setSites] = useState<MemorySite[]>([]);
  useEffect(() => setPort(String(state?.settings.port ?? DEFAULT_PORT)), [state?.settings.port]);
  useEffect(() => setToken(state?.settings.token ?? ""), [state?.settings.token]);
  const refreshSites = useCallback(() => void req({ cmd: "memorySites" }).then(setSites, () => {}), []);
  useEffect(refreshSites, [refreshSites]);
  if (!state) return null;
  const forgetSite = async (site?: string) => {
    await req({ cmd: "memoryForget", site });
    refreshSites();
  };
  const s = state.settings;
  const set = (patch: Partial<S>) => void setSettings(patch);
  const savePort = () => {
    const n = Number(port);
    if (Number.isInteger(n) && n > 0 && n < 65536 && n !== s.port) set({ port: n });
    else setPort(String(s.port));
  };
  const saveToken = () => {
    if (token.trim() !== s.token) set({ token: token.trim() });
  };
  return (
    <div data-pane="settings" className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 pb-6 pt-2">
      <section>
        <SectionTitle title="Connection" />
        <Card>
          <Row title="Bridge port" hint="WebSocket on 127.0.0.1 only. Must match HELM_PORT.">
            <input
              value={port}
              inputMode="numeric"
              onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))}
              onBlur={savePort}
              onKeyDown={(e) => e.key === "Enter" && savePort()}
              aria-label="Bridge port"
              className="h-7 w-[74px] rounded-[8px] border hairline bg-ink px-2 text-end font-mono text-[12px] outline-none focus:border-cyan/50"
            />
          </Row>
          <Row
            title="Bridge token"
            hint="Optional. Set the same value as HELM_TOKEN on the bridge when other accounts share this computer."
          >
            <input
              type="password"
              value={token}
              autoComplete="off"
              spellCheck={false}
              placeholder="None"
              onChange={(e) => setToken(e.target.value)}
              onBlur={saveToken}
              onKeyDown={(e) => e.key === "Enter" && saveToken()}
              aria-label="Bridge token"
              className="h-7 w-[120px] rounded-[8px] border hairline bg-ink px-2 font-mono text-[12px] outline-none focus:border-cyan/50"
            />
          </Row>
          <Row
            title={state.conn.status === "connected" ? "Connected" : "Not connected"}
            hint={
              state.conn.status === "connected"
                ? `Bridge ${state.conn.serverVersion} · ${state.conn.latency ?? "–"} ms`
                : state.conn.lastError
            }
          >
            <Button size="sm" onClick={() => void req({ cmd: "reconnect" })}>
              <RotateCw className="size-3.5" /> Reconnect
            </Button>
          </Row>
          <Row title="MCP config" hint="For any MCP client. Or run npm run quickstart in the Helm folder.">
            <Button size="sm" onClick={() => void copy(mcpSnippet(s.port), "MCP config copied")}>
              <Copy className="size-3.5" /> Copy
            </Button>
          </Row>
        </Card>
      </section>

      <section>
        <SectionTitle title="Behavior" />
        <Card>
          <Row title="On-page overlay" hint="Status glow, Stop pill and paused banner on the page.">
            <Toggle label="On-page overlay" checked={s.overlay} onChange={(v) => set({ overlay: v })} />
          </Row>
          <Row title="Mode" hint="Fast marks each target. Demo shows every step with a cursor. Eco keeps results short and draws nothing.">
            <ModeSwitch mode={s.mode} names />
          </Row>
          {s.mode === "demo" && (
            <Row title="Demo pace" hint="Slow leaves time to explain each step. Also on the page caption.">
              <Choice
                label="Demo pace"
                value={s.demoSpeed}
                options={[
                  { value: 0.5, name: "Slow" },
                  { value: 1, name: "Normal" },
                  { value: 2, name: "Quick" },
                ]}
                onChange={(demoSpeed) => set({ demoSpeed })}
              />
            </Row>
          )}
          <Row title="Screen view" hint={VISION_HINT[s.vision]}>
            <Choice
              label="Screen view"
              value={s.vision}
              options={[
                { value: "off", name: "Off" },
                { value: "ask", name: "On request" },
                { value: "auto", name: "Every step" },
              ]}
              onChange={(vision) => set({ vision })}
            />
          </Row>
          <Row title="Follow the agent" hint="Bring the tab the agent works on to the front. Demo mode always does.">
            <Toggle label="Follow the agent" checked={s.followAgent} onChange={(v) => set({ followAgent: v })} />
          </Row>
          <Row title="Auto deep mode" hint="Let the agent turn on deep mode without asking.">
            <Toggle label="Auto deep mode" checked={s.autoDeep} onChange={(v) => set({ autoDeep: v })} />
          </Row>
          <Row title="Notifications" hint="Ask for approvals when the panel is closed.">
            <Toggle label="Notifications" checked={s.notifications} onChange={(v) => set({ notifications: v })} />
          </Row>
          <Row title="Page dialogs" hint="alert / confirm / prompt on Helm tabs.">
            <select
              value={s.dialogPolicy}
              onChange={(e) => set({ dialogPolicy: e.target.value as S["dialogPolicy"] })}
              aria-label="Dialog policy"
              className="h-7 rounded-[8px] border hairline bg-ink px-2 text-[12px] outline-none"
            >
              <option value="accept">Accept</option>
              <option value="dismiss">Dismiss</option>
              <option value="ask">Ask me</option>
            </select>
          </Row>
        </Card>
      </section>

      <section>
        <SectionTitle title="Safety" />
        <Card>
          <Row title="Helm guard" hint={GUARD_HINT[s.guard]}>
            <Choice
              label="Helm guard"
              value={s.guard}
              options={[
                { value: "off", name: "Off" },
                { value: "on", name: "On" },
                { value: "strict", name: "Strict" },
              ]}
              onChange={(guard) => set({ guard })}
            />
          </Row>
          {s.guard !== "off" && <ReviewerRows s={s} set={set} />}
          <Row title="Confirm risky actions" hint="Ask before clicks like Pay, Buy, Transfer or Delete.">
            <Toggle label="Confirm risky actions" checked={s.confirmRisky} onChange={(v) => set({ confirmRisky: v })} />
          </Row>
          <Row title="Guard sensitive sites" hint="Ask once per tab before acting on these, even in Helm tabs.">
            <Toggle label="Guard sensitive sites" checked={s.guardSensitive} onChange={(v) => set({ guardSensitive: v })} />
          </Row>
          <div className={cx("py-2", !s.guardSensitive && "opacity-50")}>
            <div className="flex flex-wrap gap-1">
              {s.sensitiveSites.map((p) => (
                <span
                  key={p}
                  className="inline-flex items-center gap-1 rounded-md border hairline bg-ink px-1.5 py-0.5 font-mono text-[11px]"
                >
                  {p}
                  <button
                    type="button"
                    aria-label={`Remove ${p}`}
                    className="text-faint hover:text-bad"
                    onClick={() => set({ sensitiveSites: s.sensitiveSites.filter((x) => x !== p) })}
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
            </div>
            <form
              className="mt-2 flex gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                const v = sens.trim().toLowerCase();
                if (v && !s.sensitiveSites.includes(v)) set({ sensitiveSites: [...s.sensitiveSites, v] });
                setSens("");
              }}
            >
              <input
                value={sens}
                onChange={(e) => setSens(e.target.value)}
                placeholder="bank.example.com or *.bank"
                aria-label="Add sensitive site"
                className="h-7 min-w-0 flex-1 rounded-[8px] border hairline bg-ink px-2 text-[12px] outline-none placeholder:text-faint focus:border-cyan/50"
              />
              <Button size="sm" type="submit">
                Add
              </Button>
            </form>
          </div>
        </Card>
      </section>

      <section>
        <SectionTitle
          title="Site memory"
          right={
            sites.length > 0 && (
              <Button size="sm" tone="subtle" onClick={() => void forgetSite()}>
                <Trash2 className="size-3.5" /> Forget all
              </Button>
            )
          }
        />
        <Card>
          <Row
            title="Remember what works"
            hint="Per site, Helm keeps the actions that worked and where they led, and gives them to the agent on the next visit. Stored on this device only. Typed text is never kept, and sensitive sites and private windows are skipped."
          >
            <Toggle label="Site memory" checked={s.memory} onChange={(v) => set({ memory: v })} />
          </Row>
          {sites.map((m) => (
            <Row
              key={m.site}
              title={hostOf(m.site)}
              hint={`${m.pages} page${m.pages === 1 ? "" : "s"} · ${m.steps} step${m.steps === 1 ? "" : "s"}${m.notes ? ` · ${m.notes} note${m.notes === 1 ? "" : "s"}` : ""}`}
            >
              <IconButton label={`Forget ${hostOf(m.site)}`} className="size-7" onClick={() => void forgetSite(m.site)}>
                <Trash2 className="size-3.5" />
              </IconButton>
            </Row>
          ))}
        </Card>
      </section>

      <SecretsSection site={hostOf(state.tabs.find((t) => t.active && t.granted)?.url ?? "")} />

      <section>
        <SectionTitle title="Site grants" />
        <Card>
          {state.grants.length ? (
            state.grants.map((g) => (
              <Row key={g} title={g}>
                <IconButton label={`Revoke ${g}`} className="size-7" onClick={() => void req({ cmd: "revokeGrant", origin: g })}>
                  <Trash2 className="size-3.5" />
                </IconButton>
              </Row>
            ))
          ) : (
            <p className="py-3 text-[12px] text-muted">No sites are granted permanently. "Always this site" on a claim adds one here.</p>
          )}
        </Card>
      </section>

      <section>
        <SectionTitle title="Deep mode sites" />
        <Card>
          {state.settings.deepSites.length ? (
            state.settings.deepSites.map((o) => (
              <Row key={o} title={o}>
                <IconButton
                  label={`Ask again before deep mode on ${o}`}
                  className="size-7"
                  onClick={() => void setSettings({ deepSites: state.settings.deepSites.filter((x) => x !== o) })}
                >
                  <Trash2 className="size-3.5" />
                </IconButton>
              </Row>
            ))
          ) : (
            <p className="py-3 text-[12px] text-muted">No sites. "Always" on a deep mode request adds the site here.</p>
          )}
        </Card>
      </section>

      <section>
        <SectionTitle title="Appearance" />
        <Card>
          <Row title="Theme">
            <div className="flex rounded-lg border hairline bg-ink p-0.5">
              {(["dark", "light", "system"] as Theme[]).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => set({ theme: t })}
                  className={cx(
                    "h-6 rounded-md px-2 text-[11.5px] font-semibold capitalize transition-colors",
                    s.theme === t ? "bg-[var(--press)] text-fg" : "text-muted hover:text-fg",
                  )}
                  aria-pressed={s.theme === t}
                >
                  {t}
                </button>
              ))}
            </div>
          </Row>
          <LanguageRow />
        </Card>
      </section>

      <section>
        <SectionTitle title="Data" />
        <Card>
          <Row title="Activity log" hint={`${activityCount} entries kept for this browser session.`}>
            <div className="flex gap-1">
              <Button size="sm" onClick={() => void exportActivity("json")}>
                <Download className="size-3.5" /> JSON
              </Button>
              <Button size="sm" onClick={() => void exportActivity("md")}>
                <Download className="size-3.5" /> MD
              </Button>
              <IconButton label="Clear activity" className="size-7" onClick={() => void req({ cmd: "clearActivity" })}>
                <Trash2 className="size-3.5" />
              </IconButton>
            </div>
          </Row>
        </Card>
      </section>

      <section>
        <SectionTitle title="About" />
        <Card>
          <Row title={`Helm ${state.version}`} hint={`Extension ${chrome.runtime.id}`}>
            <span className="inline-flex items-center gap-1 text-[11.5px] text-ok">
              <Check className="size-3.5" /> Local only
            </span>
          </Row>
          <UpdateRow />
          <p className="py-2 text-[11.5px] leading-relaxed text-muted">
            No API keys, no telemetry, no remote code. Everything stays between this browser and the bridge on 127.0.0.1. Page content is
            untrusted - a page can try to steer the agent, so Helm shows every action and Stop always works.
          </p>
        </Card>
      </section>
    </div>
  );
}

/** A small segmented control for a setting with a few named values. */
function Choice<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; name: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex shrink-0 rounded-lg border hairline bg-ink p-0.5">
      {options.map((o) => (
        // biome-ignore lint/a11y/useSemanticElements: a segmented control, not a form field
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          onClick={() => o.value !== value && onChange(o.value)}
          className={cx(
            "h-6 rounded-md px-2 text-[11.5px] font-semibold transition-colors",
            o.value === value ? "bg-[var(--press)] text-fg" : "text-muted hover:text-fg",
          )}
        >
          {o.name}
        </button>
      ))}
    </div>
  );
}

const GUARD_HINT = {
  off: "No review. Turn on to catch prompt injection on pages and calls that could leak your data.",
  on: "Marks page text that gives the agent orders, and asks you before calls that look harmful. Local rules, under a millisecond.",
  strict: "Also removes those lines from what the agent reads, and asks before anything the rules flag.",
} as const;

/** The optional second-opinion model: any OpenAI-compatible endpoint, local (Ollama, LM Studio) or hosted. */
function ReviewerRows({ s, set }: { s: S; set: (p: Partial<S>) => void }) {
  const [url, setUrl] = useState(s.reviewerUrl);
  const [model, setModel] = useState(s.reviewerModel);
  const [key, setKey] = useState("");
  const [test, setTest] = useState<{ busy?: boolean; text?: string; ok?: boolean }>({});
  const field =
    "h-7 min-w-0 flex-1 rounded-[8px] border hairline bg-ink px-2 text-[12px] outline-none placeholder:text-faint focus:border-cyan/50";
  const save = () => {
    const patch: Partial<S> = {};
    if (url.trim() !== s.reviewerUrl) patch.reviewerUrl = url.trim();
    if (model.trim() !== s.reviewerModel) patch.reviewerModel = model.trim();
    if (key) patch.reviewerKey = key;
    if (Object.keys(patch).length) void setSettings(patch).catch((e: Error) => setTest({ text: e.message, ok: false }));
    setKey("");
  };
  const run = async () => {
    save();
    setTest({ busy: true });
    const r = await req({ cmd: "reviewerTest" }).catch((e: Error) => ({ ok: false, error: e.message }) as const);
    setTest({
      ok: r.ok,
      text: r.ok ? `Works: flagged a test injection in ${"ms" in r ? r.ms : "?"} ms.` : (r.error ?? "No answer."),
    });
  };
  return (
    <div className="space-y-1.5 py-2">
      <div className="text-[12.5px] font-medium">Reviewer model (optional)</div>
      <div className="text-[11.5px] leading-snug text-muted">
        A second opinion on what the rules flag, from any OpenAI-compatible endpoint: Ollama, LM Studio, llama.cpp or a hosted API. Leave it
        empty to use the rules alone. Only flagged text and calls are sent.
      </div>
      <input
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        onBlur={save}
        placeholder="http://127.0.0.1:11434/v1"
        aria-label="Reviewer endpoint"
        className={cx(field, "w-full font-mono")}
      />
      <div className="flex gap-1.5">
        <input
          value={model}
          onChange={(e) => setModel(e.target.value)}
          onBlur={save}
          placeholder="llama-guard3:1b"
          aria-label="Reviewer model"
          className={cx(field, "font-mono")}
        />
        <input
          value={key}
          type="password"
          autoComplete="off"
          onChange={(e) => setKey(e.target.value)}
          onBlur={save}
          placeholder={s.reviewerKey ? "Key saved" : "API key, if needed"}
          aria-label="Reviewer API key"
          className={field}
        />
      </div>
      <div className="flex items-center gap-2">
        <Button size="sm" tone="subtle" disabled={test.busy || !url.trim() || !model.trim()} onClick={() => void run()}>
          {test.busy ? "Testing" : "Test"}
        </Button>
        {s.reviewerKey && (
          <Button size="sm" tone="subtle" onClick={() => set({ reviewerKey: "" })}>
            Forget key
          </Button>
        )}
        {test.text && <span className={cx("min-w-0 truncate text-[11.5px]", test.ok ? "text-ok" : "text-bad")}>{test.text}</span>}
      </div>
    </div>
  );
}

const VISION_HINT = {
  off: "The agent never gets pictures of the page, only its text and structure.",
  ask: "The agent gets a screenshot when it asks for one. Needs a model that reads images.",
  auto: "A picture of the page goes with every action, when the tab is showing. Uses more tokens.",
} as const;

/** Looks for a newer Helm only when asked, then says how to get it. */
function UpdateRow() {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const check = async () => {
    setBusy(true);
    setInfo(await req({ cmd: "updateCheck" }).catch((e: Error) => ({ current: "", newer: false, error: e.message })));
    setBusy(false);
  };
  const hint = !info
    ? "Asks GitHub for the latest version. Nothing else is sent, and only when you click."
    : info.error
      ? info.error
      : info.newer
        ? `Version ${info.latest} is out. In the Helm folder run npm run update, then reload the extension here.`
        : "You have the newest version.";
  return (
    <Row title="Updates" hint={hint}>
      <div className="flex shrink-0 gap-1.5">
        {info?.newer && (
          <Button size="sm" onClick={() => void req({ cmd: "reloadExtension" })}>
            <RotateCw className="size-3.5" /> Reload
          </Button>
        )}
        <Button size="sm" tone="subtle" disabled={busy} onClick={() => void check()}>
          {busy ? "Checking" : "Check"}
        </Button>
      </div>
    </Row>
  );
}

/** Values the agent may type but never read, each tied to the sites it may be typed on. */
function SecretsSection({ site }: { site: string }) {
  const [list, setList] = useState<SecretInfo[]>([]);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [sites, setSites] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  useEffect(() => void req({ cmd: "secrets" }).then(setList, () => {}), []);
  const start = () => {
    setName("");
    setValue("");
    setNote("");
    setSites(site);
    setError("");
    setOpen(true);
  };
  const save = async () => {
    try {
      setList(await req({ cmd: "secretSave", name, value, note, sites: sites.split(/[\s,]+/).filter(Boolean) }));
      setOpen(false);
      setValue("");
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const field = "h-7 w-full rounded-lg border hairline bg-ink px-2 text-[12px] outline-none focus:border-[var(--accent-text)]";
  return (
    <section>
      <SectionTitle
        title="Secrets"
        right={
          !open && (
            <Button size="sm" tone="subtle" onClick={start}>
              <Plus className="size-3.5" /> Add
            </Button>
          )
        }
      />
      <Card>
        {!list.length && !open && (
          <p className="py-3 text-[12px] leading-snug text-muted">
            Save a password, card number or address here and the agent can type it on the sites you name, without ever seeing it.
          </p>
        )}
        {list.map((x) => (
          <Row key={x.name} title={x.name} hint={`${x.note ? `${x.note} · ` : ""}${x.sites.join(", ")}`}>
            <KeyRound className="size-3.5 shrink-0 text-faint" />
            <IconButton
              label={`Delete ${x.name}`}
              className="size-7"
              onClick={() => void req({ cmd: "secretDelete", name: x.name }).then(setList)}
            >
              <Trash2 className="size-3.5" />
            </IconButton>
          </Row>
        ))}
        {open && (
          <form
            className="space-y-2 py-3"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <input
              className={field}
              aria-label="Name"
              placeholder="Name, e.g. Shop password"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <input
              className={field}
              aria-label="Value"
              type="password"
              autoComplete="off"
              placeholder="Value, 4 characters or more (never shown again)"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
            <input
              className={field}
              aria-label="Sites"
              placeholder="Sites, e.g. shop.example.com, or *.example.com for subdomains"
              value={sites}
              onChange={(e) => setSites(e.target.value)}
            />
            <input
              className={field}
              aria-label="What it is for"
              placeholder="What it is for (the agent sees this)"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            {error && <p className="text-[11.5px] text-bad">{error}</p>}
            <div className="flex justify-end gap-1.5">
              <Button size="sm" tone="subtle" type="button" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button size="sm" type="submit">
                Save
              </Button>
            </div>
          </form>
        )}
      </Card>
    </section>
  );
}
