import { DEFAULT_PORT } from "@helm/shared/constants";
import { Check, Copy, Download, KeyRound, Plus, RotateCw, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { inFirefox } from "../../common/browser.ts";
import type { Access, MemorySite, Settings as S, SecretInfo, Theme, UpdateInfo } from "../../common/types.ts";
import { t } from "../i18n/index.ts";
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
    // a wide control goes under its text in a narrow panel instead of squeezing it
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2">
      <div className="min-w-0 flex-1 basis-[170px]">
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
        <SectionTitle title={t("set.connection")} />
        <Card>
          <Row title={t("set.port")} hint={t("set.portHint")}>
            <input
              value={port}
              inputMode="numeric"
              onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))}
              onBlur={savePort}
              onKeyDown={(e) => e.key === "Enter" && savePort()}
              aria-label={t("set.port")}
              className="h-7 w-[74px] rounded-[8px] border hairline bg-ink px-2 text-end font-mono text-[12px] outline-none focus:border-cyan/50"
            />
          </Row>
          <Row title={t("set.token")} hint={t("set.tokenHint")}>
            <input
              type="password"
              value={token}
              autoComplete="off"
              spellCheck={false}
              placeholder={t("set.noToken")}
              onChange={(e) => setToken(e.target.value)}
              onBlur={saveToken}
              onKeyDown={(e) => e.key === "Enter" && saveToken()}
              aria-label={t("set.token")}
              className="h-7 w-[120px] rounded-[8px] border hairline bg-ink px-2 font-mono text-[12px] outline-none focus:border-cyan/50"
            />
          </Row>
          <Row
            title={state.conn.status === "connected" ? t("set.connected") : t("set.notConnected")}
            hint={
              state.conn.status === "connected"
                ? t("set.bridgeInfo", { v: state.conn.serverVersion ?? "", ms: state.conn.latency ?? "–" })
                : state.conn.lastError
            }
          >
            <Button size="sm" onClick={() => void req({ cmd: "reconnect" })}>
              <RotateCw className="size-3.5" /> {t("set.reconnect")}
            </Button>
          </Row>
          <Row title={t("set.mcp")} hint={t("set.mcpHint")}>
            <Button size="sm" onClick={() => void copy(mcpSnippet(s.port), t("set.mcpCopied"))}>
              <Copy className="size-3.5" /> {t("set.copy")}
            </Button>
          </Row>
        </Card>
      </section>

      <section>
        <SectionTitle title={t("set.behavior")} />
        <Card>
          <Row title={t("set.overlay")} hint={t("set.overlayHint")}>
            <Toggle label={t("set.overlay")} checked={s.overlay} onChange={(v) => set({ overlay: v })} />
          </Row>
          <Row title={t("mode.label")} hint={t("set.modeHint")}>
            <ModeSwitch mode={s.mode} names />
          </Row>
          {s.mode === "demo" && (
            <Row title={t("set.pace")} hint={t("set.paceHint")}>
              <Choice
                label={t("set.pace")}
                value={s.demoSpeed}
                options={[
                  { value: 0.5, name: t("set.slow") },
                  { value: 1, name: t("set.normal") },
                  { value: 2, name: t("set.quick") },
                ]}
                onChange={(demoSpeed) => set({ demoSpeed })}
              />
            </Row>
          )}
          <Row title={t("set.vision")} hint={t(`set.vision.${s.vision}`)}>
            <Choice
              label={t("set.vision")}
              value={s.vision}
              options={[
                { value: "off", name: t("set.off") },
                { value: "ask", name: t("set.onRequest") },
                { value: "auto", name: t("set.everyStep") },
              ]}
              onChange={(vision) => set({ vision })}
            />
          </Row>
          <Row title={t("set.follow")} hint={t("set.followHint")}>
            <Toggle label={t("set.follow")} checked={s.followAgent} onChange={(v) => set({ followAgent: v })} />
          </Row>
          {state.deepSupported && (
            <Row title={t("set.autoDeep")} hint={t("set.autoDeepHint")}>
              <Toggle label={t("set.autoDeep")} checked={s.autoDeep} onChange={(v) => set({ autoDeep: v })} />
            </Row>
          )}
          {inFirefox() && <StrictScriptsRow />}
          <Row title={t("set.notify")} hint={t("set.notifyHint")}>
            <Toggle label={t("set.notify")} checked={s.notifications} onChange={(v) => set({ notifications: v })} />
          </Row>
          <Row title={t("set.dialogs")} hint={t("set.dialogsHint")}>
            <select
              value={s.dialogPolicy}
              onChange={(e) => set({ dialogPolicy: e.target.value as S["dialogPolicy"] })}
              aria-label={t("set.dialogs")}
              className="h-7 rounded-[8px] border hairline bg-ink px-2 text-[12px] outline-none"
            >
              <option value="accept">{t("set.accept")}</option>
              <option value="dismiss">{t("set.dismiss")}</option>
              <option value="ask">{t("set.askMe")}</option>
            </select>
          </Row>
        </Card>
      </section>

      <section>
        <SectionTitle title={t("set.tabs")} />
        <Card>
          <Row title={t("set.window")} hint={t("set.windowHint")}>
            <Choice
              label={t("set.window")}
              value={s.agentWindow}
              options={[
                { value: "shared", name: t("set.myWindow") },
                { value: "own", name: t("set.ownWindow") },
              ]}
              onChange={(agentWindow) => set({ agentWindow })}
            />
          </Row>
          <Row title={t("set.groups")} hint={t("set.groupsHint")}>
            <Choice
              label={t("set.groups")}
              value={s.tabGroups}
              options={[
                { value: "off", name: t("set.off") },
                { value: "one", name: t("set.oneGroup") },
                { value: "agent", name: t("set.perAgent") },
              ]}
              onChange={(tabGroups) => set({ tabGroups })}
            />
          </Row>
          <Row title={t("set.idle")} hint={t("set.idleHint")}>
            <Pick
              label={t("set.idle")}
              value={s.tabIdleMin}
              options={[
                { value: 0, name: t("set.never") },
                { value: 10, name: t("set.afterMin", { n: 10 }) },
                { value: 30, name: t("set.afterMin", { n: 30 }) },
                { value: 120, name: t("set.afterHours", { n: 2 }) },
                { value: 480, name: t("set.afterHours", { n: 8 }) },
              ]}
              onChange={(tabIdleMin) => set({ tabIdleMin })}
            />
          </Row>
          <Row title={t("set.limit")} hint={t("set.limitHint")}>
            <Pick
              label={t("set.limit")}
              value={s.tabLimit}
              options={[
                { value: 5, name: "5" },
                { value: 10, name: "10" },
                { value: 20, name: "20" },
                { value: 50, name: "50" },
                { value: 0, name: t("set.noLimit") },
              ]}
              onChange={(tabLimit) => set({ tabLimit })}
            />
          </Row>
          <Row title={t("set.claimTabs")} hint={t(`set.claimTabs.${s.claimTabs}`)}>
            <AccessChoice label={t("set.claimTabs")} value={s.claimTabs} onChange={(claimTabs) => set({ claimTabs })} />
          </Row>
          <Row title={t("set.closeMyTabs")} hint={t(`set.closeMyTabs.${s.closeMyTabs}`)}>
            <AccessChoice label={t("set.closeMyTabs")} value={s.closeMyTabs} onChange={(closeMyTabs) => set({ closeMyTabs })} />
          </Row>
        </Card>
      </section>

      <section>
        <SectionTitle title={t("set.files")} />
        <Card>
          <Row title={t("set.downloads")} hint={t(`set.downloads.${s.downloads}`)}>
            <AccessChoice label={t("set.downloads")} value={s.downloads} onChange={(downloads) => set({ downloads })} />
          </Row>
          <FolderRow folder={s.downloadFolder} />
          <Row title={t("set.uploads")} hint={t(`set.uploads.${s.uploads}`)}>
            <AccessChoice label={t("set.uploads")} value={s.uploads} onChange={(uploads) => set({ uploads })} />
          </Row>
        </Card>
      </section>

      <section>
        <SectionTitle title={t("set.safety")} />
        <Card>
          <Row title={t("set.guard")} hint={t(`set.guard.${s.guard}`)}>
            <Choice
              label={t("set.guard")}
              value={s.guard}
              options={[
                { value: "off", name: t("set.off") },
                { value: "on", name: t("set.on") },
                { value: "strict", name: t("set.strictGuard") },
              ]}
              onChange={(guard) => set({ guard })}
            />
          </Row>
          {s.guard !== "off" && <ReviewerRows s={s} set={set} />}
          <Row title={t("set.risky")} hint={t("set.riskyHint")}>
            <Toggle label={t("set.risky")} checked={s.confirmRisky} onChange={(v) => set({ confirmRisky: v })} />
          </Row>
          <Row title={t("set.sensitive")} hint={t("set.sensitiveHint")}>
            <Toggle label={t("set.sensitive")} checked={s.guardSensitive} onChange={(v) => set({ guardSensitive: v })} />
          </Row>
          <div className={cx("py-2", !s.guardSensitive && "opacity-50")}>
            <SiteList label={t("set.addSite")} sites={s.sensitiveSites} onChange={(sensitiveSites) => set({ sensitiveSites })} />
          </div>
          <Row title={t("set.readOnly")} hint={t("set.readOnlyHint")}>
            <div className="basis-full">
              <SiteList label={t("set.addReadOnly")} sites={s.readOnlySites} onChange={(readOnlySites) => set({ readOnlySites })} />
            </div>
          </Row>
        </Card>
      </section>

      <section>
        <SectionTitle
          title={t("set.memory")}
          right={
            sites.length > 0 && (
              <Button size="sm" tone="subtle" onClick={() => void forgetSite()}>
                <Trash2 className="size-3.5" /> {t("set.forgetAll")}
              </Button>
            )
          }
        />
        <Card>
          <Row title={t("set.remember")} hint={t("set.rememberHint")}>
            <Toggle label={t("set.memory")} checked={s.memory} onChange={(v) => set({ memory: v })} />
          </Row>
          {sites.map((m) => (
            <Row
              key={m.site}
              title={hostOf(m.site)}
              hint={`${t("set.siteCounts", { p: m.pages, s: m.steps })}${m.notes ? ` · ${t("set.noteCount", { n: m.notes })}` : ""}`}
            >
              <IconButton label={t("set.forget", { x: hostOf(m.site) })} className="size-7" onClick={() => void forgetSite(m.site)}>
                <Trash2 className="size-3.5" />
              </IconButton>
            </Row>
          ))}
        </Card>
      </section>

      <SecretsSection site={hostOf(state.tabs.find((t) => t.active && t.granted)?.url ?? "")} />

      <section>
        <SectionTitle title={t("set.grants")} />
        <Card>
          {state.grants.length || state.hourGrants.length ? (
            [...state.hourGrants, ...state.grants.map((origin) => ({ origin, until: 0 }))].map(({ origin: g, until }) => (
              <Row
                key={`${g} ${until}`}
                title={g}
                hint={
                  until
                    ? t("set.grantUntil", { t: new Date(until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) })
                    : undefined
                }
              >
                <IconButton
                  label={t("set.revoke", { x: g })}
                  className="size-7"
                  onClick={() => void req({ cmd: "revokeGrant", origin: g })}
                >
                  <Trash2 className="size-3.5" />
                </IconButton>
              </Row>
            ))
          ) : (
            <p className="py-3 text-[12px] text-muted">{t("set.noGrants")}</p>
          )}
        </Card>
      </section>

      {state.deepSupported && (
        <section>
          <SectionTitle title={t("set.deepSites")} />
          <Card>
            {state.settings.deepSites.length ? (
              state.settings.deepSites.map((o) => (
                <Row key={o} title={o}>
                  <IconButton
                    label={t("set.deepAgain", { x: o })}
                    className="size-7"
                    onClick={() => void setSettings({ deepSites: state.settings.deepSites.filter((x) => x !== o) })}
                  >
                    <Trash2 className="size-3.5" />
                  </IconButton>
                </Row>
              ))
            ) : (
              <p className="py-3 text-[12px] text-muted">{t("set.noDeepSites")}</p>
            )}
          </Card>
        </section>
      )}

      <section>
        <SectionTitle title={t("set.appearance")} />
        <Card>
          <Row title={t("set.theme")}>
            <div className="flex rounded-lg border hairline bg-ink p-0.5">
              {(["dark", "light", "system"] as Theme[]).map((theme) => (
                <button
                  key={theme}
                  type="button"
                  onClick={() => set({ theme })}
                  className={cx(
                    "h-6 rounded-md px-2 text-[11.5px] font-semibold transition-colors",
                    s.theme === theme ? "bg-[var(--press)] text-fg" : "text-muted hover:text-fg",
                  )}
                  aria-pressed={s.theme === theme}
                >
                  {t(`set.theme.${theme}`)}
                </button>
              ))}
            </div>
          </Row>
          <LanguageRow />
        </Card>
      </section>

      <section>
        <SectionTitle title={t("set.data")} />
        <Card>
          <Row title={t("set.log")} hint={t("set.logHint", { n: activityCount })}>
            <div className="flex gap-1">
              <Button size="sm" onClick={() => void exportActivity("json")}>
                <Download className="size-3.5" /> JSON
              </Button>
              <Button size="sm" onClick={() => void exportActivity("md")}>
                <Download className="size-3.5" /> MD
              </Button>
              <IconButton label={t("set.clearLog")} className="size-7" onClick={() => void req({ cmd: "clearActivity" })}>
                <Trash2 className="size-3.5" />
              </IconButton>
            </div>
          </Row>
        </Card>
      </section>

      <section>
        <SectionTitle title={t("set.about")} />
        <Card>
          <Row title={`Helm ${state.version}`} hint={t("set.extension", { id: extensionId() })}>
            <span className="inline-flex items-center gap-1 text-[11.5px] text-ok">
              <Check className="size-3.5" /> {t("footer.local")}
            </span>
          </Row>
          <UpdateRow />
          <p className="py-2 text-[11.5px] leading-relaxed text-muted">{t("set.aboutBody")}</p>
        </Card>
      </section>
    </div>
  );
}

/** Host patterns as chips, with a field to add one. */
function SiteList({ label, sites, onChange }: { label: string; sites: string[]; onChange: (sites: string[]) => void }) {
  const [text, setText] = useState("");
  return (
    <>
      <div className="flex flex-wrap gap-1">
        {sites.map((p) => (
          <span key={p} className="inline-flex items-center gap-1 rounded-md border hairline bg-ink px-1.5 py-0.5 font-mono text-[11px]">
            <span dir="ltr">{p}</span>
            <button
              type="button"
              aria-label={t("set.remove", { x: p })}
              className="text-faint hover:text-bad"
              onClick={() => onChange(sites.filter((x) => x !== p))}
            >
              <X className="size-3" />
            </button>
          </span>
        ))}
      </div>
      <form
        className={cx("flex gap-1.5", sites.length > 0 && "mt-2")}
        onSubmit={(e) => {
          e.preventDefault();
          const v = sitePattern(text);
          if (v && !sites.includes(v)) onChange([...sites, v]);
          setText("");
        }}
      >
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={t("set.sitePattern")}
          aria-label={label}
          className="h-7 min-w-0 flex-1 rounded-[8px] border hairline bg-ink px-2 text-[12px] outline-none placeholder:text-faint focus:border-cyan/50"
        />
        <Button size="sm" type="submit">
          {t("set.add")}
        </Button>
      </form>
    </>
  );
}

/** People paste addresses: https://mail.example.com/inbox means mail.example.com. */
function sitePattern(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, "")
    .replace(/[/?#:].*$/, "");
}

/** Firefox grants this only from a click in Helm's own page, so it is a permission here and not a Helm setting. */
function StrictScriptsRow() {
  const [on, setOn] = useState(false);
  const wanted = { permissions: ["userScripts"] } as unknown as chrome.permissions.Permissions;
  useEffect(() => void chrome.permissions.contains({ permissions: ["userScripts"] } as never).then(setOn, () => {}), []);
  const change = (v: boolean) =>
    void (v ? chrome.permissions.request(wanted).then(setOn) : chrome.permissions.remove(wanted).then((gone) => setOn(!gone))).catch(
      () => {},
    );
  return (
    <Row title={t("set.strict")} hint={t("set.strictHint")}>
      <Toggle label={t("set.strict")} checked={on} onChange={change} />
    </Row>
  );
}

/** The id in this extension's own address: the pinned id in Chromium, this install's UUID in Firefox (what HELM_EXTENSION_ID takes). */
function extensionId(): string {
  try {
    return new URL(chrome.runtime.getURL("")).host;
  } catch {
    return chrome.runtime.id;
  }
}

function AccessChoice({ label, value, onChange }: { label: string; value: Access; onChange: (v: Access) => void }) {
  return (
    <Choice
      label={label}
      value={value}
      options={[
        { value: "ask", name: t("set.ask") },
        { value: "allow", name: t("set.allow") },
        { value: "never", name: t("set.never") },
      ]}
      onChange={onChange}
    />
  );
}

/** Where the agent's files go, inside the browser's own download folder. */
function FolderRow({ folder }: { folder: string }) {
  const [v, setV] = useState(folder);
  const [error, setError] = useState("");
  useEffect(() => setV(folder), [folder]);
  const save = () => {
    if (v.trim() === folder) return;
    req({ cmd: "settings", patch: { downloadFolder: v } }).then(
      () => setError(""),
      (e: Error) => setError(e.message),
    );
  };
  const hint = inFirefox() ? t("set.folderHintFx") : t("set.folderHint");
  return (
    <Row title={t("set.folder")} hint={error || hint}>
      <input
        value={v}
        spellCheck={false}
        placeholder={t("set.downloads")}
        aria-label={t("set.folder")}
        aria-invalid={Boolean(error)}
        onChange={(e) => setV(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => e.key === "Enter" && save()}
        className={cx(
          "h-7 w-[120px] rounded-[8px] border bg-ink px-2 text-[12px] outline-none placeholder:text-faint focus:border-cyan/50",
          error ? "border-bad" : "hairline",
        )}
      />
    </Row>
  );
}

/** A setting with more values than fit side by side. */
function Pick({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: number;
  options: { value: number; name: string }[];
  onChange: (v: number) => void;
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      aria-label={label}
      className="h-7 shrink-0 rounded-[8px] border hairline bg-ink px-2 text-[12px] outline-none"
    >
      {(options.some((o) => o.value === value) ? options : [...options, { value, name: String(value) }]).map((o) => (
        <option key={o.value} value={o.value}>
          {o.name}
        </option>
      ))}
    </select>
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
      text: r.ok ? t("set.testOk", { ms: "ms" in r ? (r.ms ?? "?") : "?" }) : (r.error ?? t("set.testNone")),
    });
  };
  return (
    <div className="space-y-1.5 py-2">
      <div className="text-[12.5px] font-medium">{t("set.reviewer")}</div>
      <div className="text-[11.5px] leading-snug text-muted">{t("set.reviewerHint")}</div>
      <input
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        onBlur={save}
        placeholder="http://127.0.0.1:11434/v1"
        aria-label={t("set.reviewerUrl")}
        className={cx(field, "w-full font-mono")}
      />
      <div className="flex gap-1.5">
        <input
          value={model}
          onChange={(e) => setModel(e.target.value)}
          onBlur={save}
          placeholder="llama-guard3:1b"
          aria-label={t("set.reviewerModel")}
          className={cx(field, "font-mono")}
        />
        <input
          value={key}
          type="password"
          autoComplete="off"
          onChange={(e) => setKey(e.target.value)}
          onBlur={save}
          placeholder={s.reviewerKey ? t("set.keySaved") : t("set.keyIfNeeded")}
          aria-label={t("set.reviewerKey")}
          className={field}
        />
      </div>
      <div className="flex items-center gap-2">
        <Button size="sm" tone="subtle" disabled={test.busy || !url.trim() || !model.trim()} onClick={() => void run()}>
          {test.busy ? t("set.testing") : t("set.test")}
        </Button>
        {s.reviewerKey && (
          <Button size="sm" tone="subtle" onClick={() => set({ reviewerKey: "" })}>
            {t("chat.forget")}
          </Button>
        )}
        {test.text && <span className={cx("min-w-0 truncate text-[11.5px]", test.ok ? "text-ok" : "text-bad")}>{test.text}</span>}
      </div>
    </div>
  );
}

/** Newer versions of Helm: look now, or let Helm look by itself, and install in one click. */
function UpdateRow() {
  const how = useStore((s) => s.state?.settings.updates ?? "off");
  const up = useStore((s) => s.state?.update);
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const check = async () => {
    setBusy(true);
    setFailed("");
    setInfo(await req({ cmd: "updateCheck" }).catch((e: Error) => ({ current: "", newer: false, error: e.message })));
    setBusy(false);
  };
  const latest = up?.latest ?? (info?.newer ? info.latest : undefined);
  const hint =
    failed ||
    (up?.installing
      ? t("update.installing")
      : up?.ready
        ? t("update.ready")
        : latest
          ? [t("update.new", { v: latest }), up?.note].filter(Boolean).join(" ")
          : info?.error || (info ? t("update.newest") : t("update.checkHint")));
  return (
    <>
      <Row title={t("update.title")} hint={hint}>
        <div className="flex shrink-0 gap-1.5">
          {up?.ready ? (
            <Button size="sm" onClick={() => void req({ cmd: "reloadExtension" })}>
              {t("update.install")}
            </Button>
          ) : (
            latest && (
              <Button
                size="sm"
                disabled={up?.installing}
                onClick={() => {
                  setFailed("");
                  void req({ cmd: "updateInstall" }).catch((e: Error) => setFailed(e.message));
                }}
              >
                {t("update.install")}
              </Button>
            )
          )}
          <Button size="sm" tone="subtle" disabled={busy || up?.installing} onClick={() => void check()}>
            {t(busy ? "update.checking" : "update.check")}
          </Button>
        </div>
      </Row>
      <Row title={t("update.auto")} hint={t(how === "off" ? "update.offHint" : how === "notify" ? "update.notifyHint" : "update.autoHint")}>
        <select
          aria-label={t("update.auto")}
          value={how}
          onChange={(e) => void setSettings({ updates: e.target.value as S["updates"] })}
          className="h-7 max-w-[45%] shrink-0 truncate rounded-lg border hairline bg-ink px-2 text-[12px] outline-none focus:border-[var(--accent)]"
        >
          <option value="off">{t("update.off")}</option>
          <option value="notify">{t("update.notify")}</option>
          <option value="auto">{t("update.autoInstall")}</option>
        </select>
      </Row>
    </>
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
        title={t("set.secrets")}
        right={
          !open && (
            <Button size="sm" tone="subtle" onClick={start}>
              <Plus className="size-3.5" /> {t("set.add")}
            </Button>
          )
        }
      />
      <Card>
        {!list.length && !open && <p className="py-3 text-[12px] leading-snug text-muted">{t("set.secretsBody")}</p>}
        {list.map((x) => (
          <Row key={x.name} title={x.name} hint={`${x.note ? `${x.note} · ` : ""}${x.sites.join(", ")}`}>
            <KeyRound className="size-3.5 shrink-0 text-faint" />
            <IconButton
              label={t("set.delete", { x: x.name })}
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
              aria-label={t("set.secretName")}
              placeholder={t("set.secretNameEx")}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <input
              className={field}
              aria-label={t("set.secretValue")}
              type="password"
              autoComplete="off"
              placeholder={t("set.secretValueEx")}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
            <input
              className={field}
              aria-label={t("set.secretSites")}
              placeholder={t("set.secretSitesEx")}
              value={sites}
              onChange={(e) => setSites(e.target.value)}
            />
            <input
              className={field}
              aria-label={t("set.secretNote")}
              placeholder={t("set.secretNoteEx")}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            {error && <p className="text-[11.5px] text-bad">{error}</p>}
            <div className="flex justify-end gap-1.5">
              <Button size="sm" tone="subtle" type="button" onClick={() => setOpen(false)}>
                {t("chat.cancel")}
              </Button>
              <Button size="sm" type="submit">
                {t("chat.save")}
              </Button>
            </div>
          </form>
        )}
      </Card>
    </section>
  );
}
