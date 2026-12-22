# Decisions

Short records of the calls made while building Helm. The design document is in `docs/superpowers/specs/2026-12-08-helm-browser-control-design.md`; where this file and that one differ, this file reflects what shipped.

## D1 - Extension + local bridge + MCP, not native messaging or CDP-only

**Chosen:** OpenCode spawns `helm-bridge` as a local MCP stdio server; the extension connects to it over a loopback WebSocket.

**Why:** agent-agnostic, no API keys, no manifest installation per browser profile, screenshots larger than native messaging's 1 MB cap, and an obvious place for timeouts, peer sharing, and origin checks.

**Rejected:** native messaging (install fragility, message cap), raw CDP/Playwright (no cockpit, no real profile), extension-hosted LLM (duplicate agent loop, keys in the browser).

## D2 - DOM-first interaction, CDP only as deep mode

**Chosen:** synthetic pointer/keyboard events + native value setters for normal actions; `chrome.debugger` per tab for trusted input, network bodies, interception, full-page screenshots, PDF, uploads, emulation, and raw CDP.

**Why:** most sites work without attaching the debugger; no permanent automation banner; much faster actions. Deep mode is opt-in because the banner is alarming and DevTools conflicts are real.

**Deviation:** the design suggested `debugger` as an optional permission. Chrome/Brave only exposes the warning at install and the API is only used on demand; the manifest declares it, and Helm still asks per tab before attaching.

## D3 - Stable refs, snapshots after every action

**Chosen:** `e1…eN` refs stored as `data-helm-ref`, reused until navigation; every action waits for DOM quiet or navigation and returns a compact snapshot unless `snapshot:false`.

**Why:** refs are robust to selector churn and readable for LLMs; post-action snapshots remove a round trip from the agent loop. The 400-element cap and 80-char names keep tokens bounded while `browser_read` handles long text.

## D4 - Agent-owned tabs are autonomous; your tabs need one click

**Chosen:** tabs opened by Helm join a Helm tab group and are auto-granted. Existing tabs require `browser_tab_claim`; decisions are *once*, *always this origin*, or *deny*. Claims block up to 120 s and appear in the panel and on the page.

**Why:** this is the main UX difference from Claude in Chrome - no permission prompt per action, but no silent takeover of the user's tabs. A single click is the smallest safe friction.

## D5 - Sensitive sites and risky actions are guardrails, not gates

**Chosen:** a default sensitive list (PayPal, banks, password managers, Google account) forces one extra approval per tab even in Helm tabs. Optional risky-text confirmation (Pay/Buy/Transfer/Delete) is off by default. When it is on, what cannot be looked at (a point on a frame, a script that seems to click) is asked about too, and what is there is checked again at the moment of each press. A script written to hide a click still gets through; Helm guard looks at scripts. Site grants are per origin, persisted, revocable.

**Why:** the user asked for speed. Banking and password managers are where a mistake is expensive; shopping is not. The list is editable.

## D6 - Stop is enforced in the extension, and takeover is a first-class state

**Chosen:** pause aborts all in-flight calls with `PAUSED`, persists in `chrome.storage.local`, and is reachable from the panel header, the page pill, and `Alt+Shift+P`. Takeover pauses the agent, lets the user act, and hands back with a fresh-snapshot note.

**Why:** stopping must not depend on the bridge or the agent cooperating. The browser is where the action happens, so the browser enforces it.

## D7 - Per-tab queues, short leases, and one tab per flow

**Chosen:** actions on a tab are serialized with a promise chain; a 30 s lease marks the session driving a tab; another session gets `TAB_BUSY`.

**Why:** MCP clients can issue parallel calls, and browser state is not thread-safe. Different tabs remain parallel for speed.

## D8 - One active extension, peer bridges, no browser fight

**Chosen:** the bridge accepts one extension connection at a time. Additional OpenCode sessions start as peers and relay through the primary. A second browser/profile yields with a message instead of kicking the first; **Reconnect** takes over deliberately.

**Why:** two profiles silently stealing the link caused confusing failures. Yielding is predictable; peers keep multiple sessions useful without multiple browser connections.

## D9 - Origin pinning instead of pairing codes

**Chosen:** the manifest embeds a public `key`, fixing the extension ID; the bridge only accepts `chrome-extension://<pinned-id>` origins, binds `127.0.0.1`, and has no pairing step.

**Why:** zero-friction onboarding, and a web page cannot forge the extension origin. Local processes running as the user are trusted by the threat model. The bridge also supports an optional `HELM_TOKEN` for the socket; the panel does not expose a token field yet, so the default path is origin pinning.

**Known gap:** only browsers enforce Origin, so another user account on the same computer can forge it. D55 closes it.

## D10 - OpenCode V2 config shape, 180 s timeout, safe JSONC edits

**Chosen:** `mcp.servers.helm` for V2, with a legacy `mcp.helm` fallback. `npm run setup` uses `jsonc-parser` edits, preserves comments/formatting, writes a `.bak-helm-<timestamp>` backup, refuses edits that change anything except the Helm entry, and is idempotent.

**Why:** the user's live config is JSONC with comments and secrets references. The OpenCode default MCP timeout of 5 s is shorter than a claim (120 s) or a long wait; the entry sets `timeout: 180000`.

## D11 - Files are written only to paths the call requested

**Chosen:** the bridge writes files returned by the extension only if the exact absolute path appears in the call's arguments (screenshot, PDF, HAR exports); uploads are read from absolute paths, capped at 50 MB.

**Why:** a compromised or buggy extension response must not be able to choose an arbitrary write target (e.g. shell startup files). Paths the user/agent asked for are the only legitimate targets. Downloads use Chrome's normal download flow.

## D12 - Cookie scope is the granted tabs, never a parent domain

**Chosen:** `browser_cookies` may name a host Helm has a granted tab on, or a subdomain of it; it can never widen to a parent (`a.github.io` does not unlock `*.github.io` or `*.io`). Results are filtered to cookies a scoped host would actually receive. Sensitive hosts get the same approval as acting on the page.

**Why:** cookies bypass tabs and are the most sensitive browser data. This keeps the tool useful for CTF/lab work without turning it into a global cookie jar.

## D13 - Restored tabs require a claim

**Chosen:** tabs reopened through `browser_tab_restore` (or session restore) are treated like the user's tabs, not auto-granted.

**Why:** a restored tab is not a tab the agent just opened, even if the original was Helm-owned. Consent should follow the current tab, not stale history.

## D14 - Bridge exits when its parent dies

**Chosen:** the bridge watches `process.ppid`, closes on stdin/stdio shutdown, and exits after a short timeout if the socket is stuck.

**Why:** OpenCode can die without closing stdio; a stale bridge held the port and spun at 100% CPU, blocking the next session. Parent-death detection makes restart clean.

## D15 - Headless-first E2E with a real browser

**Chosen:** Node harness launches Brave/Chromium with the unpacked extension, a fixture server, and an MCP stdio client; headless new by default, `HELM_E2E_HEADFUL=1` fallback. The browser runs in its own process group and profiles are removed.

**Why:** extension behavior (MV3 lifecycle, side panel, debugger, content scripts) cannot be tested in jsdom. The harness covers 35 scenarios, including deep mode and peer sessions. Process-group cleanup fixed leftover browser processes.

## D16 - Screenshots on demand, viewport by default

**Chosen:** screenshots are explicit tools, not part of every step. Viewport capture uses `captureVisibleTab`; full-page, element, clipped, and annotated captures require deep mode. The panel keeps the last 12 shots in session memory.

**Why:** per-step screenshots are slow and token-expensive. Annotated screenshots with ref badges are available when visual reasoning matters.

## D17 - Activity is visible but bounded

**Chosen:** last 300 entries in `chrome.storage.session`, panel renders 200, results truncated, JSON/Markdown export, clear button. Page content is marked untrusted in every snapshot.

**Why:** enough for an audit trail without unbounded memory or disk. Session storage clears on browser exit; site grants and settings persist locally.

## D18 - No built-in chat, no cloud, no telemetry

*Partly superseded by D37: the panel now has an optional assistant the user configures. The rest stands.*

**Chosen:** OpenCode is the only brain. Helm ships no model, keys, analytics, remote config, or update service.

**Why:** the user explicitly wanted the OpenCode agent to drive; a second agent loop would duplicate work and add a data path. Local-only is also the security story.

## D19 - Build tooling: esbuild for workers, Vite for the panel

**Chosen:** esbuild builds the MV3 service worker (ESM), content script (IIFE), and offscreen document; Vite + React builds the side panel. The manifest is generated from code so the pinned key and version stay in sync.

**Why:** content scripts cannot use ESM imports, and the panel benefits from React/Tailwind HMR. The split keeps both simple; no extension framework magic.

## D20 - Chromium only for v1 (superseded by D44)

**Chosen:** MV3, `chrome.*`, Brave/Chrome/Edge. No Firefox build.

**Why:** the user's browser is Brave and the extension relies on `chrome.debugger`, `tabGroups`, `sidePanel`, and offscreen documents. A WebExtensions port is possible later but not promised.

## D21 - Tier 3 is deferred, not forgotten

**Chosen:** screencast recording, performance traces, WebAuthn virtual authenticator, print preview, a download shelf in the panel, and scheduled/queued tasks are not in v0.1. They are listed in `docs/ROADMAP.md` with rough scope.

**Why:** Tiers 1–2 needed to be stable and verified first. `browser_cdp` already covers most one-off advanced needs (Performance, Tracing, WebAuthn) for an agent that knows the protocol.

## D22 - The executor is a pipeline, and every call is recorded first

**Chosen:** `execute` runs fixed stages (record, resolve, validate, guard, queue, preflight, run, finalize), and the Activity entry is created before anything can reject the call.

**Why:** the rule "every tool call is visible in Activity" used to hold only for calls that got past validation; unknown tools, bad arguments and calls refused while paused were invisible. Named stages also make each rule (grant, lease, sensitive site, deep mode) testable on its own and re-checkable inside the tab's turn, where the state may have changed while the call was queued.

## D23 - Cancellation reaches the work, through a per-tab lane

**Chosen:** each call has an `AbortSignal`. The call holding a tab's queue also holds that tab's cancellation lane, which page messages, load waits, sleeps and trusted input consult; the page is told to abort paced work; a handler that ignores the signal frees the tab after a 2 s grace.

**Why:** Stop used to change only what was reported: the handler kept typing or waiting and held the tab's queue, queued calls still ran after Stop, and batches kept executing after a cancel. Threading a signal parameter through every helper would have touched most of the codebase; the lane works because calls on one tab are already serialized.

**Rejected:** releasing the tab immediately on abort (two calls could drive one tab at once).

## D24 - Typed registries instead of switch statements

**Chosen:** tools, content ops and panel commands are each one object typed against the full set of names (`Registry`, `ContentOps`, `PanelResponses`). A tool's spec carries its own Activity wording and redaction.

**Why:** the Activity wording lived in three switches keyed by tool name that had drifted (several tools had no past tense), and a missing handler or a mistyped op result only showed at runtime. With complete types the compiler finds them, and typing content results end to end immediately exposed results declared as `Record<string, unknown>`.

## D25 - Security tightening during the quality pass

**Chosen:** peer tokens are trusted only from private, user-owned files; `browser_cdp` is an allowlist of page-scoped domains; "always" grants are http(s) only and bound to the site the user saw; deep-mode "always" is per site; checkpoint restore follows the cookie scope; page dialogs are answered only while the agent acts; approval cards arm only when visible and unobscured; the E2E test hook exists only in the test build.

**Why:** each closed a path around the consent model found while auditing (a planted token file, origin-taking CDP domains, an approval outliving a navigation, `file:` sharing one origin, a clickable card under a page overlay, the test hook in production). None changes the normal flow for a user who answers prompts as intended.

## D26 - Results carry the change, not the page

**Chosen:** after an action the agent gets the difference against the last whole snapshot it was given for that tab (added, removed and changed elements). It gets a whole snapshot instead when the URL changed, when it has no earlier snapshot, or when more than 60% of the page changed. `snapshot: "full"` forces the whole snapshot.

**Why:** refs are stable (D3), so resending 100 unchanged elements after ticking a checkbox costs tokens and attention and teaches the agent nothing. The baseline is kept per agent session and only replaced by a whole interactive snapshot that was returned to that session. A scoped `browser_snapshot`, a snapshot taken for the panel or for an annotated screenshot, or another session's snapshot never becomes the baseline, so a diff is always against something this agent has read; a new session gets the whole page first.

## D27 - Helm keeps its own time, and waits for the page's pending work

**Chosen:** content-script waits in a hidden tab are timed by the service worker (`helmTick`). "Settled" means the DOM has been quiet for 200 ms, the document is loaded, and the page has no short timer or request pending. The page hook counts timers of 400 ms or less (chain depth 2) and requests younger than 2.5 s; every wait has a cap. Pending timers hold a call for at most 1 s after the DOM went quiet, and a counted timer is forgotten once it is 1.5 s overdue, so an async polling loop or an id cancelled in an unusual way cannot make every action slow.

**Why:** browsers run timers in background tabs about once a second, and agent tabs are background tabs by default, so every fixed sleep cost a second: a click took about 0.9 s. Timing from the worker removes that, but then Helm outruns the page's own throttled timers (a router that renders in a `setTimeout` had not rendered yet when the snapshot was taken). Asking the page what it still has pending is both faster and more correct than a longer fixed delay. Long timers and long-polling requests are ignored so an analytics beacon or a websocket fallback cannot hold a call.

## D28 - Two modes, fast and demo, instead of separate pointer and pace settings

**Chosen:** one setting. Fast never waits on presentation: the target gets a ring and label and the action runs. Demo brings the tab forward, moves a cursor to each target on an eased, slightly bowed path with a dwell and a press, types key by key, and scrolls smoothly. Demo animates only in a visible tab without reduced motion.

**Why:** the old pair (a click indicator on or off, input pace fast or natural) described mechanisms, not what the user wants: either "get it done" or "show me". The old cursor also teleported on throttled timers and its motion was a CSS transition that the action did not wait for, so the click often landed before the cursor did. The glide is driven by `requestAnimationFrame` and awaited, with a timer backstop so a stalled frame loop cannot hang a call.

## D29 - Site memory is a graph of pages and working actions

**Chosen:** per origin, a bounded graph: nodes are pages (path with ids generalized, query dropped, hash routes kept), edges are actions that worked (act, role, name) with the page they led to and a use count, plus short agent-written notes. It is recalled automatically, once per page per tab, as a quoted hint block, and on request through `browser_memory` (show, route, note, forget). Limits: 80 pages a site, 16 steps and 8 notes a page, 150 sites; least recently used entries go first.

**Why a graph and not a decision tree:** sites are not trees. The same page is reached many ways, and a tree would store one copy per path and never merge what it learns. With a graph, "how do I get to billing" is a shortest-path query, and each visit strengthens the same nodes.

**Why names and not refs or selectors:** refs die with the document and selectors rot with every deploy. Role and accessible name survive both, and the `label` target already resolves them.

**Limits kept on purpose:** typed text is never stored (a memory of what you typed is a credential store). Nothing is recorded for sensitive sites, private windows, or non-http(s) pages. Memory is advice: the snapshot stays the truth, and a remembered step that no longer exists fails like any missing label, with the closest labels suggested. It is not replayed automatically, because a blind replay of a remembered click is exactly the hidden automation path the project rules out.

## D30 - Secrets are typed by name, bound to sites, and scrubbed on the way back

**Chosen:** the user stores a value with a name and the sites it belongs to. The agent passes the name to `browser_type`; the worker resolves it, checks the tab (and frame) against the sites, and sends the value to the page. Every result passes through one scrub in the executor.

**Why:** agents need credentials to do real work, and the alternative is the user pasting them into a chat that is logged and sent to a model. Binding to sites matters more than hiding: the realistic attack is a page instructing the agent to type the secret somewhere else. The scrub is in the executor rather than in each tool so a new tool cannot forget it. The limits (unencrypted at rest, defeatable with `browser_eval` on the allowed site) are documented instead of hidden, because a vault claim Helm cannot keep would be worse than none.

## D31 - Monitoring is a blocking wait on a page-side watcher, not a scheduler

**Chosen:** `browser_watch` installs a MutationObserver in the page that reports new lines of text; the worker queues them and a `wait` call blocks (up to 150 s) until there is something to return. No built-in scheduling, no model.

**Why:** long-running tasks failed in two ways: polling with snapshots burned tokens while nothing happened, and anything between polls was missed. A blocking wait costs nothing while idle and wakes within half a second. It fits MCP (one request, one answer) and keeps D18 (no built-in chat): the agent's own loop stays the brain. Watches are kept in session storage and listed in the panel so they are neither lost when the worker sleeps nor hidden from the user.

## D32 - Screen view is the user's setting, with three levels

**Chosen:** off (screenshots refused), on request (default), every step (a downscaled JPEG attached after actions, only when the tab is showing or in deep mode).

**Why:** vision helps some models and is wasted or unwanted on others, and a picture can show what the text snapshot redacts. The automatic level never brings a background tab forward for a capture: fast mode stays invisible, and demo mode already has the tab in front.

## D33 - Updates are checked on request and installed by a local build

**Chosen:** one GET to GitHub when the user clicks Check or the agent calls `browser_update`; `npm run update` does `git pull --ff-only`, install and build, refusing to touch local changes; `browser_update reload` reloads the extension.

**Why:** D18 says no background network traffic, and an extension that fetched and ran new code would break the "no remote code" promise. A request-only check plus a local build keeps both, and still lets the agent do the whole update for the user.

## D34 - Helm guard is local rules first, an optional model second, and the user last

**Chosen:** a pure, synchronous classifier in `packages/shared/src/guard.ts` that runs on every result (weighted injection patterns) and every call (exfiltration, scheme, script, download, credential and after-injection rules), off by default. High-risk findings become an approval card; lower ones a note. An optional reviewer model on any OpenAI-compatible endpoint is asked only about what the rules flag.

**Why:** a guard that slows every step will be turned off. Patterns are crude, but they cost microseconds and catch the common shapes, and the strongest signal is not in the text at all: it is a call that would carry a cookie from one site to another, or a risky call right after a page gave orders. A model is better at judging text, so it gets the final word on a false alarm about page text, but a model can itself be fooled by the text it reviews, so it can never allow a call the rules rate high risk. The user decides those, in the panel, like every other approval.

**Not chosen:** a model on every call (seconds per step, and a network dependency for a local tool); a trained classifier shipped in the extension (a model file in the bundle, with no clear gain over rules plus an optional model the user picks).

## D35 - Setup supports every common MCP client, and edits only Helm's entry

**Chosen:** one table in `scripts/setup.mjs` with each client's config path, key and entry shape (JSON via jsonc-parser, TOML for Codex, the CLI for Claude Code), `--client auto` as the default, and the same rules for all: change only Helm's entry, verify that nothing else changed, back up, write atomically, refuse a file that does not parse.

**Why:** Helm is a plain stdio MCP server; the only thing stopping a user of another agent was knowing where its config lives. The tests run the script in a sealed home with no agent CLIs on PATH, so no test can reach a real config.

## D36 - Flows replay by label, hand steps to whoever runs them, and learn from fixes

**Chosen:** `browser_flow` records steps (from the agent's own calls or the user's trusted input), stores them by the label the page gives each element, and replays them inside the extension through the executor, one Activity row per step. A step can be a hand-off that pauses the run for the agent or the user. A failing step pauses the run on it; a replacement step given on resume is saved into the flow. Passwords become placeholders. Helm names a site's flows on the agent's first call there and offers once, after six steps, to save repeated work.

**Why:** most browser work repeats, and each repeated step costs the agent a model round trip. A replay that needs no model is the largest saving available, and the hand-off keeps the parts that need judgment where they belong. Labels survive reloads where refs do not. Running replays through the executor keeps them visible and stoppable, with no hidden automation path.

## D37 - An optional assistant in the panel, through the same executor

**Chosen:** a Chat view that talks to a model the user configures (Claude through the official SDK, or any OpenAI-compatible server through fetch), runs its loop in the panel, and calls tools through a `chatCall` panel command that goes into the executor as the session *Assistant*. The model client is a separate chunk loaded on the first message. It gets 22 tools, not the full set.

**Why:** people without a coding agent asked to use Helm, and some tasks are too small to start one. Running the loop in the panel keeps the service worker light and ends the loop when the panel closes; routing calls through the executor means the assistant gets no path the user cannot see or stop. A smaller tool set keeps its prompts cheap and leaves out the tools with the widest reach.

## D38 - Panel languages are JSON files with English fallback

**Chosen:** `t(key)` reads from the chosen language's JSON file, loaded before the first render, with English filling any gap. A file carries its own name and direction (`_name`, `_dir`), so adding one needs no code. `scripts/i18n.mjs` creates, lists and checks them, and `npm run verify` runs the check. Spacing uses logical (start/end) classes so right-to-left works.

**Why:** a translation should be something an agent or a contributor can add in one sitting without touching components. Fallback to English means a half-done translation is still shippable; the check stops the mistakes that would break text (lost placeholders, unknown keys).

## D39 - Eco mode is a mode, not a set of switches

**Chosen:** a third mode next to Fast and Demo. It cuts action results to 2,500 characters, attaches no pictures, draws nothing on the page, stops panel animation, and asks the assistant's model for low effort.

**Why:** people on small machines or tight token budgets want one choice that means "least", not five settings to find. Making it a mode puts it where the other speed choice already is.

## D40 - One policy function decides what a call may do to a page

**Chosen:** `policy/rules.ts decide(facts)` answers allow, deny, ask or attach deep mode for every call, at three moments: when its tab is chosen, in its turn right before it runs, and on the page it ended on. Tools declare capabilities (`caps: ["script"]`, `["picture"]`) instead of checking flags; `policy/enforce.ts` gathers facts and carries out asks. Cookie access and watches use the same function.

**Why:** the rules had spread over the executor, the approvals service, the capture tools, the screen view, cookies and watches, and each security review found a path that one of them missed. One pure function can be read in a minute and tested as a table, and a new tool is covered by what it declares, not by someone remembering to add a check.

## D41 - Page state is keyed by document, not by tab

**Chosen:** whether a saved secret was typed into a page is stored against Chrome's `documentId` in `core/documents.ts`, with a synthetic id when Chrome gives none. Back/forward to the address of a secret page, and a duplicated tab, carry the mark over on purpose.

**Why:** a flag on the tab had to be cleared and restored by guessing from URLs on every navigation, and a mistake either leaked (a cleared flag on a restored form) or blocked the next page. The browser already names documents; keying by that makes "the same page" exact, and leaves only the two form-restore cases as deliberate rules.

## D42 - The secret scrub sits between two lists of result stages

**Chosen:** `executor/result.ts` runs stages that may add text, then `scrubSecrets` over the text, the summary and any text file, then stages that may only shorten text, then the optional picture (which the policy must allow).

**Why:** the scrub used to sit at one line among many in the executor; a stage added after it (a hint, a note) could put a secret back, and a cut before it could leave a fragment that no longer matched. Putting it between two lists makes the order a property of the code rather than of a comment.

## D43 - Peer bridges prove the token to each other, both ways

**Chosen:** a peer sends a nonce, the primary answers with an HMAC of it under the shared token plus a nonce of its own, and the peer answers with an HMAC of that. The role is part of the HMAC input, so one side's proof cannot be replayed as the other's. Nothing but the proof is accepted first, from either side.

**Why:** the peer used to send the token itself in a header to whatever held the port, and trusted whatever answered. A crashed primary leaves its token file behind, and any process that took the port next would have received the token and could have answered calls. A challenge in both directions costs one round trip and makes holding the port worth nothing without the file.

## D44 - Firefox is supported without deep mode, and the bridge accepts it only when told to

**Chosen:** one bundle with two manifests (`dist`, `dist-firefox`). Differences are asked by feature in `core/firefox.ts`, and a tool that needs the debugger is refused in `decide()` with `UNSUPPORTED` before anyone is asked. Screenshots use Firefox's `tabs.captureTab`. The bridge refuses Firefox origins unless started with `HELM_FIREFOX=1`; `HELM_EXTENSION_ID=<uuid>` pins one install. `/health` says whether Firefox is accepted, so the panel can tell the user what to run.

**Why:** only deep mode depends on `chrome.debugger`; the other tools work on APIs both browsers have. Two code bases would drift, and hiding the missing tools would leave the agent guessing. Firefox makes up a new origin for each install, so accepting it means trusting every extension in that Firefox; people who use only Chromium should not get that weaker check by default.

**Cost:** Firefox does not say why a message to a page failed (a missing content script and a page that left read the same) and never answers when the page went into its back/forward cache. `services/page.ts` therefore pings before each message there and gives up when the tab commits a new page.

## D45 - Helm does for a page what the browser refuses after a synthetic click

**Chosen:** when a page asks for a new tab or a clipboard write during an agent action and the browser refuses because the click was not real, the worker does it (`services/effects.ts`). The tab opens in the background and belongs to the agent; the result names it, or quotes the copied text.

**Why:** "Copy" buttons and links to a new tab are everywhere, and both failed silently: the agent was told the page did not change. Reporting the refusal would have been safer but would leave the agent stuck, and it can already open tabs and write the clipboard with its own tools. Doing the same for links in both browsers also avoids Chromium's habit of bringing the new tab to the front.

**Cost:** a page can forge the request, so the limits are those of a click (a running action on that tab, one tab, web addresses). `window.open` still returns `null` to the page, and the new tab has no opener or referrer.

## D46 - Two seconds after the document is parsed, a page counts as loaded

**Chosen:** `LOAD_GRACE_MS` ends the wait for a page whose document is there but whose files are not all in. The result says some are still loading.

**Why:** the browser's own "complete" waits for every image and tracker, and one that stalls held each call for up to its whole limit. Returning at the parse itself would hand back empty shells of pages drawn by late scripts; two seconds covers most of those, and `browser_wait_for` covers the rest.

## D47 - Agent tabs end by themselves; the user's are given back

**Chosen:** `services/agent-tabs.ts` owns a tab's life. Tabs an agent opened close after a time without use (30 minutes unless changed); tabs it was lent are released instead. A tab counts as used when a call touches it, when the user has it in front, or when something in it is running, playing, pinned or watched. Closed tabs can be reopened from the panel, and a call that still names one is told what it showed.

**Why:** agents rarely clean up, and the user should not have to. Asking the agent to close its tabs (the tool, a reminder from the sixth tab, a limit) covers the good case; the timer covers crashed and forgetful ones. The end of the MCP session was not used as the signal: people close the terminal and still want the page.

**Cost:** a page left half filled in by an agent is lost after that time. Reopen brings back the address, not always the form.

## D48 - Uploads follow the page's own button, and only say what they checked

**Chosen:** `browser_upload` finds the field the page itself would open: the target, its label or contents, a visible field next to it, else it clicks and catches the file chooser (`content/chooser.ts`). Without a field it drops, and only if the page accepts the drag. Otherwise it fails.

**Why:** almost no page shows its file field, and the old fallback reported a drop nobody received.

**Cost:** the click has whatever effect the page gives it. Submit buttons are never clicked for this.

## D49 - Repeated downloads are allowed per site while an agent acts there

**Chosen:** the `contentSettings` permission in Chromium, set for the site of a running action and removed about ten seconds after it.

**Why:** without a real click Chromium starts one download per page and asks about the next in a bubble on a background tab. Fetching files again from the extension would miss forms that post, one-time links and files the page made itself.

**Cost:** one more permission. A site the user blocked stays blocked, and nothing is set while downloads are off.

## D50 - A page is ready when its code is, not when its pictures are

**Chosen:** `CODE_GRACE_MS` (0.4 s after the document is parsed) and every script and stylesheet arrived, as seen by the document (`codeLoaded()`) and by the worker (`codeArrived()`). D46 stays as the limit for pages whose code never arrives.

**Why:** on the real sites measured, "complete" came 0.5 to 3 seconds after the page could be read and used, for pictures the agent never looks at.

**Cost:** a page that sets itself up only in its `load` event may miss a click in that gap. Screenshots wait for the pictures themselves, up to the limit of D46.

## D51 - Helm keeps the time for hidden pages while an agent acts

**Chosen:** the page hook runs animation frames, idle callbacks and timers of up to a second on ticks from the worker, in hidden tabs only, for three seconds after an agent action.

**Why:** agent tabs are hidden by default. A site that draws its next view in an animation frame never drew it, and the agent got the new address with the old page. Showing the tab would work, and take the screen from the user.

**Cost:** a page with an animation loop uses some processor time during those seconds, at about 30 frames a second. Tabs the agent may not use have no hook, and nothing runs in the others unless an agent acts there.

## D52 - A name several elements share is not enough to act on

**Chosen:** a label that matches several elements acts on the best match only when the action is harmless. For names such as "Delete" or "Pay" the call is refused with the text around each match, and `near` picks one. Flows store that text with the step.

**Why:** a flow recorded on the third row deleted the first. A wrong guess here cannot be taken back, and the refusal costs one short call.

## D53 - The page says when something changed

**Chosen:** waits run in the page on a MutationObserver, with several conditions at once, and end early on an error the page announces to screen readers (`role=alert`). The worker only starts the wait again after a navigation.

**Why:** polling from the worker was slow in background tabs and told the agent only "yes" or "timeout". Most failed waits were waits for a success message on a page that already showed the error.

**Cost:** an alert that has nothing to do with the task can end a wait. It is reported once, and the hint says to call again.

## D54 - Updates run in the bridge, on the user's clone

**Chosen:** the extension asks the bridge to run `scripts/update.mjs` in the folder the bridge was started from. The request carries no arguments: the source is the clone's own upstream, only fast-forward, and never over local changes. A failed install or build goes back to the previous commit. Looking every few hours and installing without a click is the default (D56), and a setting.

**Why:** updating took a terminal, a rebuild and a reload, so people did not. The extension still never downloads or runs new code itself.

**Cost:** an agent can start the update. It could already run the same command in a shell, and the call shows in Activity.

## D55 - The build pairs the extension with the bridge

**Chosen:** `npm run build` makes one random secret per user in the config folder and copies it into the extension's folder. `/health` hands out a nonce, the extension answers with an HMAC of it, and the bridge requires that from the moment one extension has done so. Release archives are checked not to contain it.

**Why:** it closes the gap in D9 without a step for the user. Sending the secret itself would give it to whatever listens on the port. Requiring it at once would lock out the extension that is loaded while Helm updates.

**Cost:** between an update and the first proof an unpaired extension is still accepted, and a downloaded extension needs the secret pasted once.

## D56 - Helm updates itself, and the bridge swaps itself in place

**Chosen:** updates are automatic by default. The extension looks every six hours, installs through the bridge and reloads, only while nobody uses Helm. A bridge that finds a new build of itself waits for a quiet moment and calls `process.execve`: same process id, same pipes, so the agent's session goes on. Stored settings that say "off" from when that was the default become automatic once.

**Why:** an update that needs a reload and a restart does not happen, and an old bridge next to a new extension is the most common odd failure. Proxying through a supervisor process would do the same with a second process per session.

**Limits:** Windows has no `execve`, so there a bridge changes with the next agent session. Only a new version number counts as an update. A build that does not start is not switched to, and one that does not load is tried once.

## D57 - Tools declare whether they change something

**Chosen:** a tool spec says `changes`, by default everything the catalogue does not call read-only. Read-only sites refuse those calls in `decide()`, before anybody is asked. A test pins the list of exceptions.

**Why:** a list of forbidden tools forgets the next tool; a default of "changes something" fails on the safe side.

## D58 - A flow reads values under a name

**Chosen:** `browser_read` with `as` is a step. When a flow is saved, later arguments that contain the value become `{{name}}`. The value is not stored in the flow.

**Why:** most hand-offs in real flows were "copy the number the page just made up". Replacing the text on save means the agent works as usual and does not write templates.

**Cost:** a value shorter than three characters is only replaced when it is the whole text typed, since it would match by chance.

## D59 - The tab in front is the user's choice

**Chosen:** `services/front.ts` tells the switches Helm makes from the user's. Once the user leaves an agent's tab, nothing an agent does brings a tab forward in that window, until they look at a tab an agent works in, or the agents were quiet for five minutes.

**Why:** following the agent used to mean activating its tab before each step, so a user who wanted to do something else was pulled back every few seconds. Every tool works in the background, so nothing is lost.

## D60 - One address, one tab

**Chosen:** `browser_tab_open` returns the agent's own tab when it already shows exactly that address, without loading it again. Tabs of other agents, the user's, and ones kept for the user are never taken. `new: true` asks for a second tab.

**Why:** agents open a tab as the first step of every task and do not remember the last one, so the same page piled up. A note in the result did not change that. Going back also costs fewer tokens, since only changes are reported.

## D61 - A socket's first exchange counts as loading

**Chosen:** the page hook counts a new WebSocket as pending work until 250 ms after the answer to what the page first sent, for 2.5 s at most without one. The wait after a load is extended by up to 3 s only while such a socket is open.

**Why:** chats and dashboards make no request that Helm could wait for, and look finished while they are empty. Later messages are news and hold nothing up.
