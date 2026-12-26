# Changelog

## 0.2.7

- Takes back the 0.2.6 change: hiding the start of a shortened secret let an agent check guesses at a saved value and recover it piece by piece. Update from 0.2.6.

## 0.2.6

- A saved secret that a page shortened with "…" (a long table cell or control name) is hidden too.

## 0.2.5

- `browser_read` hides saved secrets before it cuts the text, so an `offset` or `maxChars` that falls inside one no longer shows part of it. The same for `browser_extract`.
- Tabs that are not the agent's show only the plain parts of their path, so tokens with dots or percent signs are hidden too.

## 0.2.4

- **Fixes reach a server by themselves.** `helm-runner` looks for a new version, installs it when idle, restarts into it and tells your phone. Turn it off with `HELM_AUTO_UPDATE=0`.
- **No release needed for an update to arrive.** The newer of the latest GitHub release and the version on `main` counts.
- **Site memory no longer suggests Send, Submit, Delete or Pay** as "what worked", also from maps saved earlier.
- **`browser_fill` says when a field did not keep the value** (marked ⚠) and then does not submit.
- **No false "covered by" warning** from Helm's own pill over a button.
- **`browser_tab_close` closes the rest** when a tab in `keep` is gone or already yours again.
- **Tabs that are not the agent's are listed without query strings**, fragments or long ids.
- **`browser_read` takes `offset`** to read on after a cut, and names a `[role=main]` region as it can be selected.
- **Security:** an unattended agent can no longer update Helm from inside a batch.

- **Helm on a server, orders from your phone.** `helm-runner` starts a browser with Helm, takes tasks from your own Telegram bot, runs them with Claude Code limited to browser tools, replays saved flows without any model, and repeats tasks on a schedule. See [docs/SERVER.md](docs/SERVER.md).
- **You are told when Helm waits for you.** The toolbar icon shows `!`, and a notification comes unless you are looking at the tab that asks, also while the panel is open in another window.

## 0.2.3

- **Security:** in Chromium, a screenshot taken in the moment you switched tabs could show the tab you went to. Such a picture is now thrown away and the agent told to try again, and pictures of one window are taken one at a time.
- Switching tabs during a screenshot no longer puts you back where you were.
- A screenshot you stop while it waits its turn no longer brings its tab to the front afterwards.

## 0.2.2

- **Helm no longer pulls you back to its tab.** In demo mode, or with "Follow the agent" on, every step brought the agent's tab to the front, also right after you had left it. Now you stay where you go, until you look at an agent's tab again. The same holds when an agent asks to focus a tab, and when a page it works on opens a new one. A screenshot in Chromium puts your tab back when it is taken. Two agents at work no longer take turns in front.
- **Fewer tabs.** An agent that opens an address one of its tabs already shows gets that tab back, with only what changed on it (`new: true` opens a second one). Tabs of an agent that ended close after 5 unused minutes instead of 30.
- **Chats and other live apps are there when they open.** Discord and apps like it get their content over a socket, which Helm did not count as loading, so the first snapshot came back half empty.
- **Shorter snapshots and text.** A row or heading that only wraps a button or link of the same name is no longer listed as well, and `browser_read` keeps "ann - 21:13" on one line.
- `browser_scroll` takes a CSS selector as `container`.

## 0.2.1

- **Security:** a token typed into Settings is proved to the bridge like the build's own secret, and no longer sent. If you use `HELM_TOKEN`, restart your agent once after this update.
- On a read-only site the agent can no longer grant it browser permissions or change how its dialogs are answered.

## 0.2.0: speed, modes and site memory

### Added

- **Waiting for the change you mean.** Actions take `until: "Order placed"` and answer when it shows up. `browser_wait_for` takes several outcomes at once (`any`), any change in one part of the page (`change` with `within`), and a control that must become usable (`label`). The page itself reports the change, so the answer comes at once, in background tabs, across page loads and in frames, and it includes the part of the page where it happened. An error the page announces meanwhile ends the wait.
- **`browser_fill`** sets all the fields of a form in one call, text, dropdowns, checkboxes, sliders and secrets, and can submit it.
- **Targets that are not guessed.** `near` picks one of several elements that share a name by text from its row or card; snapshots show that text as `in="..."`. "Delete" with three matches is refused with the choices instead of clicking the first. Labels are also found inside frames, and an action gives a target that is still being drawn a moment to appear.
- **A site map worth opening.** Helm also learns a site's menu and the names of its form fields. `browser_memory` can `go` to a remembered page in one call and `find` something in everything remembered. Steps that are gone are forgotten, and hints name the control they mean. Inspect → Map shows the pages as a tree with the current one marked, and you can search it, open pages, add notes and remove what is wrong.
- **Flows:** run one for a list of values (`each`), steps that may be missing (`skip: "always"`), steps in tabs a flow opened, values asked for in the panel, undo while recording, and renaming, removing or relaxing steps of a saved flow.
- **Updates by themselves.** On by default: Helm looks every few hours, and installs and loads a new version when nobody is using it. Running bridges replace themselves with the new build without the agent losing its connection, so there is no reload and no restart (on Windows the bridge changes with the next session). Settings → Updates can only tell you, or never look. If updates were off, which used to be the default, they are switched to automatic once.
- **Pairing without a step.** The build gives the bridge and the extension a shared secret, so a program of another user account can no longer pose as the extension. Firefox builds made on your computer need no `HELM_FIREFOX` any more.
- **Read-only sites.** On sites you list, the agent can look and not change anything.
- **"This site for 1 hour"** when an agent asks for one of your tabs, listed and revocable in Settings.
- **Flows read values from the page.** `browser_read {selector, as: "order"}` keeps a value under a name, and saved flows use the new one on every run.
- **Progress.** Clients that ask for it hear what a long call is doing, for example that it waits for your answer.
- **Updates in one click.** The panel says when a newer Helm is out or a newer build is on disk. **Update**, or `browser_update {action:"install"}`, pulls, builds and reloads; a failed update puts the old version back. Tabs, watches and a recording survive the reload.
- **Firefox** 140 and newer. Everything except deep mode works, and tools that need it say so at once. `npm run quickstart -- --browser firefox` sets it up; the bridge accepts Firefox only when told to (`HELM_FIREFOX=1`). Full-page and background-tab screenshots need no debugger there. `npm run e2e:firefox` runs the end-to-end suite in Firefox. See `docs/FIREFOX.md`.
- **Tabs that look after themselves.** Each agent gets its own tab group, or all agents one window of their own behind yours. Tabs an agent leaves unused close after 30 minutes and yours are given back; pinned, playing and watched tabs stay, and so does the one in front of you. `browser_tab_close` can end a whole task: `{all:true, keep:[...]}` closes the agent's tabs, gives back yours and leaves the result open. The panel's Tabs view lists tabs by agent, keeps one open with a pin, and reopens closed ones.
- **Settings for tabs and files.** Where agent tabs open, how they are grouped, when they close, how many one agent may have, and ask, allow or never for taking over your tabs, closing them, downloads and uploads. Files can go to a folder of their own.
- **Files the agent saved** are listed in the Tabs view with progress, cancel and "Show in folder". A click that downloads something names the file in its result, and `browser_download {action:"cancel"}` stops one.
- **Uploads work the way pages do them.** `browser_upload` takes the page's own upload button, a hidden or freshly made file field, a label or a drop area, and a click that would open a file chooser says so. `~/` paths work, and office and media files get their type.
- **New tabs and copies that a click asks for.** Browsers refuse `window.open`, `target="_blank"` links and "Copy" buttons after a click that is not a real one, so these failed without a word. Helm now does what the click would have done: the tab opens in the background, belongs to the agent and is named in the result with its id, and the copied text is written and quoted. Only while an action on that tab runs, one tab per action, web addresses only.
- **Pages that do not load say why** (`NAVIGATION_FAILED`: refused, no such server, certificate, port), and pages that come with an HTTP error say its status. An address that is a download says so instead of leaving an empty tab.
- **More fields.** `browser_type` sets color and range inputs, and date, time, month and week inputs at any pace.
- **Frames without an address** (`srcdoc`, sandboxed, blank) are in snapshots, with refs that work.
- **Firefox:** JSON files are read although Firefox shows them in a viewer of its own, and **Settings → Scripts on strict pages** lets `browser_eval` run on sites whose security policy forbids it.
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

- **Actions answer as soon as the page is done.** Helm used to watch every page for 200 ms after each action. It now counts what an action sets off (timers, requests, frames, messages to sockets and workers) and returns after 60 ms of quiet when nothing is left, or 120 ms where something could be missing from the count. An action no longer waits for requests the page was making anyway, nor longer than 1.2 s for a page that never stops moving.
- **Pages open without waiting for their pictures.** A page counts as loaded when its scripts and styles are there, including the parts it imports afterwards. A page that waits for a stalled picture opens in about 0.6 s instead of 2. Screenshots give a fresh page's pictures a moment.
- **Background tabs draw like visible ones while an agent acts.** Browsers stop animation frames and slow timers in hidden tabs, so sites that change pages without loading one could answer with the new address and the old content. Helm keeps a hidden page's frames and short timers running for a few seconds after an action, and waits for the script of the view a click opened. A page that takes over a link gets a moment to begin going there.
- **Labels find the control you mean.** `label: "Issues"` picks "Issues 330" over a link that says "report issues here": exact names first, then names with a count, whole words, and parts of words last. When several elements answer equally well the result says so.
- **A tool list 18% smaller**, so every agent session starts with less to read, and error hints that say what to do: a refusal no longer always says the user declined, and a selector that matches nothing no longer talks about refs.
- Settings and recent screenshots are written to storage only when they changed.
- **About three times faster in background tabs.** Helm no longer sleeps on the page's throttled timers: waits in hidden tabs are timed by the extension, and "settled" now means the page has no pending short timer or request rather than a fixed delay. A click in a background tab went from about 0.9 s to about 0.2 s.
- **Long pages are read much faster.** Controls are found by the browser's selector engine instead of a walk over every element. On a page of 12,000 rows, measured on one machine: a snapshot went from about 930 ms to 60 ms in Firefox and from 340 ms to 65 ms in Brave, `browser_find` from 835 ms to 130 ms and from 415 ms to 125 ms, and a click by label from 1.5 s to 0.35 s and from 0.6 s to 0.33 s.
- **A stalled file no longer holds up a page.** A page counts as loaded two seconds after its document was parsed, even if an image or tracker never comes. Opening such a page took 20 seconds and every action on it up to 3 more; now about 2 seconds, and actions run at full speed.
- Back and forward no longer wait about a second for timers that ran long ago, and opening a page now waits for a script-drawn page to fill in.
- Scrolling an element into view waits for the scroll to finish before acting, so clicks land where the indicator points.
- MCP instructions, the agent skill and the docs no longer assume OpenCode.
- **One policy for page access.** Grant, lease, sensitive-site approval, scripts and pictures on a page holding a secret, and deep mode are decided by one pure function (`policy/rules.ts`) at three moments of every call, from capabilities the tools declare. Cookies and watches use it too.
- **Page state follows the page.** Whether a secret was typed into a page is kept per document (Chrome's document id), not per tab, so back/forward and new pages need no URL guessing.
- **Result stages in a fixed order.** Stages that add text run before the secret scrub and stages that shorten text after it. Text files a tool returns, such as a HAR export, are scrubbed too.
- **Secrets and peers, tightened.** A secret is not typed into a tab where agent code ran earlier. Secrets need at least 4 characters, so every one can be scrubbed. A plain site covers itself and its `www.` form, subdomains need `*.example.com`, and shared endings such as `co.uk` or `github.io` are refused. Peer bridges now prove the shared token to each other with an HMAC challenge in both directions, so the token never goes on the wire and a peer never trusts a process that merely holds the port.

### Fixed

- **"Ask before risky clicks" could be bypassed.** It now covers everything that presses a button: clicks by label, by position and inside frames, the icon or text in a button, plain boxes that react to clicks, Enter and Space however they are written, forms sent from a field, uploads, choices in custom menus, real clicks and keys in deep mode, and scripts that look like they click. What is there is looked at again right before each press, and a yes counts for that very button with that name only: when the page changes it meanwhile, nothing is pressed. Enter and Space are pressed once per call while the question is on, raw input through `browser_cdp` is refused, and a click by position on a frame is always asked about, because Helm cannot see from outside what is there. It is a guardrail: a script can still hide a click.
- **The question knew only English.** "Payer", "Supprimer", "Pagar", "Löschen", "Elimina" or "حذف" are asked about too: French, Arabic, Spanish, Portuguese, German and Italian.
- **The upload question names the site the file goes to**, also when that is a frame from another site.
- **A window opened on a file obeys the download rule.** With downloads set to never it was saved.
- **A yes for a sensitive page no longer covers the cookies of another sensitive site** asked for at the same moment. Each gets its own question.
- **A page that could not be opened left your own downloads from that site counted as the agent's**, so the download rule could cancel them.
- **Watches belong to the agent that started them.** Waiting or stopping without an id read or ended the watches of every agent. Naming another agent's watch by its id is refused too. The bridge now tells Helm which sessions are there, so an agent that was restarted finds what it left, and one that runs next to another does not. News that comes with a page reload is reported too.
- **Waits** know errors in French, Spanish, German, Arabic and more, no longer see "error" inside longer words, accept any of several controls with the same name, keep to the part of the page they were given, and count that part going away as a change.
- **Typing in the same field of two tabs kept one step** in a recorded flow, and a flow's other tabs could be closed as unused.
- **A click that copies a link and opens a tab** did only the first.
- **`npm run update` said "up to date"** on a branch that has nowhere to update from.
- **Chat.** Starting a new chat during a reply brought the old one back, a forgotten key worked until the panel closed, a reply was lost when you looked at another view, and an empty reply made every later message fail.
- After you took over, the note that the page may have changed was missing on tabs of sites you allowed.
- **Flows did the wrong thing.** A step on the third "Delete" was replayed on the first one; steps on buttons without a name or in a frame were lost or failed; long names were never found again; a flow run from the panel on your own tab was always refused; a corrected password step was stored in clear text. Your own recordings doubled clicks on labels and the submit after Enter, and missed rich-text editors, shadow DOM, frames and file fields.
- Watched background tabs keep their own polling on time. Browsers slow it down to once a minute.
- A build replaces the extension folder only when it is complete, so a failed one no longer leaves the browser without an extension.
- Settings, Tabs, Inspect, approvals and the first-run page are translated too; they were English in every language.
- An extension reload no longer leaves watches listed but deaf, and a redrawn list no longer lets an old ref act on another row's button of the same name.
- Values given to a flow, and text typed by a call that failed, are masked in Activity.
- The panel in Arabic showed English text with its punctuation on the wrong side, and settings squeezed their text in narrow panels.
- A click that starts a download names the file however fast the click was.
- **Uploads that went nowhere were reported as done.** An upload to a button was treated as a drop the page never saw. It now fails when the page took nothing. Drops in Firefox reached the page without their files.
- **`browser_download` wait missed files that were already done** and waited a minute for the next one. In Chromium a page's second download never started, because the browser asks about it on a tab nobody looks at.
- **Files could get past the download rule** when they came from a frame, from a "your download starts in a moment" page, from a converter after an upload, or from a server that took more than ten seconds. They are matched to the agent's action now, for as long as its request or its wait is open.
- **An agent could take, close or give away another agent's tab**, and in Firefox cancel a download of the user's after waiting for it.
- **The limit on tabs did not hold** for tabs opened at the same moment, new windows and duplicated tabs.
- **"Keep open" did not hold** when the agent closed all its tabs. A pinned tab is left to the user, and closing it takes their yes.
- **A tab taken back from the agent** stayed in its group with the debugger attached.
- **Stop left a question about a file open**, and a restart of the extension's worker left the file waiting for good.
- **A name given to a saved file was lost in Chromium** when a folder is set and the address has a space in it or is saved twice at once. A full path as the folder is refused instead of being cut down to a wrong one.
- **`browser_find` did not look into frames** and said the text was not there.
- **A new tab could open inside a pop-up window** in Firefox.
- **Trusted clicks, hovers and drags took 5 seconds or more in a background tab.** Chromium holds mouse moves back while a tab is not on screen, and Helm waited for each one. A click no longer waits, and a hover or drag wakes the tab just for its duration.
- **A call without a tab went to another agent's tab** when that one was used last. It goes to the agent's own.
- **An agent could close a tab you opened** without asking. It asks now.
- **A date in the wrong form was reported as typed** while the browser had emptied the field. It is refused before the field is touched, with the form it takes, and a page that keeps something else than what was typed is reported.
- **What pages see of typing.** Key events carry `keyCode` and `which`, rich editors in Chromium get `beforeinput` (and may cancel it), and focus and scroll events reach pages in background tabs, so lists that draw on scroll and menus that open on focus work there.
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
