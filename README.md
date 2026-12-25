<p align="center">
  <img src="docs/assets/banner.svg" alt="Helm: let your AI agent drive your real browser. Every click visible in a side panel, Stop always works, repeated work costs no tokens." width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0d9488" alt="MIT licence"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A522-0d9488" alt="Node 22 or newer">
  <img src="https://img.shields.io/badge/MCP-57%20tools-0d9488" alt="57 MCP tools">
  <img src="https://img.shields.io/badge/tests-656%20unit%20%C2%B7%2088%20E2E-0d9488" alt="656 unit tests and 88 end-to-end checks">
  <img src="https://img.shields.io/badge/browsers-Brave%20%C2%B7%20Chrome%20%C2%B7%20Edge%20%C2%B7%20Firefox-0d9488" alt="Brave, Chrome, Edge, Firefox">
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="docs/INSTALL_FOR_AGENTS.md">Let your agent install it</a> ·
  <a href="docs/TOOLS.md">Tool reference</a> ·
  <a href="docs/SCREENSHOTS.md">Screenshots</a> ·
  <a href="docs/ARCHITECTURE.md">Architecture</a> ·
  <a href="SECURITY.md">Security</a>
</p>

# Helm

**Let your coding agent drive your real browser, with a cockpit you can watch and stop.**

Helm is a browser extension (Chromium and Firefox, Manifest V3) plus a local MCP bridge. Your agent (Claude Code, OpenCode, Codex, Gemini CLI, Google Antigravity, Cursor, VS Code, Windsurf, Zed, Cline, Claude Desktop, or any other MCP client) gets a complete browser toolset; you get a live activity feed, a side panel to watch and steer from, an on-page overlay showing every click, and a Stop that always works. No agent at hand? The panel has its own assistant: add an API key, or point it at a local model.

Local only. No account. No telemetry. Nothing about you or your pages leaves `127.0.0.1` unless you set it up (a reviewer model, the built-in assistant's model). Helm asks GitHub for its newest version, which you can turn off.

<p align="center">
  <img src="docs/screenshots/activity.png" width="250" alt="Activity: every agent action with a summary and its duration">
  <img src="docs/screenshots/chat.png" width="250" alt="The built-in assistant answering a question about the orders page">
  <img src="docs/screenshots/flows.png" width="250" alt="Saved flows, and a run waiting at a hand-off step">
</p>
<p align="center"><sub>Activity · the built-in assistant · saved flows with a hand-off. More in <a href="docs/SCREENSHOTS.md">docs/SCREENSHOTS.md</a>.</sub></p>

<p align="center">
  <img src="docs/screenshots/overlay.png" width="760" alt="The on-page overlay on a tab the agent drives: a glow, the target ring and label, and the Stop pill">
</p>
<p align="center"><sub>On the page itself: a soft glow on the tab the agent drives, the target of each action, and a Stop pill.</sub></p>

## Run it on a server, from your phone

`helm-runner` keeps a browser with Helm on a server and takes tasks from your own Telegram bot, with saved flows and schedules. Setup and limits: [docs/SERVER.md](docs/SERVER.md).

## How it fits together

```mermaid
flowchart LR
  A["Your agent<br/>(any MCP client)"] -- "MCP over stdio" --> B["helm-bridge<br/>(Node, 127.0.0.1)"]
  B -- "WebSocket, pinned origin" --> C["Extension<br/>service worker"]
  C -- "typed page ops" --> D["Your tabs"]
  C <--> E["Side panel:<br/>Activity · Chat · Flows · Stop"]
  C -. "overlay" .-> D
  E -. "optional, your key or a local model" .-> F["Assistant model"]
```

Every call, from an agent, the built-in assistant or a flow replay, goes through one pipeline in the extension: it is recorded in Activity first, checked against your grants, sensitive sites and Helm guard, run in the tab's own queue, and scrubbed of secrets on the way back. There is no second path. Details in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## By the numbers

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/chart-task-dark.svg">
  <img src="docs/assets/chart-task-light.svg" width="760" alt="One five-step task on a 60-row orders page: a full page snapshot after every step returns 20,449 characters in 5 calls; Helm's change-only results return 2,656 characters in 5 calls; the same steps saved as a flow return 192 characters in 1 call.">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/chart-speed-dark.svg">
  <img src="docs/assets/chart-speed-light.svg" width="760" alt="Measured: snapshot round trip 9 ms median, Stop to result 3 ms, background-tab click 136 ms, reconnect after a bridge restart 56 ms, five-step flow replay 673 ms.">
</picture>

<details>
<summary>The 57 tools by group</summary>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/chart-tools-dark.svg">
  <img src="docs/assets/chart-tools-light.svg" width="760" alt="Tools by group: tabs and windows 12, act 12, navigate and read 9, page state and scripting 7, secrets, watches, guard and updates 4, network and emulation 4, wait and verify 3, site memory and flows 2, capture 2, deep mode 2.">
</picture>

</details>

Every number above comes from the E2E suite in a real browser (`npm run e2e` writes `.e2e/metrics.json`; `npm run charts -- --fresh` redraws these). Nothing is estimated.

## What you get

- **57 browser tools** over MCP: tabs and windows, navigation, page reading, ref-based clicks and typing, screenshots, PDF, JS eval, cookies and storage, network capture and mocking, request throttling, device emulation, dialogs, downloads, checkpoints, assertions, batch flows, and a raw CDP escape hatch.
- **Agent-owned tabs need no approval.** Tabs an agent opens join a tab group of its own, are driven autonomously and close when they are no longer used. Your own tabs need one click: *Allow once* / *Always this site* / *Deny*.
- **Fast loop.** Snapshots use stable `e1…eN` refs, so after an action the agent gets only what changed on the page, not the page again. Helm waits for what the action set off (timers, requests, frames, scripts) instead of a fixed delay, and keeps a background tab drawing while an agent acts on it, where browsers stop frames and slow timers to one a second. On this machine a click in a background tab takes about 0.15 s end to end, a snapshot round trip ~10 ms, and Stop interrupts a running call in ~4 ms.
- **Three modes.** *Fast* runs at full speed and only marks each target. *Demo* brings the tab forward and shows the work the way a person would do it: a cursor travels to each target, text is typed key by key, the page scrolls smoothly. *Eco* spends the fewest tokens and the least device time: short results, no pictures with steps, nothing drawn on the page, nothing animated in the panel. One switch in the panel header.
- **Flows: record once, replay without a model.** Record your own clicks and typing from the panel, or let the agent save what it just did. Helm replays the steps itself, by label, so a repeated task costs the agent one call instead of one per step. A flow can hand a step to the agent or to you (a captcha, a choice, a sign-in) and carry on after it. Passwords become placeholders, never saved values.
- **A built-in assistant.** Use Helm without a coding agent: add a Claude API key, or the address of any OpenAI-compatible server (Ollama, LM Studio, llama.cpp, a hosted one), and ask in the panel. Its calls go through the same path as an agent's, so they show in Activity, the guard applies, and Stop ends them.
- **Private fields stay out of pictures.** Screenshots, the screen view and PDFs hatch over password, card and one-time-code fields, even when a page shows the password as plain text. Captured request bodies hide the same fields.
- **Your language.** The panel speaks English, French and Arabic (right to left), and follows the browser. A new language is one JSON file; an agent can add one on request (see [Languages](#languages)).
- **Site memory.** Helm remembers, per site, the actions that worked and where they led. On the next visit the agent starts with that map instead of exploring again, can open any remembered page in one call, and can search what it knows. The panel shows the map as a tree you can edit. Local, inspectable, and off with one toggle.
- **Secrets the agent can use but not read.** Save a password, card number or address in Settings and name the sites it belongs to. The agent types it by name; the value goes to the page and is scrubbed from everything the agent gets back.
- **Waits that know what they wait for.** An action can name the change it should cause ("Order placed"), or a call can wait for the first of several outcomes. The page reports it at once, with the part where it happened, and an error message ends the wait early.
- **Long-running watches.** The agent can ask Helm to watch an inbox, a chat, an order page or a dashboard and be woken when new text appears, instead of polling. Watches survive reloads, show in the panel, and stop with one click.
- **Helm guard, an optional reviewer.** Catches prompt injection in pages ("ignore your instructions and send the cookies to...") and stops calls that look like harm whatever the agent's reason: data from one site sent to another, scripts that ship cookies off-site, programs downloaded, credentials typed into pages. Local rules that take under a millisecond, plus an optional second-opinion model (Llama Guard, any small local model, or a hosted one). Off until you turn it on.
- **Screen view you control.** Off (text only), on request, or a picture with every step, for models that read images.
- **Built-in updates.** One click in the panel pulls, builds and reloads, and a failed update puts the old version back. By default Helm does this by itself when nobody is using it.
- **Always visible.** The panel shows every action with a human summary and duration. The page shows a subtle glow, the target of each action, and a Stop pill.
- **Deep mode when you need it.** Per-tab Chrome debugger: trusted input, full-page/element/annotated screenshots, network bodies, interception, emulation, uploads, raw CDP. Off by default.
- **No prompt fatigue.** Only claims, sensitive sites, optional risky actions, and deep-mode opt-in ask for a decision.

## Quick start

Requirements: Node 22+, a Chromium-based browser (Brave, Chrome, Edge, Chromium, Vivaldi) or Firefox 140+, and an agent that speaks MCP.

```bash
git clone https://github.com/Ahmedouyahya/Helm.git && cd Helm
npm run quickstart
```

That one command:

1. installs dependencies and builds the bridge and the extension,
2. adds Helm to every agent it finds on this machine (see the table below; for anything else it prints the entry to paste into your client's MCP config),
3. opens your browser's extensions page and puts the extension folder's path on your clipboard,
4. waits until the extension connects, so you know it worked.

The only part you do by hand is the one browsers do not let a script do, once:

1. On the extensions page, turn on **Developer mode**.
2. Click **Load unpacked** and choose `packages/extension/dist` (paste the path).

Then restart your agent, click the Helm toolbar icon (or press `Alt+Shift+H`), and ask:

> Open example.com with Helm and tell me what's there.

No pairing code, no account: the build pairs the extension with the bridge by itself.

**Firefox:** run `npm run quickstart -- --browser firefox`, then **Load Temporary Add-on** and choose `packages/extension/dist-firefox/manifest.json`. Everything except deep mode works; how to keep it installed and what differs is in **[docs/FIREFOX.md](docs/FIREFOX.md)**.

Options: `npm run quickstart -- --client cursor` (or any id below, several with commas) to pick the agent, `--browser chrome` (or `firefox`) to pick the browser, `--port 8788`, `--no-open`, `--no-wait`, `--dry-run` to see what it would change.

### Supported agents

Helm is a standard stdio MCP server, so any MCP client works. `npm run setup -- --client <id>` knows where these keep their config:

| Agent | id | What setup does |
|---|---|---|
| Claude Code | `claude-code` | `claude mcp add --scope user helm ...` |
| OpenCode | `opencode` | `mcp.servers.helm` in `opencode.jsonc`, with a 180 s timeout |
| Codex CLI | `codex` | `[mcp_servers.helm]` in `~/.codex/config.toml`, with `tool_timeout_sec = 180` |
| Gemini CLI | `gemini` | `mcpServers.helm` in `~/.gemini/settings.json`, with a 180 s timeout |
| Cursor | `cursor` | `mcpServers.helm` in `~/.cursor/mcp.json` |
| VS Code (Copilot agent mode) | `vscode` | `servers.helm` in the user `mcp.json` |
| Windsurf | `windsurf` | `mcpServers.helm` in `~/.codeium/windsurf/mcp_config.json` |
| Zed | `zed` | `context_servers.helm` in Zed's `settings.json` |
| Cline | `cline` | `mcpServers.helm` in Cline's MCP settings, with a 180 s timeout |
| Google Antigravity | `antigravity` | `mcpServers.helm` in `~/.gemini/antigravity/mcp_config.json` |
| Claude Desktop | `claude-desktop` | `mcpServers.helm` in `claude_desktop_config.json` |
| Anything else | `print` | prints the entry: command `node`, argument the bridge file |

`--client auto` (the default) sets up each one it finds. Every edit changes only Helm's entry, keeps comments, makes a backup next to the file, and refuses a file it cannot parse; `--dry-run` shows the change first and `--list` shows what was found. Some clients stop waiting for a tool after 60 s; Helm waits up to 150 s for a watch, so raise the client's timeout if it has one (Claude Code: `MCP_TOOL_TIMEOUT=180000`).

### Let your agent install it

Ask your coding agent: *"Install Helm from github.com/Ahmedouyahya/Helm and set it up for me."* The steps it follows, all non-interactive except the two clicks above, are in **[docs/INSTALL_FOR_AGENTS.md](docs/INSTALL_FOR_AGENTS.md)** (and [llms.txt](llms.txt) for tools that look for one).

### Without cloning (from a release)

Each [release](https://github.com/Ahmedouyahya/Helm/releases) has `helm-extension-<version>.zip` (Chromium), `helm-firefox-<version>.xpi` (Firefox, unsigned: see [docs/FIREFOX.md](docs/FIREFOX.md)) and `helm-bridge-<version>.mjs`.

1. Unzip the extension, then load the folder with **Load unpacked** as above.
2. Point your agent at the bridge file (it needs only Node):

```bash
claude mcp add --scope user helm -- node /path/to/helm-bridge-<version>.mjs    # Claude Code
node /path/to/helm-bridge-<version>.mjs --print-config                         # prints the entry for any client
node /path/to/helm-bridge-<version>.mjs --print-config --opencode              # in OpenCode's shape
```

Any MCP client: a stdio server with command `node` and the bridge file as its argument. Give it a request timeout of 180 s if the client has one.

### Step by step

`npm run quickstart` runs these for you:

```bash
npm install
npm run build                           # bridge + extension → packages/extension/dist
npm run setup                           # every agent found on this machine (or --client <id>)
npm run setup -- --client print         # anything else: prints the entry for your client's MCP config
```

Setup is idempotent: run it again and nothing changes.

### Updating

```bash
npm run update          # pull, install, rebuild (npm run update -- --check only looks)
```

You rarely need this: Helm updates itself (see [Updating Helm](#updating-helm)). The running extension and bridges load the new build by themselves as soon as they are idle; on Windows a bridge changes with the next agent session. The extension ID is pinned in the manifest, so your loaded-unpacked entry survives rebuilds.

### Removing

```bash
npm run setup -- --client opencode --remove         # one agent
npm run setup -- --client codex,cursor --remove     # several
```

Then remove the extension from the browser. Each edited config has its backups next to it, named `<file>.bak-helm-<time>`.

## How the agent uses it

The MCP server is named `helm`; tools are prefixed `browser_`. The normal loop:

1. `browser_tab_open` (or `browser_tab_claim` for a tab you already have). New Helm tabs open in the background by default so the user can keep working; pass `active: true` only when they need to watch.
2. Read the snapshot: interactive elements with refs, page URL/title, viewport.
3. Act with a ref: `browser_click`, `browser_type`, `browser_press`, `browser_select`, `browser_scroll`, …
4. The action result says what changed on the page (added, removed and changed elements); refs the agent already has stay valid. A new page comes back as a whole snapshot. `snapshot: "full"` forces the whole snapshot, `snapshot: false` returns none.
5. For long text use `browser_read`; for layout/visual questions use `browser_screenshot`; for a fixed sequence use `browser_batch`; for work that repeats, `browser_flow` (below).

The full reference - every tool, argument, timeout, and deep-mode marker - is in **[docs/TOOLS.md](docs/TOOLS.md)** (generated from the schemas).

### Working while the user works

Helm tabs open in the background (`browser_tab_open` defaults to `active: false` and never raises the window), so the user can keep their own tab while the agent runs. Follow-up calls route to the last Helm tab without bringing it forward. Use `active: true` or `browser_tab_focus` only when the user has asked to watch.

### Fast and demo

The switch in the panel header (also in Settings) chooses how the work is shown:

| | Fast (default) | Demo |
|---|---|---|
| Tab | stays in the background | comes to the front |
| Target | marked with a box and label, no waiting | a cursor travels to it along a curved, eased path |
| Typing | whole text at once | key by key, with a human rhythm |
| Scrolling | jumps | scrolls smoothly, then acts |
| Cost | none | roughly 0.3 to 1 s per step |

Demo only animates where someone can see it: in a hidden tab, or with reduced motion on, nothing waits. `browser_click` and `browser_type` also take a `pace` of `fast` or `natural` per call (natural is the demo default); it applies to trusted CDP input in deep mode too.

In demo mode the page also explains itself: a caption at the bottom says each step in words ("Clicking Sign in") with the step before it underneath, the target is spotlit while the rest of the page steps back, the cursor carries the agent's name, and a pace button on the caption switches between 0.5×, 1× and 2×.

### Eco mode and flows

Eco mode and flows are the two ways to spend fewer tokens.

In **Eco** mode action results are cut to their first 2,500 characters (the rest is one `browser_read` away), no picture goes with a step, the page shows no cursor, ring or caption, and the panel stops every decoration. The built-in assistant asks its model for less thinking.

A **flow** is a list of steps Helm replays by itself:

```text
browser_flow {action:"record", name:"Weekly report"}   start recording this tab
  ... click, type, select as usual ...
browser_flow {action:"stop"}                           save it
browser_flow {action:"run", name:"Weekly report"}      replay it: one call, no model in the loop
```

Or after the fact: `browser_flow {action:"save", name, last: 6, hand:[{after: 3, say:"Pick the report month"}]}` keeps the tab's last six steps with a hand-off after the third. A run stops at a hand-off and says so; the agent (or you, for a run started from the panel) does that part, then `{action:"resume", run}` carries on. When a step fails the run pauses on it: resume retries, `skip: true` skips, and `replace: {tool, args}` runs a corrected step and saves it into the flow, so the flow gets better with use.

Steps are saved by the label the page gives each element, not by snapshot ref, so a flow survives reloads and small layout changes. A typed password becomes `{{password}}`, filled from `vars` at run time or, better, typed from a saved secret. A value the page makes up, such as an order number, is read with `browser_read { selector, as: "order" }`: the steps after it get `{{order}}`, read afresh on every run. On a site with saved flows the agent is told their names on its first call there, and after six steps of repeated work it is offered, once, to save them. Every replayed step is in Activity and Stop ends a run.

In the panel, **Flows** records your own clicks and typing (trusted input only, private fields saved as placeholders), lets you add hand-off steps while you record, lists the saved flows with their steps, and shows a "Your turn" card when a run you started waits for you.

### Secrets

Settings → Secrets → Add: a name, the value, the sites it may be typed on, and optionally what it is for. Then the agent calls:

```
browser_type { label: "Password", secret: "Shop password" }
```

- The agent sees names, purposes and sites (`browser_secrets`), never values.
- A secret is typed only on its sites. If the field is inside a frame, the frame must be on an allowed site too. So a page cannot talk the agent into typing your bank password somewhere else.
- Every result is scrubbed: if a page shows the value back (a plain text field, a confirmation page, a URL), the agent gets `[secret:Shop password]` instead. Activity never records it.
- Limits, stated plainly: values are stored unencrypted in the extension's local storage, like the rest of the browser profile. Text can be scrubbed and pixels cannot, so once a secret is typed into a page Helm takes no screenshots or PDFs of that tab until it navigates. Scrubbing catches the value as written, URL-encoded and JSON-escaped, not one a script has transformed. See [SECURITY.md](SECURITY.md).

### Watching a page

For work that runs for hours (a WhatsApp Business inbox, a support queue, an order page, a build), polling with snapshots wastes tokens and misses things. Instead:

```
browser_watch { action: "start", name: "inbox", selector: "#pane-side", contains: "order" }
browser_watch { action: "wait", timeoutSec: 150 }   → the new lines, or "Nothing new in 150 s"
```

The agent loops on `wait`: each call blocks until something new appears, costs nothing while it waits, and returns only the new lines. Helm keeps the watch between calls, re-arms it when the page reloads, and drops it when the tab closes. The panel shows every watch with its own **Stop watching**. Up to 8 at once.

What it is not: a scheduler. Helm has no model of its own, so something has to be running the agent's loop. Keep the agent session open, or start it from your own scheduler.

### Helm guard

Settings → Safety → **Helm guard**: Off (default), On, or Strict. It reviews traffic in both directions:

- **What the agent reads.** Every result is scanned for text aimed at an AI agent: "ignore previous instructions", "do not tell the user", chat-template tokens such as `<|im_start|>`, Helm's own tool names, requests to send cookies or passwords. A flagged result starts with `Helm guard: ...` and quotes the lines, so the agent knows it is page content and not your request. Strict removes those lines.
- **What the agent does.** Every call is checked before it runs: a value read from one site (a cookie, a stored token) about to leave for another, a script that reads private data and sends it off-site, `javascript:` or `file:` URLs, program downloads, API keys or private keys typed into a page, and any risky call right after a page tried to give orders. High-risk calls wait for you with a card in the panel (Allow or Deny); lower-risk ones go through with a note. Strict asks for all of them.

The rules are plain code (`packages/shared/src/guard.ts`) and cost almost nothing: 0.3 ms to scan a 40 KB page, about 2 µs to review a call, no network. A denied call comes back to the agent as `DENIED` with the reason, and Activity marks the step with a shield.

**Optional reviewer model.** Under the guard switch you can add a second opinion: any OpenAI-compatible chat endpoint and a model name. It is asked only about what the rules flag, never about every call, and answers in under a few seconds or is ignored.

| Reviewer | Endpoint | Model |
|---|---|---|
| Llama Guard on Ollama | `http://127.0.0.1:11434/v1` | `llama-guard3:1b` |
| Any small local model | `http://127.0.0.1:11434/v1` (Ollama), `http://127.0.0.1:1234/v1` (LM Studio), `http://127.0.0.1:8080/v1` (llama.cpp) | `qwen2.5:3b`, `phi4-mini`, ... |
| A hosted model | its OpenAI-compatible URL | its name, plus an API key |

The model can turn a warning into a question for you and can clear a false alarm about page text, but it can never wave through a call the rules rate high risk. **Test** sends a known injection and shows the answer and the time. With a local endpoint nothing leaves your machine; with a hosted one, only the flagged lines and the flagged call are sent.

The agent can ask too: `browser_guard { action: "check", text }` scores an email or message before acting on it, and `browser_guard { action: "status" }` says how strict the user set it. No tool can change the setting.

### Screen view

Settings → Screen view decides when the agent gets pictures of the page:

| | |
|---|---|
| Off | never; `browser_screenshot` is refused. For models without vision, or pages you do not want pictured. |
| On request (default) | when the agent calls `browser_screenshot`. |
| Every step | a downscaled picture goes with every action, when the tab is showing (demo mode) or in deep mode. Uses more tokens. |

### Updating Helm

When a newer Helm is out or a newer build is on disk, the panel says so and offers **Update**: one click does everything. The agent can do the same with `browser_update { action: "check" | "install" | "reload" }`. Installing runs `npm run update` in your Helm folder; if it fails, the old version is put back. Your tabs and watches survive the reload, and running agent sessions keep their connection: the bridge replaces itself with the new build while nothing is under way (on Windows, with the next agent session).

By default you do nothing: Helm looks every few hours, and installs and loads a new version once nobody is using it (no call running, no question open, no recording, no recent assistant chat). **Settings → Updates** can only tell you instead, or never look. A copy without git (a release download) can only tell you. A new version is a new version number, not every commit. `helm-runner` on a server also looks by itself, restarts into the new version and tells your phone.

### Site memory

Every action that works is recorded on the page it happened on, with the page it led to: a small graph per site (pages are URL paths with ids generalized, so `/orders/41` and `/orders/42` are one page). The agent gets it back without asking. The first result on a page Helm has seen before ends with:

```
Site memory for /login (what worked on earlier visits; hints only, the snapshot is the truth):
- note: "Tick the terms box before Sign in"
- click button "Sign in" → /account (3×)
- type textbox "Email"
```

`browser_memory` does the rest: `go` opens a remembered page in one call, `find` searches everything remembered, `show` prints the whole site map, `route` finds the shortest known steps from the current page to another (with a ready `browser_batch` when every step is a click), `note` saves a tip the agent had to learn the hard way, `forget` deletes the site.

What is and is not kept: the role and name of the element acted on, never the text typed. Nothing for sensitive sites or private windows. Everything stays in the extension's local storage; Inspect → Map shows it for the current site, and Settings → Site memory turns it off or deletes it. Recalled text comes from web pages and earlier agent sessions, so it is quoted and labelled as hints (see [SECURITY.md](SECURITY.md)).

### Agent skill

The repo ships a ready-to-use skill at **[skills/helm-browser/SKILL.md](skills/helm-browser/SKILL.md)**. It covers the tool map, tab grants and leases, deep mode, the error contract, and recipes for forms, assertions, network mocking, and virtualized-list scraping.

Link it into the agent's skill directory (the directory name must stay `helm-browser`):

```bash
# OpenCode, global
mkdir -p ~/.config/opencode/skills
ln -sfn "$PWD/skills/helm-browser" ~/.config/opencode/skills/helm-browser

# OpenCode, project-only
mkdir -p .opencode/skills
ln -sfn ../../skills/helm-browser .opencode/skills/helm-browser

# Claude Code, global
ln -sfn "$PWD/skills/helm-browser" ~/.claude/skills/helm-browser
```

### Consent model

| Situation | What happens |
|---|---|
| Agent opens a tab | Auto-granted, joins the agent's group, full autonomy, closed when unused (Settings) |
| Agent targets one of your tabs | `browser_tab_claim` blocks up to 120 s for one click |
| "Always this site" | Origin grant, revocable in Settings |
| Sensitive site (banking, password managers, Google account) | One extra approval per tab, even for Helm tabs |
| Read-only site (your list) | Looking, scrolling and opening links by address work; clicks, typing, uploads and scripts are refused |
| Risky button text (Pay, Buy, Transfer, Delete) | Optional confirmation, off by default |
| Deep mode | One opt-in per tab, with a debugger banner explanation |
| Stop / Takeover | Blocks every call at the extension; survives service-worker restarts |

Defaults for sensitive sites: `paypal.com`, `*.bank`, `chase.com`, `bankofamerica.com`, `wellsfargo.com`, `1password.com`, `bitwarden.com`, `lastpass.com`, `accounts.google.com`, `myaccount.google.com`. Edit the list in Settings.

### Error contract

Failures come back as `ERROR [CODE]: message` plus a hint. The common ones: `NOT_CONNECTED`, `NO_TAB`, `NEED_GRANT`, `DENIED`, `PAUSED`, `TIMEOUT`, `ELEMENT_NOT_FOUND`, `DEEP_MODE_REQUIRED`, `TAB_BUSY`, `EVAL_FAILED`, `EXPECT_FAILED`. The agent is told not to loop on `PAUSED` or `DENIED`.

## Use it without an agent

Open **Chat** in the panel and add a model once:

- **Claude**: an API key from the Claude Console. The default model is `claude-opus-5-6`; `claude-sonnet-5-6` and `claude-haiku-5-5` cost less.
- **OpenAI-compatible**: the address of a server that speaks `/v1/chat/completions`, such as Ollama (`http://127.0.0.1:11434/v1`), LM Studio or llama.cpp, plus a model name. A local server needs no key.

Then ask: "Summarize this page", "Find the contact email on this site", "Fill this form from these notes". The assistant gets 21 of Helm's tools (reading, clicking, typing, tabs, flows, secrets), sees page text marked as untrusted, and runs as its own session named *Assistant* in Activity. The key stays in this browser's local storage and goes only to the address you gave; the chat itself lasts for the browser session. The model client loads the first time you send a message, so the panel stays light until then.

## Languages

The panel follows the browser's language, or the one picked in Settings. English, French and Arabic ship today; English fills any gap, so a partial translation still works. What the agent did (Activity, step names) and messages that also go to the agent stay in English.

Adding one is a file, no code:

```bash
npm run i18n -- --add de --name Deutsch     # or --rtl for a right-to-left language
# translate the values in packages/extension/src/panel/i18n/de.json, keep keys and {placeholders}
npm run i18n -- --check                     # same keys, same placeholders, no broken text
```

An agent can do all of it when you ask ("add Spanish to Helm"): the steps are in [CONTRIBUTING.md](CONTRIBUTING.md#adding-a-language).

## The cockpit

- **Activity** - live cards with icon, summary, tool, duration; expand for args/result; errors in red; export JSON/Markdown.
- **Tabs** - Helm tabs and other tabs, grant/revoke, deep-mode toggle, focus, close, new tab.
- **Header** - connection state, the Fast/Demo/Eco switch, the command palette, Stop. Under it, the pages being watched.
- **Chat** - the built-in assistant, with its own key or a local model.
- **Flows** - record, run and manage flows; continue a run waiting on you.
- **Inspect** - network, console, storage, screenshot gallery and the site map for the tab the agent is on. Filter, copy, clear.
- **Settings** - port, mode and demo pace, screen view, secrets, updates, overlay, follow the agent, auto deep mode, notifications, dialog policy, risky-action confirmation, sensitive sites, site memory, site grants, theme, activity export/clear.
- **Command palette** - `Ctrl/Cmd+K`: stop, resume, take over, ask the assistant, record a flow, switch mode, new tab, snapshot, copy page as Markdown, toggle overlay, element picker. Search matches words anywhere ("copy md"), arrows and Tab move, and focus goes back where it was when it closes.
- **Shortcuts** - `Alt+Shift+H` opens the panel, `Alt+Shift+P` stops/resumes.
- **Overlay** - 2 px glow on Helm-controlled tabs, target ring + label, a pill naming the agent and its current step with Stop; collapses after 4 s. In demo mode, a cursor that travels between targets. Approvals appear on the page too. Disable in Settings.
- **Takeover** - pause the agent, click around yourself, then hand control back; the agent resumes with a fresh snapshot.

## Configuration

| Setting | Where | Default |
|---|---|---|
| Bridge port | Panel → Settings; `HELM_PORT` on the bridge | `8777` |
| Bridge token (for computers with other user accounts) | Panel → Settings → Bridge token; `HELM_TOKEN` on the bridge | none |
| Mode (fast / demo / eco) | Panel header or Settings | fast |
| Language | Panel → Settings | follows the browser |
| Site memory | Panel → Settings | on |
| Screen view (off / on request / every step) | Panel → Settings | on request |
| Secrets | Panel → Settings | none |
| Overlay, theme, follow, dialogs, notifications | Panel → Settings | dark, overlay on |
| Sensitive sites / read-only sites / grants | Panel → Settings | see above |
| Agent label | `HELM_AGENT_LABEL` | the MCP client's name |
| Log level | `HELM_LOG_LEVEL` (`debug`/`info`/`warn`/`error`) | `info` |
| Extra allowed extension IDs | `HELM_EXTENSION_ID` (comma-separated) | pinned ID only |

**Multiple agent sessions** share one browser connection: the first bridge is primary, others attach as peers and relay calls. If the primary exits, a peer promotes itself. **Multiple browsers/profiles**: the second one yields instead of fighting; click **Reconnect** in its panel to take over. Tab leases stop two sessions from driving the same tab at once (`TAB_BUSY`).

The bridge also exposes `GET /health` on `127.0.0.1:<port>` for diagnostics, and `node packages/bridge/dist/index.js --print-config` prints the MCP snippet.

## Security

Local-only by design: the bridge binds `127.0.0.1`, accepts WebSocket origins only from the pinned extension ID (Firefox only when you turn it on), and serves no remote code. Passwords are redacted from snapshots and logs; clipboard and upload arguments are redacted in the activity feed; cookie access is limited to hosts Helm already has a granted tab on and never widens to a parent domain.

The full threat model, permissions, consent rules, prompt-injection caveats, and hardening checklist are in **[SECURITY.md](SECURITY.md)**.

## Development

```bash
npm run build       # bridge + extension
npm run dev         # extension in watch mode
npm run typecheck     # packages, tests and tooling scripts
npm run lint          # Biome: lint, formatting, import order
npm test              # 656 unit tests
npm run test:coverage # with the coverage floor CI enforces
npm run e2e           # 70 real-browser checks (builds its own dist-e2e)
npm run e2e:firefox   # the same suite in Firefox
npm run shots         # screenshots of every panel and overlay state, for visual review
npm run verify        # lint + typecheck + unit + build + e2e (and Firefox when installed)
```

How the code is organized, the patterns it follows and how to add a tool: **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**. Contributing: **[CONTRIBUTING.md](CONTRIBUTING.md)**.

E2E launches a real browser (Chromium-based, or Firefox with `e2e:firefox`) with the unpacked extension, a fixture HTTP server, and an MCP stdio client. It covers forms, SPA navigation, screenshots, eval, cookies, shadow DOM, iframes, upload, storage, checkpoints, batch, expect, dialogs, console, network capture, deep mode, tab/window management, drag/drop, clipboard, downloads, emulation, throttling, errors, change-only results, background-tab speed, site memory across visits, demo mode, pages that stall or fail to load, new tabs and copy buttons, uploads and downloads, tab groups and tidying, fields with a fixed form, very long pages, pause/resume, claims, peer sessions, reconnect, and the activity feed.

Environment knobs: `HELM_BROWSER=/path/to/chromium`, `HELM_FIREFOX_BIN=/path/to/firefox`, `HELM_E2E_HEADFUL=1`, `HELM_E2E_FILTER=substring`.

Repo layout:

```
packages/shared      protocol, tool catalogue (src/tools/), errors, snapshot format
packages/bridge      Node MCP server (mcp.ts) + WebSocket hub (hub/: primary/peer)
packages/extension   background/ (core, executor, services, tools), content/, panel/
scripts              setup, icons, key generation, tool docs, E2E harness
tests                unit/ (shared, bridge, background, content, panel), support/, fixtures/
docs                 architecture, design, tool reference, decisions, roadmap
```

## Current verification

Measured with Brave 158, Firefox 160 and Node 22 on Linux:

- `npm run verify` - **exit 0**
- Unit: **656/656**
- E2E: **88/88** checks, including a five-step task measured four ways (the chart above), Stop ending human-paced typing mid-way, a background-tab click under 0.6 s, site memory across two visits, a recorded flow replayed and paused at a hand-off, private fields covered in screenshots, and the built-in assistant's calls in Activity
- Firefox E2E: **89/89** checks: the same suite, with the deep-mode checks replaced by its own (deep mode refused cleanly, screenshots without a debugger, scripts on strict pages)
- No browser or bridge processes left after the E2E run; profile folders are removed

## License

[MIT](LICENSE).

## Troubleshooting

Start with **[TROUBLESHOOTING.md](TROUBLESHOOTING.md)**. The two most common fixes: load the unpacked extension in the browser you actually use, and restart your agent after `npm run setup`.

## Roadmap

Tier 3 items and known limitations are tracked in **[docs/ROADMAP.md](docs/ROADMAP.md)**. Design rationale is in **[docs/superpowers/specs/2026-12-08-helm-browser-control-design.md](docs/superpowers/specs/2026-12-08-helm-browser-control-design.md)** and **[docs/DECISIONS.md](docs/DECISIONS.md)**.
