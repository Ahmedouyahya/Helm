# Helm - Agent Browser Control

**Date:** 2026-12-08
**Status:** Implemented in v0.1 - see `docs/DECISIONS.md` for as-built deviations
**Name:** Helm

## 1. Summary

Helm lets an OpenCode agent drive the user's real browser - tabs, navigation, reading pages, clicking, typing, screenshots, network inspection - with a mission-control side panel and an on-page overlay that make every action visible and interruptible.

One line: **Claude in Chrome's capability, without the approval fatigue, with the agent you already run.**

## 2. Why

The user wants their OpenCode agent to operate the browser end to end: research, forms, logins already present in the profile, CTF web tasks, repetitive workflows. Existing options are either slow/chat-bound (Claude in Chrome), detached from their agent (Playwright scripts), or lack a usable control surface. Helm is agent-first: OpenCode is the brain, the extension is the hands, and the panel is the cockpit.

## 3. Goals

- OpenCode gets a complete, fast browser toolset through one MCP server, configured once.
- Agent opens its own tab group and works autonomously; user can watch every step live.
- One-click to grant an existing tab; a persistent, always-reachable Stop.
- Page interaction via DOM (fast, banner-free) with optional per-tab CDP "deep mode" for trusted input, network capture, file uploads, full-page screenshots.
- Excellent UX: side panel with live activity cards, target highlights and animated cursor on the page, polished onboarding, no layout jank.
- Local-only, no API keys, no telemetry.

## 4. Non-goals (v1)

- Built-in chat / LLM hosting. OpenCode (or any MCP client) is the sole brain.
- Firefox, Safari, mobile.
- Cloud relay, remote control, multi-user sessions.
- Recording/replay, scheduled tasks, workflow builder.
- Full cross-origin iframe interaction via content scripts (CDP deep mode may reach frames later).
- Ad/captcha solving, headless/stealth fingerprint work.

## 5. Anti-goals

- Per-action permission prompts. Approval fatigue is the thing we are beating.
- Sending a screenshot on every step. Screenshots are on demand only.
- Hidden automation. The user must always see which tab is driven and what is happening.
- A heavy web-app feel. The panel is a fast, quiet instrument.

## 6. Constraints

- Chromium MV3 only. Brave 158 is installed (Chromium-based); Chrome/Edge work too.
- Node 22 available. OpenCode V2 config at `~/.config/opencode/opencode.jsonc`.
- Extension is loaded unpacked (personal use), so a pinned manifest `key` is acceptable and gives a stable extension ID.
- Local bridge must be launchable by OpenCode as an MCP stdio server; logs must go to stderr only.
- Side panel opens only from a user gesture (action click or keyboard command).
- MV3 service workers are ephemeral: WebSocket reconnect + 20 s keepalive pings are required.

## 7. Approaches considered

**A. Local bridge + MCP (chosen).** OpenCode launches `helm-bridge` as a local MCP server. The bridge hosts a WebSocket server on `127.0.0.1`; the extension's service worker connects out. Chosen because it is agent-agnostic, needs no API keys, supports autonomous loops, and keeps all browser state on-device.

**B. Native messaging host.** No port and Chrome can auto-launch the host, but each browser profile needs a manifest file, messages cap at 1 MB (hurts screenshots), and updates are brittle. Rejected for v1.

**C. CDP-only, no extension.** Fast to build but no persistent UI, no per-tab control, and it does not live in the user's actual browsing session. Rejected.

**Control layer:** DOM-first synthetic interaction with optional per-tab CDP deep mode. CDP-first was rejected as the default because of the debugger infobar, attach fragility, and the fact that 95% of actions work fine through the DOM.

## 8. Architecture

```
┌──────────────┐   MCP / stdio    ┌─────────────┐   WebSocket    ┌──────────────────┐
│   OpenCode   │ ◄──────────────► │ helm-bridge │ ◄────────────► │ Extension SW     │
│  (the brain) │                  │ 127.0.0.1   │   JSON frames  │ (the hands)      │
└──────────────┘                  └─────────────┘                └────────┬─────────┘
                                                                          │ chrome.*
                                                                 ┌────────▼─────────┐
                                                                 │ Tabs + content   │
                                                                 │ scripts + overlay│
                                                                 └──────────────────┘
                                                                          ▲
                                                              port msgs   │
                                                                 ┌────────┴─────────┐
                                                                 │ Side panel (React)│
                                                                 └──────────────────┘
```

### Components

1. **`packages/bridge`** - Node daemon.
   - MCP stdio server exposing browser tools to OpenCode.
   - WebSocket server on `127.0.0.1:8777` (env `HELM_PORT`).
   - Validates the WS `Origin` header against the pinned extension ID.
   - Routes tool calls to the extension, enforces timeouts, returns MCP text/image content.
   - Stateless beyond routing; all browser state lives in the extension.
   - `--print-config` prints the OpenCode config snippet for onboarding.

2. **`packages/extension`** - MV3 extension.
   - **Service worker (SW):** WS client with exponential backoff; tool executor; tab ownership; per-tab serialized action queues; activity buffer (last 300); panel state broadcast.
   - **Content script:** snapshot builder with stable refs, action executor, idle waiter, overlay UI in shadow DOM.
   - **Side panel:** React control room (Activity, Tabs, Settings, onboarding).
   - **Popup:** none; clicking the toolbar icon opens the side panel.
   - **Deep mode:** SW uses `chrome.debugger` per granted tab for trusted input, network capture, uploads, full-page screenshot.

3. **`packages/shared`** - protocol frames, tool schemas (zod), snapshot types, error codes.

4. **`scripts/`** - `setup.mjs` (idempotently add Helm to OpenCode config), `gen-icons.mjs`, `e2e.mjs`.

## 9. Wire protocol

All frames JSON, over one WebSocket.

```ts
// extension → bridge
{ type: "hello", protocol: 1, extensionId, browser: { name, version } }
{ type: "result", id: string, ok: true, data: ToolResult }
{ type: "result", id: string, ok: false, error: { code, message, hint? } }

// bridge → extension
{ type: "welcome", protocol: 1, serverVersion: string }
{ type: "call", id: string, tool: string, args: unknown, timeoutMs: number }
{ type: "ping" }        // every 20 s
```

- Only one extension connection is active; a new connection replaces the old.
- Bridge rejects any Origin that is not `chrome-extension://<pinned-id>`.
- If no extension is connected, tool calls fail immediately with `NOT_CONNECTED` and an actionable message.
- Timeouts: 30 s default; 120 s for `browser_tab_claim` and network dumps.
- Actions on the same tab are serialized by a promise chain; different tabs run concurrently.

## 10. Tool surface (MCP)

Server name `helm`; tool names are prefixed `browser_` to avoid collisions.

| Tool | Args | Returns |
|---|---|---|
| `browser_tabs` | - | tabs with id, title, url, active, owned, granted, deep |
| `browser_tab_open` | `url?`, `active?=true` | tabId + snapshot; tab joins Helm group, auto-granted |
| `browser_tab_claim` | `tabId` | waits for user Allow/Deny (120 s); optional "always this site" |
| `browser_tab_focus` | `tabId` | activated |
| `browser_tab_close` | `tabId` | closed |
| `browser_navigate` | `url`, `tabId?` | waits for load + snapshot |
| `browser_snapshot` | `tabId?`, `mode?: "interactive"\|"full"` | ref tree (see §11) |
| `browser_read` | `tabId?`, `ref?` | normalized visible text / element text, capped |
| `browser_click` | `ref`, `tabId?`, `snapshot?=true` | summary + post-action snapshot |
| `browser_type` | `ref`, `text`, `clear?=true`, `submit?=false` | summary + snapshot |
| `browser_press` | `key`, `tabId?` | summary + snapshot |
| `browser_scroll` | `direction`, `amount?`, `tabId?` | summary + snapshot |
| `browser_hover` | `ref`, `tabId?` | summary |
| `browser_select` | `ref`, `values[]`, `tabId?` | summary + snapshot |
| `browser_wait_for` | `text?`, `selector?`, `url?`, `timeout?` | matched + snapshot |
| `browser_screenshot` | `tabId?`, `fullPage?` (deep) | MCP image content (PNG) |
| `browser_eval` | `code`, `tabId?` | JSON-serializable result |
| `browser_history` | `action: back\|forward\|reload`, `tabId?` | snapshot |
| `browser_cookies` | `action: list\|set\|remove`, `url?`, `cookie?` | cookies list / confirmation |
| `browser_network` | `action: start\|dump\|stop`, `tabId?`, `includeBodies?` | request log (deep mode) |
| `browser_upload` | `ref`, `files[]` (absolute paths) | confirmation (deep mode) |

Notes:

- Tools that act without `tabId` target the most recently used Helm-owned tab; with none, they return `NO_TAB` and the hint to open or claim one.
- Content-script actions auto-wait for navigation or DOM quiet (300 ms, max 3 s) and include a compact snapshot by default. This is the main latency win: one reference-to-action round trip instead of snapshot → act → snapshot.
- `browser_navigate` waits for `webNavigation.onComplete` or 15 s, then injects the content script if needed.
- MCP result text is compact and human-readable, never raw JSON dumps. Errors use `ERROR [CODE]: message` + `Hint:`.
- Tool descriptions are written for LLM ergonomics: when to snapshot, how refs work, when to prefer `browser_read`, when deep mode is required.

## 11. Page model and snapshot format

Refs are `e1…eN`, stored as `data-helm-ref` attributes, reused across snapshots until navigation. The content script assigns them in DOM order to interactive candidates:

`a[href]`, `button`, `input`, `select`, `textarea`, `summary`, `[role=button|link|checkbox|radio|tab|menuitem|switch|combobox|textbox]`, `[contenteditable=true]`, `[onclick]`, `[tabindex]`.

Hidden/`aria-hidden` elements are skipped. Disabled state is shown. Accessible name is approximated (aria-label, labelledby, label, placeholder, alt, title, inner text), trimmed to 80 chars. Password values render as `***`. Element cap is 400 with a truncation note.

Example:

```
URL: https://shop.example.com/cart
Title: Your cart
Viewport: 1280×800 · scroll 0/2400
Tabs: [42] Your cart (active) · [43] Checkout

[e1] link "Shop" href=/shop
[e2] heading "Your cart"
[e3] textbox "Email" value="d@example.com" placeholder="you@example.com"
[e4] button "Add promo code"
[e5] button "Checkout" disabled
[e6] link "Remove item" href=/cart/remove/1
```

`mode:"full"` adds headings, landmarks, and short text blocks; `browser_read` returns normalized `innerText` (prefers `<main>`, caps at 20k chars) for research-style reading.

## 12. Action semantics

- **Click:** locate ref → scroll into view → overlay highlight → dispatch pointerdown/mousedown/pointerup/mouseup → `element.click()` once. This triggers React/Vue listeners and default actions without double-firing.
- **Type:** focus → set value via the native prototype setter → dispatch `input` and `change` → optional submit (requestSubmit or Enter). Contenteditable uses `execCommand("insertText")` with a textContent fallback.
- **Idle wait:** after an action, resolve on 300 ms of mutation quiet and readyState complete, max 3 s.
- **Navigation loss:** if the content-script port closes mid-action, SW waits for the tab to load, re-injects if necessary, and returns a fresh snapshot instead of an error.
- **Deep mode input:** uses CDP `Input.dispatchMouseEvent` / `Input.dispatchKeyEvent` (trusted events) for sites that reject synthetic input.
- **Screenshot:** visible viewport via `captureVisibleTab`. Full page via CDP `Page.captureScreenshot` with `captureBeyondViewport` only in deep mode.

## 13. Permissions, autonomy, and safety

- **Ownership:** tabs opened by Helm join a Chrome tab group named "Helm" and are auto-granted. All actions on them are autonomous - no prompts.
- **Existing tabs:** require `browser_tab_claim`. The request appears as one card in the panel *and* as an Allow/Deny chip in the on-page overlay. Options: Allow once / Always for this site / Deny. A claim blocks the tool call up to 120 s; denied or timed out returns `NEED_GRANT`.
- **Stop:** a persistent pause control in the panel header and in the overlay pill. Paused calls fail fast with `PAUSED`; state survives SW restarts via storage. Resume is one click.
- **Deep mode:** per-tab opt-in in the Tabs view, with a clear explanation of the debugger infobar. Enables network log/bodies, file upload, full-page screenshots, trusted input, and shows a red badge on the tab chip.
- **Site grants** are stored per origin and revocable in Settings.
- **Eval/cookies** are always available (same powers as the agent's terminal) but surfaced in the activity feed.
- **Prompt-injection reality:** a page can try to steer the agent. Helm does not hide this; deep/destructive actions are visibly marked, and the README documents the risk. No exfiltration tooling is added beyond what a browser can already do.
- **Local-only:** WS binds `127.0.0.1`, validates Origin, no external requests, no telemetry, no remote code.

## 14. UX

### Design language

Dark-first "instrument panel": ink `#0B0F14`, surfaces `#11161D`, borders `#1E2630`, text `#E6EDF3`, muted `#8B98A5`, mint→cyan signature gradient for agent activity, green `#34D399` connected, amber `#FBBF24` waiting, red `#F87171` stopped/error. Bundled Inter variable font. 12 px radii, 150–200 ms ease-out motion, no layout shift. Light theme + system theme supported. AA contrast, visible focus rings, `prefers-reduced-motion` honored.

### Side panel

```
┌────────────────────────────────────┐
│ ◈ Helm                 ● Live  ⏸  │  44px header
│ OpenCode · Brave                   │
├────────────────────────────────────┤
│ [● Example ▪] [● Cart ▪]      [+]  │  tab chips (favicons)
├────────────────────────────────────┤
│ ➤ Clicking "Checkout"              │  current action hero
│   shop.example.com/checkout        │
│   0:12 · 7 steps            [Stop] │
├────────────────────────────────────┤
│ ACTIVITY                           │
│ ┌ ➤ Navigated to /cart      120ms┐ │
│ │ ⌖ Clicked "Add to cart"     90ms│ │
│ │ ⌨ Typed "d@example.com"    140ms│ │
│ │ ▣ Snapshot · 34 elements    18ms│ │
│ └────────────────────────────────┘ │
│                                    │
│ ┌ Allow this tab? ────────────────┐ │
│ │ shop.example.com                │ │
│ │ [Allow once] [Always] [Deny]    │ │
│ └─────────────────────────────────┘ │
├────────────────────────────────────┤
│ Activity · Tabs · Settings         │
│ Local only · 127.0.0.1:8777 · v0.1 │
└────────────────────────────────────┘
```

- **Activity cards:** icon, human summary, tool + duration, expandable raw details, error states with copy. Newest at bottom, auto-stick unless the user scrolls up; then a "Jump to latest" pill.
- **Current action hero** only while a call is running; timer and step count.
- **Tab chips:** favicon, title, active indicator, red deep-mode badge, close on hover. Clicking focuses the tab.
- **Grant card** is the only blocking prompt, and it is one click.
- **Empty/onboarding state:** animated Helm mark, three steps (add config, restart OpenCode, ask the agent), live "waiting for bridge on 127.0.0.1:8777" indicator with retry, and a copyable snippet.
- **Settings:** port, overlay on/off, theme, site grants (revoke), deep-mode explanation, copy MCP config, reconnect, version. Activity clear.
- **Footer:** local-only status + effective port + version.

### On-page overlay (shadow DOM, pointer-events: none except controls)

```
│ ┌ 2px mint→cyan inset glow while Helm owns the tab ─────────────┐
│                                                                │
│              ╭─────────────────╮                               │
│              │ Click · Checkout │   label chip                  │
│              ╰─────────────────╯                               │
│                     ●  ← animated cursor + click ripple         │
│                                                                │
│  ┌────────────────────────────────┐                            │
│  │ ◈ OpenCode is driving  [Stop]  │   bottom-left glass pill   │
│  └────────────────────────────────┘                            │
└────────────────────────────────────────────────────────────────┘
```

- Mounted lazily on first ownership message; idle pill fades to a compact dot after 4 s and re-expands on each action.
- Paused state: amber pill "Paused - Resume".
- Claim request: Allow/Deny card next to the pill.
- Respects reduced motion; can be disabled in Settings.

### Onboarding flow

1. Load unpacked extension (we build it; instruction with the exact path).
2. Run `npm run setup` once - idempotently adds Helm to OpenCode's MCP config, printing the diff. (We will run it and report; the panel also shows the snippet.)
3. Restart OpenCode; the extension auto-connects.
4. Ask OpenCode: "Open example.com with Helm and tell me what's there."
5. First task shows a 3-panel tooltip tour (activity, tabs, stop). Dismissible, shown once.

## 15. Security model

- **Trust boundary:** local processes and the user's own agent are trusted; web pages are not.
- **WS origin pinning:** manifest `key` fixes the extension ID; bridge only accepts that `chrome-extension://` origin. Websites cannot open the socket from a page context.
- **No remote code:** all code ships in the extension; Content Security Policy stays MV3 default.
- **Least privilege:** optional `debugger` permission requested only when deep mode is first enabled (fallback: declared if Chrome refuses optional status).
- **Secrets:** no API keys. Cookies never leave the machine except through agent tool calls the user can see.
- **Audit trail:** every call is in the activity feed; nothing is silent.
- **Kill switch:** pause blocks tool execution at the extension, independent of the bridge or agent.

## 16. Tech stack and repo layout

- TypeScript everywhere; npm workspaces.
- Extension: Vite + React 19 + Tailwind v4 + Motion + zustand + lucide-react; content script and SW bundled with esbuild (IIFE content script, ESM SW). Bundled `@fontsource-variable/inter`.
- Bridge: Node 22, `ws`, `@modelcontextprotocol/sdk`, `zod`.
- Tests: Vitest + jsdom for units; a Node E2E harness launching Brave with the unpacked extension and an MCP stdio client against fixture pages.

```
.
├── package.json                 # workspaces + scripts
├── docs/superpowers/specs/…     # this document
├── packages/
│   ├── shared/                  # protocol, tool schemas, types, errors
│   ├── bridge/                  # WS server + MCP server + CLI
│   └── extension/
│       ├── public/icons/        # 16/32/48/128 PNG, generated
│       └── src/
│           ├── background/      # ws, tools, tabs, activity, state
│           ├── content/         # snapshot, actions, wait, overlay
│           └── panel/           # React control room
├── scripts/                     # setup, gen-icons, e2e
└── tests/                       # unit + fixtures
```

Key extension files: `background/{index,ws,tabs,tools/*,state,activity}.ts`, `content/{index,snapshot,actions,wait,overlay}.ts`, `panel/{App,components/*,styles.css}`.

## 17. Performance budgets

- Snapshot of a typical page: ≤ 30 ms (1k nodes).
- Local tool round trip excluding page idle: ≤ 150 ms.
- Panel: 60 fps, first paint < 150 ms on open, no cumulative layout shift.
- SW reconnect after browser wake / bridge restart: < 1 s typical, exponential backoff capped at 5 s.
- Activity buffer: capped at 300 entries; panel renders last 200.

## 18. Testing and verification

- **Unit:** ref assignment/filtering (jsdom), accessible-name extraction, idle waiter, protocol encode/decode, origin validation, tool arg schemas, error formatting.
- **Bridge:** fake WS client + MCP handler routing, timeout behavior, disconnected extension errors, origin rejection.
- **E2E (must pass):** fixture server + Brave launched with `--load-extension` (headless new; xvfb/headful fallback), MCP stdio client calls:
  1. `browser_tab_open` on the fixture form page → snapshot contains refs.
  2. `browser_type` into email/password → `browser_click` submit → page shows success text.
  3. `browser_navigate` a SPA link → snapshot reflects new route.
  4. `browser_screenshot` returns a PNG > 1 KB.
  5. `browser_eval` returns a computed value.
  6. `browser_cookies list` sees a cookie set by the fixture.
  7. Error paths: unknown ref → `ELEMENT_NOT_FOUND`; closed tab → actionable error; paused → `PAUSED`.
- Manual verification: real site (example.com + a login flow), overlay animations, claim flow, stop/resume, deep mode network capture, panel at 320 px and 480 px widths, light/dark, reduced motion.
- Build check: `npm run build` zero errors, extension loads without manifest warnings, `chrome://extensions` shows the pinned ID matching the bridge allowlist.

## 19. Install and configuration

- `npm run build` → `packages/extension/dist`.
- `npm run setup` → idempotently adds to `~/.config/opencode/opencode.jsonc`:
  ```jsonc
  "helm": {
    "type": "local",
    "command": ["node", "<repo>/packages/bridge/dist/index.js"],
    "enabled": true
  }
  ```
  (Exact nesting follows the installed OpenCode V2 schema; verified with the OpenCode skill during build.)
- Load unpacked in `brave://extensions` (Developer mode).
- Extension connects automatically; no token or pairing code (origin-pinned).
- README covers troubleshooting, the tool reference, and security notes.

## 20. Risks and mitigations

| Risk | Mitigation |
|---|---|
| MV3 SW suspension drops WS | 20 s ping + alarm + reconnect/backoff; bridge replaces stale connections |
| Synthetic clicks rejected by a site | per-tab deep mode with trusted CDP input |
| Click causes navigation and kills the content script | detect port closure, wait for load, re-inject, return fresh snapshot |
| `debugger` infobar alarms the user | opt-in per tab, explained in UI, off by default |
| OpenCode config schema differs (V2) | verify with OpenCode skill; setup script preserves JSONC comments and is idempotent |
| Headless extension loading fails in tests | fall back to xvfb-run headful; E2E is a gate |
| Snapshot too large for LLM context | 400-element cap, compact tree, `read` for text, screenshots only on demand |
| Prompt injection from page content | visible actions, kill switch, no silent background ops; docs call it out |
| Pinned key/ID mismatch | derive ID from key with a script and verify in `chrome://extensions`; override via env |

## 21. What's left to the builder

- Exact OpenCode V2 MCP config shape and setup-script insertion (use the OpenCode skill).
- Manifest key generation and Chrome extension ID derivation, with verification.
- Whether `debugger` can be optional in the target Brave build; fallback to required.
- E2E browser launch strategy (headless new vs xvfb) after a spike.
- Icon artwork details within the stated palette.
- Copy polish for tool descriptions and microcopy.

## 22. Success criteria

- From zero to agent-controlled browser in under 5 minutes, one config command.
- A multi-step form task completed by OpenCode with no prompts after the tab is opened.
- Claiming an existing tab takes exactly one click.
- Snapshot ≤ 30 ms and local action round trip ≤ 150 ms on the fixture pages.
- The user can always answer "what is it doing?" and "how do I stop it?" within one glance.
- Panel feels native and smooth: no jank, no layout shift, keyboard accessible.
