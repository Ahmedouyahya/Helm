# Helm - Master Build Prompt

Copy everything below into a fresh coding-agent session. It is self-contained.

---

You are a senior product engineer and browser-automation specialist. Build **Helm**: a production-grade Chromium (Manifest V3) extension plus a local Node bridge/MCP server that lets an OpenCode agent fully drive the user's real browser - with a control room UI that is dramatically faster and more pleasant than Claude in Chrome.

Work in an empty repository (it starts with only `docs/`). Environment: Linux, Node 22, npm 10, a Chromium browser (Brave or Chrome), OpenCode V2 with config at `~/.config/opencode/opencode.jsonc`. No cloud services, no API keys, no telemetry. Everything runs on localhost.

## Mission

OpenCode is the brain. Helm is the hands and the cockpit. The user should be able to say "fill this form", "compare these products", "book a table", "download this report", or "solve this web challenge" and watch the agent do it in their logged-in browser - fast, visibly, and interruptibly. The agent must be able to do *anything a human can do in a browser*, with a raw CDP escape hatch for the long tail.

## Non-negotiables

1. **Agent-first, not chat-first.** No built-in LLM, no API keys. OpenCode drives through MCP. A chat box is out of scope.
2. **Zero approval fatigue.** Tabs the agent opens are auto-granted and fully autonomous. Existing tabs need exactly one click ("Allow once" / "Always this site" / "Deny"), from the panel *or* the on-page overlay.
3. **Always visible, always stoppable.** Every action appears in a live activity feed. A persistent Stop is in the panel header and the page pill. Pause blocks tool execution inside the extension, independent of the bridge.
4. **Fast.** DOM-first actions, compact snapshots, automatic post-action snapshots, parallel tabs with per-tab queues. No screenshots per step. Local round trip ≤ 150 ms excluding page idle.
5. **Local only.** WS on 127.0.0.1, Origin pinned to the extension ID, no remote code, no analytics.
6. **Premium UX.** It must look and feel like a precision instrument, not an admin dashboard. Dark-first, bundled Inter, mint→cyan signature accent, 150–200 ms motion, no layout shift, AA contrast, keyboard accessible, reduced-motion aware.

## Architecture

```
OpenCode ⇄ MCP/stdio ⇄ helm-bridge (127.0.0.1:8777) ⇄ WebSocket ⇄ extension SW ⇄ tabs/content/overlay
                                                                        ⇅ port messages
                                                                    side panel (React)
```

- **`packages/shared`** - protocol frames, zod tool schemas, snapshot types, error codes.
- **`packages/bridge`** - Node daemon: MCP stdio server, WebSocket server, Origin validation, routing, timeouts, `--print-config`. Logs to stderr only.
- **`packages/extension`** - MV3: service worker (WS client with backoff, tool executor, tab ownership, serialized per-tab queues, activity buffer), content script (snapshot/refs/actions/idle waiter/overlay in shadow DOM), side panel (React control room), deep mode via `chrome.debugger`.
- **`scripts/`** - `setup.mjs` (idempotently patch OpenCode JSONC, preserving comments), `gen-icons.mjs`, `e2e.mjs`.

Protocol frames:

```ts
// ext → bridge
{ type:"hello", protocol:1, extensionId, browser:{name,version} }
{ type:"result", id, ok:true, data } | { type:"result", id, ok:false, error:{code,message,hint?} }
// bridge → ext
{ type:"welcome", protocol:1, serverVersion }
{ type:"call", id, tool, args, timeoutMs }
{ type:"ping" }
```

One active extension; new connection replaces stale. Default timeout 30 s; 120 s for claims and network dumps. Unknown/disconnected/paused/ungranted calls fail fast with actionable hints. Tool names are `browser_*` under MCP server `helm`. Tool results are compact human-readable text, never raw JSON dumps; screenshots are MCP image content.

## Feature requirements

### Tier 1 - Core (must ship first)

**Tabs and windows:** `browser_tabs` (id/title/url/active/owned/granted/deep), `browser_tab_open` (joins a "Helm" tab group, auto-granted), `browser_tab_claim` (blocks up to 120 s for Allow/Deny), `browser_tab_focus`, `browser_tab_close`, `browser_window_open`, `browser_window_list`, `browser_tab_move`, `browser_tab_group`, recently-closed restore.

**Navigation:** `browser_navigate`, `browser_history` (back/forward/reload), wait for load via `webNavigation`/`tabs.onUpdated`, re-inject content script after navigation, handle content-script death mid-action by waiting and returning a fresh snapshot.

**Page intelligence:** `browser_snapshot` in `interactive` and `full` modes; `browser_read` (prefer `<main>`, normalized text, 20k cap); `browser_inspect` for one element (attributes, computed styles, box model); `browser_find` by text; `browser_extract` for tables→JSON, links, forms, and page→Markdown.

Refs are `e1…eN`, stored as `data-helm-ref`, reused across snapshots until navigation, assigned to interactive candidates (`a[href]`, buttons, inputs, selects, textareas, roles, contenteditable, tabindex, onclick), skipping hidden/aria-hidden. Accessible name approximated from aria/label/placeholder/alt/title/text, 80-char cap. Password values render `***`. Cap 400 elements with a truncation note. Snapshot header includes URL, title, viewport, scroll, tab list. This format is the contract with the agent.

**Interaction:** `browser_click` (ref, modifiers, right/double), `browser_type` (native setter + input/change, optional clear/submit, contenteditable fallback), `browser_press` (key chords), `browser_scroll` (page/container, top/bottom/amount), `browser_hover`, `browser_select`, `browser_focus`, `browser_drag` (ref→ref or coordinates), `browser_clipboard` (read/write with permission), `browser_upload`, `browser_download` (list/wait/save). Every action auto-waits for 300 ms DOM quiet or navigation (3 s cap) and returns a compact fresh snapshot by default (`snapshot:false` to disable). Missing refs return `ELEMENT_NOT_FOUND` with a re-snapshot hint and a self-heal retry by accessible name/selector.

**Screenshots and PDF:** viewport screenshot via `captureVisibleTab`; full-page, element, clipped, and **annotated screenshot** (ref badges drawn over interactive elements) via CDP; `browser_pdf` export; screenshot gallery in the panel with download/copy.

**JS and DOM:** `browser_eval` in MAIN world (JSON-serializable result), `browser_inject` (script/style), `browser_console` (captured logs/errors).

**Storage:** `browser_cookies` (list/set/remove, domain filter), `browser_storage` (localStorage/sessionStorage get/set/clear), IndexedDB and Cache Storage reads via CDP.

**Deep mode:** per-tab opt-in from the Tabs view with a clear explanation of the debugger infobar and a red badge on the tab chip. Unlocks trusted CDP input (`Input.dispatchMouseEvent`/`dispatchKeyEvent`) for sites that reject synthetic events, full-page/element/annotated screenshots, frame traversal, uploads, and the full CDP surface. Off by default; request the `debugger` permission only when first enabled.

**Safety/session:** ownership model, site grants (persisted, revocable), global pause with storage persistence, per-tab action queues, activity feed (300 ring buffer) with human summaries and durations, tab-closed cleanup, `NOT_CONNECTED`/`NO_TAB`/`NEED_GRANT`/`PAUSED`/`TIMEOUT`/`ELEMENT_NOT_FOUND`/`DEEP_MODE_REQUIRED` errors with hints.

### Tier 2 - Power (must ship)

**Network and console inspector:** `browser_network` start/dump/stop with filters (type, URL pattern, status), headers, timings, sizes, response bodies (cap), and HAR export; live request table in the panel; `browser_intercept` to block/mock/redirect requests; `browser_throttle` (offline, slow 3G, custom latency/throughput); `browser_console` with levels, stack traces, filters, and clear.

**Dialogs and permissions:** auto-handle `alert`/`confirm`/`prompt`/`beforeunload` with per-tab policy (accept/dismiss/ask), surface native permission prompts, `browser_emulate` for device metrics, UA, locale, timezone, color scheme, reduced motion, geolocation, touch, and permissions.

**Workflow tools:** `browser_batch` (ordered steps in one call, stop-on-error), `browser_expect` (assert text/selector/URL/value, for checks and tests), `browser_diff` (structural page diff between snapshots), `browser_checkpoint` (capture/restore URL + cookies + storage for a tab), `browser_wait_for` (text/selector/URL/network idle/function), `browser_frames` (list and target frames), `browser_cdp` raw passthrough (deep mode) - the escape hatch that makes Helm unbounded.

**Session and control:** multi-tab parallel execution, leases so two calls can't fight over one tab, "follow the agent" auto-focus option, takeover/resume (user acts manually, agent resumes with a fresh snapshot), export activity as JSON/Markdown, optional completion/approval notifications.

### Tier 3 - Advanced (ship if stable after Tiers 1–2)

Tab/window drag, pin, mute, duplicate; bookmarks and history search; download shelf; screencast recording of a session; performance trace export; WebAuthn virtual authenticator; service-worker cache inspection; print preview; multi-agent tab labels; scheduled/queued tasks from the panel.

## UX specification

### Panel (the cockpit)

Header: Helm mark, name, connection dot + latency, pause button. Tab chips with favicons, active state, deep badge, close. Current-action hero only while running: summary, URL, elapsed, step count, Stop. Activity feed: icon, human summary ("Clicked 'Checkout'"), tool + duration, expandable details, error cards with copy; newest at bottom, auto-stick unless scrolled up, then a "Jump to latest" pill; max 200 rendered. Grant card (the only blocking prompt): site, Allow once / Always this site / Deny. Inspector drawer with Network, Console, Storage, Screenshots, all filterable. Footer: "Local only · 127.0.0.1:8777 · v0.1.0". Settings: port, overlay toggle, theme (dark/light/system), site grants, deep mode explanation, copy MCP config, reconnect, clear activity, version. Command palette (Ctrl/Cmd+K): stop, resume, new tab, snapshot, copy page as Markdown, toggle overlay, element picker, open inspector. Element picker: click any element on the page, copy its ref/selector/text. Onboarding empty state: animated mark, three steps (run setup, restart OpenCode, ask the agent), live "waiting for bridge" indicator with retry, copyable snippet. First-run tour, dismissible, once.

### On-page overlay (shadow DOM)

Subtle 2 px mint→cyan inset glow while Helm owns the tab. Animated cursor dot that travels to the target, click ripple. Target highlight ring + label chip ("Click · Checkout"). Bottom-left glass pill "OpenCode is driving" with Stop; collapse to a dot after 4 s, expand on each action. Paused: amber "Paused - Resume". Claim request: Allow/Deny card next to the pill. `pointer-events: none` except controls, max z-index, respects reduced motion, disable-able.

### Design system

Ink `#0B0F14`, surfaces `#11161D`, borders `#1E2630`, text `#E6EDF3`, muted `#8B98A5`; mint→cyan gradient accent; green `#34D399`, amber `#FBBF24`, red `#F87171`. Bundled Inter Variable. 12 px radii, soft shadows, 150–200 ms ease-out. No purple-gradient clichés, no oversized hero text, no layout shift. Keyboard focus visible. Tooltips for icon-only controls. Empty states with personality, not lorem ipsum. Microcopy: calm, specific, short.

## Security

Threat model: local processes and the user's agent are trusted; web pages are not. Pin the extension ID with a manifest `key` and reject any other `chrome-extension://` Origin at the bridge. Bind 127.0.0.1 only. Optional `HELM_TOKEN` env for an extra shared secret. No remote code, MV3 default CSP. Redact password field values from snapshots and activity logs. Mark page content as untrusted in tool descriptions. A configurable "confirm risky actions" switch (pay/buy/transfer/delete text matches) is available but off by default. Sensitive-site list (banking, password managers) can require claim even for agent-opened tabs. Document prompt-injection risk honestly in the README; never add silent exfiltration paths.

## Engineering standards

- TypeScript strict everywhere; npm workspaces; no `any` without justification.
- Extension: Vite + React 19 + Tailwind v4 + Motion + zustand + lucide-react; SW and content script bundled via esbuild (ESM SW, IIFE content). Bundle Inter locally.
- Bridge: `ws`, `@modelcontextprotocol/sdk`, `zod`.
- Build outputs: `packages/extension/dist` (load unpacked), `packages/bridge/dist/index.js`.
- Scripts: `build`, `dev`, `typecheck`, `test`, `e2e`, `setup`, `lint`, `clean`; one-command `verify` = typecheck + test + e2e + build.
- Logging: stderr only (MCP owns stdout), levels, no secrets.
- Error taxonomy with stable codes and user-facing hints; never crash the SW; recover from tab close, navigation, bridge restart, SW suspension.
- MV3 lifecycle: 20 s WS ping + `chrome.alarms` backup + exponential backoff reconnect; restore state from `chrome.storage`.
- Performance: snapshot ≤ 30 ms typical, local round trip ≤ 150 ms, panel first paint < 150 ms, 60 fps, activity capped.
- Tests: Vitest + jsdom units (refs, names, waiter, protocol, origin, schemas, errors); bridge routing/timeout/origin tests; E2E Node harness launching Brave with `--load-extension` (headless new first, `xvfb-run` headful fallback) and an MCP stdio client against fixture pages. E2E must cover: open tab, snapshot refs, type+click submit, SPA navigation, screenshot PNG > 1 KB, eval, cookies, shadow DOM, iframe, network mock, storage, checkpoint restore, batch, expect, error paths (missing ref, no tab, paused), claim denial.
- No AI attribution in commits or PRs. Commit at each milestone with a clear message.

## Milestones and gates

- **M0 Skeleton:** workspaces, shared protocol, bridge hello/ping, extension loads in Brave, panel shows connection state, `npm run build` green.
- **M1 Core loop:** tab open/claim, navigate, snapshot, click/type/press/scroll, auto-wait, activity feed. Gate: E2E form task passes.
- **M2 Cockpit:** panel tabs/activity/settings/onboarding, overlay (glow, cursor, highlight, pill, claim card), design polish, keyboard command. Gate: manual + visual check at 320/480 px, dark/light, reduced motion.
- **M3 Deep mode:** CDP attach/detach, trusted input, network/console/storage, screenshots (full/element/annotated), PDF, upload, frames. Gate: E2E network mock + screenshot; debugger cleanup on close.
- **M4 Power:** intercept, throttle, emulate, dialogs, downloads, batch, expect, diff, checkpoint, CDP passthrough, inspector drawer. Gate: E2E additions pass.
- **M5 Ship:** docs (README, tool reference, security, troubleshooting), setup script patches OpenCode config, icons, demo script, performance check, final verify. Gate: fresh-load walkthrough completes a real task end-to-end.

## Definition of done

- `npm run verify` passes (typecheck, unit, E2E, build).
- Extension loads with no manifest warnings; the pinned ID matches the bridge allowlist.
- Panel connects automatically; Stop works within 100 ms; reconnect after bridge restart < 1 s.
- A multi-step form + a SPA route + a screenshot + a network mock all pass E2E.
- README lets a stranger install in under 5 minutes with one config command.
- The UI is genuinely pleasant: no jank, no clipped text, works at 320 px panel width, keyboard navigable.
- No API keys, no external network calls, no telemetry, no silent actions.

## How to work

Make sensible decisions without asking; record deviations in `docs/DECISIONS.md`. Verify every claim with a command. Keep the extension runnable at every milestone. If a feature is unstable, implement the stable subset and mark the rest in `docs/ROADMAP.md`. Use the OpenCode skill to confirm the exact V2 MCP config shape before editing `opencode.jsonc`; back it up and preserve comments. Never break the user's existing config or data. At the end, report: how to load it, what works, test output, known limitations, and exactly what the user should run.
