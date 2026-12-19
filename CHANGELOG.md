# Changelog

## Unreleased: speed, modes and site memory

### Added

- **Flows.** `browser_flow` records steps (the agent's own, or the user's from the panel) and replays them inside the extension with no model in the loop, so repeated work costs one call. Steps are kept by label; passwords become placeholders. Hand-off steps pause a run for the agent or the user and it carries on after. A failed step pauses the run; a replacement given on resume is saved into the flow. The first result on a site names its flows, and after six steps the agent is offered once to save them. A Flows view in the panel records, lists, runs and continues flows.
- **A built-in assistant** in a new Chat view, for use without a coding agent: a Claude API key (official SDK, loaded only when used) or any OpenAI-compatible server such as Ollama. Its calls go through the executor as the session *Assistant*, so Activity, the guard, approvals and Stop apply.
- **Eco mode**, next to Fast and Demo: results cut to 2,500 characters, no pictures with steps, nothing drawn on the page, no panel animation, low effort for the assistant.
- **Languages.** The panel is translated through JSON files with English fallback, and follows the browser. French and Arabic (right to left) ship. `npm run i18n` adds, lists and checks languages; `npm run verify` runs the check.
- **Private fields covered in pictures.** Screenshots, the screen view and PDFs hatch over password, card and one-time-code fields in every frame, also when a page shows a password as text. Captured network bodies hide the same fields.
- **Google Antigravity** in `npm run setup` (`--client antigravity`).
- **Agent install guide** (`docs/INSTALL_FOR_AGENTS.md`) and `llms.txt`, so an agent can install Helm for the user. A screenshot gallery in `docs/SCREENSHOTS.md`.
- **Measured README charts:** the E2E suite runs one five-step task four ways and records what each returns to the agent, plus its speed numbers; `npm run charts` draws them as SVG in light and dark.
- **Security:** a sensitive site is now asked about when a call lands on it (a click, a navigation, a new tab), not only when a call starts there; every call that can run agent-written page code (`browser_eval`, `browser_inject`, `browser_cdp`, `browser_intercept`, `browser_wait_for` with a function) is refused on a page holding a typed secret until it navigates; a Bridge token field in Settings pairs with `HELM_TOKEN` for computers with other user accounts; a page holding a typed secret stays marked when back/forward returns to it and on a duplicated tab, and empties its secret fields when left; the secret scrub covers form and lowercase-hex encodings, and request bodies are checked by value as well as by field name; tools open and navigate to web pages only (no browser, extension or file pages, no `javascript:` or `data:` URLs), and `browser_cdp` refuses the methods that would bypass upload, download and picture checks; arguments of a call that fails validation are masked in Activity.
- **A calm sea** on empty screens: a small boat with sail number 137 under a moon. Type `antigravity` in the command palette.
- **Command palette rework:** word-anywhere search with ranking, mode, chat and flow commands, wrap-around arrows, Tab, Home and End, focus returned on close, and a list that fits small panels.

- **Helm guard**, an optional reviewer (off, on, strict). It marks prompt injection in what the agent reads and reviews every call before it runs: data from one site sent to another, scripts that ship private data off-site, `javascript:` and `file:` URLs, program downloads, credentials typed into pages, and risky calls right after an injection. High-risk calls wait for the user. Local rules (0.3 ms for a 40 KB page, about 2 µs a call), plus an optional reviewer model on any OpenAI-compatible endpoint (Llama Guard, a small local model, or a hosted one), asked only about what the rules flag. `browser_guard` lets the agent check text and read the setting.
- **Any agent.** `npm run setup` now knows Claude Code, OpenCode, Codex CLI, Gemini CLI, Cursor, VS Code, Windsurf, Zed, Cline and Claude Desktop, sets up each one it finds (`--client auto`), and prints the entry for anything else. `--print-config` prints the common `mcpServers` shape.
- **A new icon**: a dark ship's wheel with handles on a mint tile, drawn per size so it stays a wheel at 16 px, and an SVG logo in `docs/assets/helm.svg`.
- **Demo mode that explains itself.** A caption says each step in words with the previous step under it, the target is spotlit, the cursor carries the agent's name, and a pace control (0.5×, 1×, 2×) sits on the page and in Settings.
- **Secrets.** Values saved in Settings that the agent types by name (`browser_type { secret }`) on the sites you allow, and never sees: results and Activity are scrubbed. `browser_secrets` lists names only.
- **Watches.** `browser_watch` monitors a page or a region for new text and wakes a waiting call, for inboxes, chats and dashboards. Shown in the panel with a stop button; survives reloads.
- **Screen view setting:** off, on request, or a picture with every step.
- **Updates:** a Check button in Settings, `browser_update` for the agent, and `npm run update`.
- **Fast and demo modes**, one switch in the panel header. Fast runs at full speed and only marks each target. Demo brings the tab forward and shows the work like a person doing it: a cursor that travels to each target and presses, key-by-key typing, smooth scrolling. Replaces the separate "click indicator" and "input pace" settings (an existing "natural" pace becomes demo).
- **Site memory.** Helm records which actions worked on which page of a site and where they led. On the next visit the agent's first result on a known page ends with those steps, and `browser_memory` shows the site map, finds the known route to a page, saves notes, or forgets the site. Typed text is never stored; nothing is kept for sensitive sites or private windows. Inspect → Map shows it; Settings → Site memory turns it off or clears it.
- **Change-only results.** After an action the agent gets what changed on the page instead of the whole page again (`snapshot: "full"` for the whole snapshot). A new page still comes back whole.
- **Label suggestions.** A `label` that matches nothing answers with the closest labels on the page.
- **One-command install:** `npm run quickstart` installs, builds, adds Helm to the agents on the machine, opens the browser's extensions page and waits for the extension to connect. `npm run package` and a release workflow produce a downloadable extension zip and a single-file bridge.
- MIT license.
- The panel names the agent that is connected (Claude Code, OpenCode, Codex, Gemini CLI, Cursor, VS Code, Windsurf, Zed, Cline, Goose).
- The on-page pill shows the step in progress.

### Changed

- **About three times faster in background tabs.** Helm no longer sleeps on the page's throttled timers: waits in hidden tabs are timed by the extension, and "settled" now means the page has no pending short timer or request rather than a fixed delay. A click in a background tab went from about 0.9 s to about 0.2 s.
- Scrolling an element into view waits for the scroll to finish before acting, so clicks land where the indicator points.
- MCP instructions, the agent skill and the docs no longer assume OpenCode.
- **One policy for page access.** Grant, lease, sensitive-site approval, scripts and pictures on a page holding a secret, and deep mode are decided by one pure function (`policy/rules.ts`) at three moments of every call, from capabilities the tools declare. Cookies and watches use it too.
- **Page state follows the page.** Whether a secret was typed into a page is kept per document (Chrome's document id), not per tab, so back/forward and new pages need no URL guessing.
- **Result stages in a fixed order.** Stages that add text run before the secret scrub and stages that shorten text after it. Text files a tool returns, such as a HAR export, are scrubbed too.
- **Secrets and peers, tightened.** A secret is not typed into a tab where agent code ran earlier. Secrets need at least 4 characters, so every one can be scrubbed. A plain site covers itself and its `www.` form, subdomains need `*.example.com`, and shared endings such as `co.uk` or `github.io` are refused. Peer bridges now prove the shared token to each other with an HMAC challenge in both directions, so the token never goes on the wire and a peer never trusts a process that merely holds the port.

### Fixed

- **Flows in the panel.** A run waiting at a hand-off showed the step after it, and select steps read `Choose ["pro"]`; the card now names the hand-off and steps read `Choose "pro"`.
- **Right to left.** Durations and the bridge latency read "1 ms", not "ms 1", and English page titles in the tab strip are cut at their end. The Arabic panel says "علامة التبويب" for a tab, as the browser does.
- **Agent names.** A tab claimed by an agent was listed under the generic "Agent" until its next call; a click that left the page was summed up as "Clicked element".
- **Screenshots.** The README pictures are retaken by a new `npm run shots:readme` on a stand-in shop, without the tour card or test failures, and saved losslessly (the old ones had dithering noise).

## Quality and architecture pass

### Fixed

- **Stop really stops.** Stop, takeover, a bridge cancel and a revoked grant now end the work itself (page messages, load waits, trusted input, human-paced typing in the page). Queued calls never start, batches stop between steps, and a cancel that arrives before a call starts is no longer lost.
- **Bridge links.** Calls stranded on a replaced extension link, peers waiting out their timeout when the extension dropped, a departed peer's calls running on in the browser, calls failing while a peer promoted itself, half-open sockets, and leaks in start/stop.
- **Deep mode.** Re-enabling deep mode silently lost network capture and interception; after a worker restart a page could be left with every request paused; concurrent attaches raced.
- **Page actions.** Swapped right/middle `buttons`, typing text ending in whitespace, cancelled key and input events, `maxlength`, caret position, Enter submitting invalid forms, Space on radios, Tab order, custom select picking look-alike items, disabled options, hover leave events, clipped element boxes, scroll-locked pages, shadow DOM visibility, repeated table headers, dialog reports after 50 dialogs.
- **Panel.** Stale responses after switching tabs, overlapping console polls, the "N new" counter freezing, deleted screenshots coming back, leaked request timers, a divide by zero in the approval bar, Allow taking autofocus.
- **Persistence.** A failed load could overwrite settings with defaults; one oversized write could lose all session state.
- **Timeouts.** `browser_download` and `browser_batch` could be cut off by their own tool timeout.
- About twice as fast per action in background tabs (the pointer animation no longer waits on throttled timers).

### Security

- Peer token files are trusted only when private to the user; `browser_cdp` is limited to page-scoped domains; approvals are bound to the site the user saw and "always" applies to http(s) sites only; deep-mode "always" is per site; checkpoint restore follows the cookie scope; dialogs are answered only while the agent acts; approval cards resist clickjacking; the E2E test hook is no longer in production builds. See SECURITY.md and DECISIONS.md D25.

### Changed

- Every call, including rejected ones, appears in Activity.
- `browser_tab_focus`, `browser_tab_close` and `browser_tab_move` go through the grant check, tab queue and lease.
- Tool schemas declare their cross-field rules (for example `browser_cookies` set needs `cookie`).

### Internal

- Layered packages (see docs/ARCHITECTURE.md): shared tool catalogue split by category; bridge hub split into server, link, pending, relay and token modules; background split into core, executor, services and tools; content actions split by kind; panel split into lib, hooks and per-pane components.
- Typed registries for tools, content ops and panel commands.
- Tests: 48 to 241 unit tests (bridge, background with a chrome fake, content and panel in jsdom), coverage 15% to 42% with a CI floor, 38 real-browser E2E checks.
- Tooling: Biome formatting and import order enforced, stricter TypeScript, tests and scripts typechecked, GitHub Actions CI, CONTRIBUTING and templates.
