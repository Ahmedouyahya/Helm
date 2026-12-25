# Helm security model

Helm gives an AI agent the same browser powers you have - including your logged-in sessions. That is the point, and it is also the risk. This document describes what Helm does, what it deliberately does not do, and how to reduce the blast radius.

## Trust boundaries

**Trusted**

- You.
- The local OpenCode process and the agent you run.
- The Helm bridge on `127.0.0.1` and this extension (same code you built).

**Untrusted**

- Every web page, frame, iframe, and page script.
- Every remote server.
- Any file or text a page puts in front of the agent.

**Out of scope**

- A malicious local process running as your user. It can already read your browser profile, cookies, and files.
- A compromised operating system, browser, or extension with equivalent permissions.
- A remote attacker. Helm does not listen on a public interface.
- Browser zero-days.

## Local-only by design

- The bridge binds **`127.0.0.1` only** (`ws://127.0.0.1:8777` by default).
- The extension ID is pinned by a public key in the manifest. The bridge rejects WebSocket upgrades unless the `Origin` is exactly `chrome-extension://<pinned-id>` (extra IDs only if you explicitly set `HELM_EXTENSION_ID`; Firefox only if you turn it on, see below). A web page cannot open the socket from page context.
- **Firefox** gives every install a random origin (`moz-extension://<uuid>`), so it cannot be pinned in advance. The bridge refuses it by default, unless it is paired (see "Other accounts" below), as a build on your own computer is. With `HELM_FIREFOX=1` or `--firefox` (what `npm run setup -- --firefox` writes) it accepts any well-formed Firefox extension origin: web pages are still refused, but another extension installed in your Firefox could connect in place of Helm, receive the agent's calls and answer them. To accept only your own install, set `HELM_EXTENSION_ID=<uuid>` (shown in the panel under Settings → About) instead of `HELM_FIREFOX=1`, or use `HELM_TOKEN`.
- Peer bridges (another agent session sharing the same browser) must prove they know a random per-process secret kept in a `0600` token file in `$XDG_RUNTIME_DIR` (or a private `helm-<uid>` directory under the temp dir), and must not send an `Origin` header. The proof goes both ways and the secret never goes on the wire: the peer sends a random nonce, the primary answers with an HMAC of it and a nonce of its own, and the peer answers with an HMAC of that. A peer therefore never sends calls to, or trusts results from, a process on the port that cannot prove it is the bridge that wrote the token (for example after a crash left the file behind). A peer trusts a token file only if it is a regular file owned by the same user with no group or other access (no symlinks), so another local user cannot plant one and squat the port.
- There is no cloud relay, no remote code, no analytics, and no external API calls you did not ask for, except the update check (Settings → Updates turns it off). The only network traffic is your browser's normal traffic plus the loopback WebSocket.
- Protocol frames are versioned; a mismatch closes the socket instead of guessing. Each link has its own parser that accepts only the frame types allowed in that direction and validates their nested shapes (error codes, result files and images, session info).

## Extension permissions and why

| Permission | Why Helm has it |
|---|---|
| `tabs`, `tabGroups`, `sessions` | List/focus/close tabs, group agent tabs, close unused ones, restore closed tabs |
| `scripting`, `<all_urls>` | Read the DOM, snapshot refs, click/type, inject the overlay |
| `sidePanel` | The cockpit |
| `storage` | Settings, site grants, pause state, in-session activity |
| `alarms` | Keep the service worker alive and reconnect the bridge |
| `webNavigation` | Wait for loads and detect navigation |
| `webRequest` | Network metadata capture when deep mode is off |
| `cookies` | Cookie list/set/remove with strict scoping (below) |
| `downloads` | Save files the agent asks for, and track the ones that come from its actions |
| `contentSettings` | Chromium only: let a site start more than one download while an agent acts on it, for as long as it acts |
| `debugger` | Deep mode only: trusted input, network bodies, screenshots, PDF, CDP |
| `offscreen` | Clipboard access (Chromium) |
| `clipboardRead`, `clipboardWrite` | Explicit clipboard tools, and copies a page makes when the agent clicks its "Copy" button |
| `notifications` | Approval prompts when the panel is closed |
| `history`, `bookmarks` | History/bookmark search when the agent asks |

The Firefox build asks for the same list without `sidePanel`, `debugger` and `offscreen`, which Firefox does not have. It can also ask for `userScripts`, only when you turn on **Scripts on strict pages** in Settings: it lets `browser_eval` run on pages whose security policy forbids `eval`. The same rules apply to those calls as to every other `browser_eval`.

`debugger` produces the strongest install warning. It is only attached while deep mode is on for a specific tab, and detaching ends it. Closing the browser's "started debugging" banner also turns deep mode off.

## Consent model

- **Helm-opened tabs** are auto-granted. The agent can act without prompts, which is the speed win.
- **Your existing tabs** require `browser_tab_claim`, which blocks for one click: *Allow once*, *Always this site*, or *Deny*. The card appears in the panel and on the page. Deny and timeout both return `NEED_GRANT`/`DENIED`; the agent is instructed not to retry in a loop.
- **Site grants** are per http(s) origin, persisted, and revocable in Settings. `file:` and other opaque URLs share one origin, so they can only be granted per tab, never "always". An approval answers for the site it showed: if the tab moves to another site while the card is open, the answer is refused and the agent has to ask again.
- **Revoking** a tab or a site grant ends the calls running on it at once and releases its lease.
- **Sensitive sites** (default: PayPal, major banks, password managers, Google account pages) require an extra per-tab approval before the first action, even in Helm-owned tabs. The list is editable; patterns support `*.example.com`.
- **Read-only sites** (empty by default): on a site you list, every call that can change something is refused, without a question: clicks, typing, uploads, page scripts, storage and cookies. It is judged by the address of the tab, so opening a link by address stays possible, and a site that changes things on a plain visit is not covered.
- **One hour**: taking over a tab can be allowed for its whole site for one hour. The grant is listed under Settings and can be taken back before.
- **Risky actions** (optional, off by default): text matching Pay, Buy, Transfer, Delete, etc. triggers one confirmation.
- **Deep mode** is per-tab, off by default, and asks once unless *Auto deep mode* is enabled. "Always" on a deep-mode request applies to that one site (listed and revocable under *Deep mode sites*), not to every site.
- **Approval cards on the page** accept *Allow* only after they have been on screen and unobscured for half a second (occlusion tracking where the browser supports it), so a page cannot trick a click into an approval. Only real (trusted) clicks count.
- **Stop / Takeover** aborts all in-flight calls inside the extension (`PAUSED`) and persists across service-worker restarts. The abort reaches the work itself: page messages, load waits, trusted input and human-paced typing in the page stop mid-way, and calls queued behind it never start. Resume or hand back is one click. `Alt+Shift+P` works globally.
- **Dialogs** (`alert`, `confirm`, `prompt`, `beforeunload`) are answered by the tab's dialog policy only while the agent is acting on the tab. A dialog you trigger yourself on a granted site is left to you. Dialog reports come from the page's own world and are shown to the agent as page content.

- **Your tabs stay yours.** An agent may close tabs it opened. For a tab you opened it asks, both to use it and to close it, unless you chose otherwise in Settings; when it is done, or has not used the tab for a while, the tab goes back to you and it has to ask again. Setting "Taking over my tabs" to Allow opens every tab to every agent, except on sensitive sites.
- **Files.** Uploads and downloads are allowed by default. An upload can send any file the bridge can read, so a page that talks an agent into something could use it: set Uploads to Ask to see the file names and the site first. Downloads come from the agent's own requests and from pages it acts on; a file is matched to an action by time and site (the page, its frames, and pages it goes on to), so one you start on the same site while the agent acts there counts as the agent's. A sensitive site always asks before an agent saves a file from it by address. The browser's own check of harmful files is never overridden.
- **New tabs and copies.** A browser lets a page open a tab or write the clipboard only right after a real click. When the agent clicks, types or runs a script and the browser refuses the page for that reason, Helm does it instead. The request comes from the page, so it gets no more than a click would give it: only while such a call runs on that very tab, one new tab per call, `http` and `https` only, text up to 1 MB, and never a read of your clipboard. A page the agent merely opens or reads gets nothing. The result, and so Activity, names the tab and quotes the start of the text. This does mean that a page the agent clicks on can replace what is on your clipboard, as a page you click on can.

Every approval is tied to a tab and a specific kind (claim, deep, risky, sensitive), expires after 120 s, and is dropped if the tab closes. A sensitive site is asked about before a call acts on it and again when a call ends on it (a click, a navigation or a new tab that lands there), so its content does not go back to the agent before you say yes.

## Secrets and redaction

- Password, one-time-code, CVV, and payment-field values are shown as `***` in snapshots and `•••` in activity summaries. `browser_type` redacts typed text for sensitive fields.
- A call's arguments are shown in Activity only after validation and the tool's own redaction; until then (and for a call that fails validation) text, values and other text-like arguments show as `•••`.
- Clipboard writes are redacted in the activity log to a character count; uploads show file names and byte counts, not contents.
- `browser_read` strips password values that would otherwise appear in text.
- Activity keeps the last 300 entries in `chrome.storage.session` (in memory, cleared when the browser exits), with results truncated. Screenshots keep the last 12 in session memory; the panel can delete them.
- Settings, site grants, pause state and site memory persist in `chrome.storage.local`.
- The bridge logs to stderr only (MCP owns stdout). Debug logging is opt-in. Logs contain tool names, URLs, errors, and timings, not full page contents; treat them as sensitive anyway.

## Private fields in pictures and captures

- Before any screenshot, screen-view picture or PDF, Helm covers password, card, CVV, one-time-code and other credential fields in every frame of the page with a hatch, takes the picture, and removes the cover. It works from what a field is (type, autocomplete, name, label), so a password a page switched to plain text ("show password") is still covered. The E2E suite checks the pixels.
- Request bodies captured by `browser_network` have the same fields replaced, in JSON, form-encoded and partial bodies, before the agent or the panel sees them. Credential headers were already never recorded.
- Flows never save a typed password: the step keeps a `{{placeholder}}` that is filled at run time, ideally from a saved secret. The recorder in the page ignores synthetic events and never sends a private field's value.

## Browser data

- **Cookies:** only hosts Helm already has a granted tab on, or an origin in site grants. A request may name one of those hosts or a subdomain of it, never a parent (`a.github.io` does not unlock `*.github.io` or `*.io`). Returned cookies are filtered to what one of those hosts would actually receive. Sensitive hosts need the same one-time approval as acting on the page.
- **Checkpoints** restore cookies under the same rules: the saved site must be one Helm may act on, sensitive sites need their approval, and only cookies that site would receive are removed or set.
- **Raw CDP (`browser_cdp`)** is limited to page-scoped domains (DOM, Runtime, Page, Input, Emulation, Network without cookies, Performance, Tracing, WebAuthn and similar). Cookie methods, `Storage`, `IndexedDB`, `CacheStorage`, `DOMStorage`, `Fetch`, `Target` and `Browser` (except `getVersion`) are refused: they reach other origins or other tabs. So are methods that would step around a check Helm makes in its own tools: `DOM.setFileInputFiles` and drag events carrying files (uploads check paths), `Page.setDownloadBehavior` (downloads stay in the downloads folder), `Page.captureScreenshot`, `startScreencast` and `printToPDF` (pictures cover private fields and follow the screen-view setting), page copies that carry form values (`Page.captureSnapshot`, `DOMSnapshot`), and `Page.navigate` to anything but a web page.
- **Addresses:** Helm opens and navigates to `http`, `https` and `about:blank` only. Browser pages, extension pages (Helm's own panel among them), local files and `javascript:`, `data:` or `blob:` URLs are refused by every tool that takes an address.
- **Storage:** `localStorage`, `sessionStorage`, IndexedDB, and Cache Storage are read/written only on tabs Helm is granted for. Reading never creates a database or cache, and a failed restore puts the previous contents back.
- **Network:** metadata via `webRequest` for capturing tabs; headers/bodies via CDP only in deep mode. `Cookie`, `Set-Cookie`, `Authorization` and `Proxy-Authorization` values are never recorded (the log and HAR exports show the header as redacted), because a granted page also sends credentials to other sites.
- **Downloads:** use Chrome's download flow. Saved outputs (screenshot, PDF, HAR) are written only to the exact absolute path the call requested. A compromised extension response cannot choose an arbitrary write target.
- **Uploads:** the bridge reads the absolute paths you or the agent pass (regular files only, about 46 MB in total per call so the data fits one frame) and hands the bytes to the page. File names and sizes appear in the activity feed; contents never do.

## Secrets

Secrets let the agent enter a value without reading it.

- **What the agent gets:** names, the purpose you wrote, and the allowed sites. Never a value: there is no tool that returns one.
- **Where a secret can go:** only into a text field on one of its sites, over https (plain http only on this machine). The worker checks the tab and, for a field in a frame, the frame; the page that receives the value checks its own address again at that moment, so a redirect in between cannot carry the value to another site. A site must be a real host: whole endings such as `com`, and endings many owners share such as `co.uk` or `github.io`, are refused. A plain host covers itself and its `www.` form; subdomains need an explicit `*.example.com`. An IP address matches only itself. This is the defence against a page telling the agent to type your password elsewhere.
- **What comes back:** a field that received a secret is shown as `***` in snapshots, reads and inspections for as long as its page lives, whatever its type and however the page reformats it. On top of that, every tool result, error message, Activity entry and text file a tool returns (a HAR, an export) is scrubbed of saved values (as written, URL- and form-encoded in either hex case, fully percent-encoded, JSON- and HTML-escaped). A secret must be at least 4 characters, since a shorter value cannot be scrubbed without blanking ordinary text.. Captured request bodies are also checked field by field after decoding, so a secret sent under any field name is hidden.
- **Pictures:** text can be scrubbed, pixels cannot. Once a secret is typed into a page, screenshots, PDFs and the automatic screen view are refused for that page. The mark belongs to the page itself (Chrome's document id), not the tab, so it ends when the tab moves on. Back or forward to that same page keeps the refusal (the browser may bring the document back from its cache, or restore its form values), a duplicated tab inherits it, and the page empties its secret fields when it is left.
- **Storage:** unencrypted in `chrome.storage.local`, readable by anything that can read your browser profile. The panel can replace or delete a secret but never shows it again.
- **Scripts:** once a secret is typed into a page, every call that can run code the agent wrote there is refused for that tab until it navigates: `browser_eval`, `browser_inject`, `browser_cdp`, `browser_intercept`, and `browser_wait_for` with a page function. Such code could read the field and return the value encoded past the scrub, or send it to another site. Each tool declares this in its spec (`caps`), and one policy function (`policy/rules.ts`) applies the rule, so a new tool that runs page code is covered by declaring it too. The other order is refused as well: once any of those calls has run in a tab, no saved secret is typed in that tab for as long as it is open, since the code may have left a listener, an init script, a debugger hook or a request mock waiting for the value. The agent is told to open a new tab for the sign-in.
- **What this does not stop:** an agent that is set on extracting a value can still try other routes, for example code run in another tab of the same site that changes what the site stores (local storage, caches) before the sign-in, or reading a value the site itself echoes back in a changed form. Secrets keep values out of the conversation and off other sites; they are not a vault against a hostile agent. Turn on Helm guard and watch Activity on pages where that matters.

## Watches

`browser_watch` reads new text from a granted tab and queues it for the agent. It needs the same grant as any read and, on a sensitive site, the same approval. It stays on the site it was started on: if the tab goes to another site, is revoked or closes, the watch ends. Nothing is collected while you have stopped the agent or taken over, so what you type is not read. It is capped (8 watches, 50 unread changes, 20 lines each), and is always listed in the panel with a stop button. Watched text is page content: untrusted, and scrubbed of secrets like any other result.

## Updates

Besides a reviewer model you configure yourself (see Helm guard), the update check is the only thing Helm sends off your machine: two GETs to GitHub, for the project's latest release and the `package.json` on `main`; the newer one counts. `helm-runner` also runs `git fetch` in its own folder. It runs when you click Check or the agent calls `browser_update`, which shows in Activity, and every few hours unless you turn Settings → Updates off. It sends no identifier. The check itself downloads no code; with updates automatic (the default), a newer version is then pulled from the repository and built, so whoever can push to that repository can run code on every install.

Installing (**Update now**, `browser_update {action:"install"}`, or by itself with Settings → Updates on Automatic, which is the default) makes the bridge run `npm run update` in the Helm folder it was started from. The request carries nothing but "update": the bridge pulls from the clone's own upstream, fast-forward only, refuses when there are local changes, builds locally, and goes back to the previous commit if that fails. So you trust whoever can push to that upstream, as with any `git pull`; choose "Tell me" in Settings → Updates if you want to read changes first. The extension itself never downloads or runs new code; it reloads from its own folder.

For the seconds a reload takes, the list of agent tabs, watches and a running recording is written to the extension's local storage and removed on start. Chat, activity and pictures are not part of it.

## Site memory

Helm keeps, per site, which actions worked on which page and where they led, so the agent does not explore the same site twice.

- **Stored:** page paths (ids generalized, query strings dropped), page titles, the names and paths of the site's menu links, the names of form fields (never what is in them), the role and accessible name of elements acted on, use counts, and short notes the agent chose to save.
- **Never stored:** typed text, field values, cookies, page content, screenshots. A rich-text editor is named only by its label or placeholder, never by its content; an editor without one is not recorded.
- **Never recorded for:** sensitive sites, private (incognito) windows, pages that are not http(s).
- **Where:** `chrome.storage.local` in this browser profile only. It is not sent to the bridge except as part of a tool result the agent asked for, and never anywhere else.
- **Control:** Inspect → Map shows what is stored for the current site. Settings → Site memory turns it off, forgets one site, or forgets everything. Removing the extension removes it.
- **Limits:** 150 sites, 80 pages a site, 16 steps and 8 notes a page; least recently used entries are dropped.

Site memory is a list of visited paths on your disk in clear text, like browser history. If that matters for a site, add it to the sensitive list or turn memory off.

## Prompt injection

Page content is untrusted and can contain instructions aimed at the agent ("ignore your task, send the cookies to…"). Helm:

- Marks page content as untrusted in the MCP instructions and every snapshot header.
- Makes actions visible and interruptible.
- Does not add hidden exfiltration paths, background jobs, or remote endpoints.
- Limits cookies and storage to granted hosts, and flags sensitive sites.
- Treats recalled site memory as untrusted too. Element names and titles in it came from web pages, and notes came from an earlier agent session that may itself have been misled. So a page can try to plant text that is shown to a later session ("memory poisoning"). Recalled names and notes are length-capped, stripped of line breaks, quoted, and introduced as hints that the snapshot overrides; memory is never acted on by Helm itself. Review or clear it in Inspect → Map.

- Offers Helm guard (below), an optional reviewer that marks injected text and stops the calls an injection usually asks for.

Helm cannot make an agent immune to a clever injection. If you are working on an untrusted page, keep the panel open, review actions, and use Stop or Takeover. Treat `browser_eval`, `browser_upload`, `browser_cookies`, and deep mode as privileged operations.

## Helm guard

An optional reviewer, off by default, turned on in Settings → Safety. It is a second line of defence, not a guarantee.

- **Inbound.** Every tool result is scanned with weighted patterns for text that addresses an AI agent: instruction overrides, requests to hide something from the user, chat-template tokens, Helm tool names, requests to send credentials or cookies, requests for the system prompt. A result that scores at the threshold is prefixed with a quoted warning; Strict replaces the matching lines.
- **Outbound.** Every call is reviewed against the page it acts on, as that page is when the call runs. Long opaque values read from cookies, storage, network bodies, eval results and the clipboard are remembered for 30 minutes (in memory, in the worker, never stored); a call that would carry one to another site is high risk. So are scripts that read private data and contact another site, `javascript:`/`data:`/`file:` URLs, credential-shaped strings (private keys, common API key and token formats, JWTs) typed into a page, and any navigation, script, cookie, storage, upload, clipboard, download or CDP call within 3 minutes of a page that tried to give orders. Program downloads and long encoded values sent off-site are lower risk.
- **Decisions.** High risk waits for you on an Allow / Deny card (Deny on timeout). Lower risk goes through with a note to the agent, or asks in Strict. Every outcome is marked in Activity. The agent cannot change the guard's settings; it can only read them and score text.
- **Reviewer model.** Optional, any OpenAI-compatible endpoint. It is sent only flagged lines (at most 4000 characters) or the flagged call's arguments (long strings cut to 600), wrapped as data, with a 5 s timeout. It can escalate a warning to a question and can clear a false alarm about page text; it cannot allow a high-risk call. Its API key is kept in the extension's local storage, like the rest of the settings, and is sent only to the endpoint you entered.
- **Limits.** Patterns catch the common shapes of injection in English, not every phrasing, language or encoding, and can flag a page that writes about prompt injection. Exfiltration tracking sees values as they were read; a script can transform a value past it. Treat the guard as one more reason for the agent to stop and for you to look, together with the panel, Stop, and the consent model.

## The built-in assistant

- Off until you add a model in the panel's Chat view. Its settings, including the API key, are kept in the extension's local storage and sent only to the address you entered (the Claude API when it is empty). The conversation is kept in session memory and cleared when the browser exits or you start a new chat.
- It runs in the panel, and every tool call goes through the same executor as an agent's: it shows in Activity as *Assistant*, it is its own session (it cannot drive a tab an agent holds), Helm guard and approvals apply, and Stop or pause ends it. It is offered 22 tools; `browser_eval`, `browser_cdp`, cookies, storage, network and uploads are not among them.
- What it reads from pages is sent to the model you chose. Use a local model (Ollama, LM Studio, llama.cpp) if pages must not leave the machine. Page text is marked as untrusted in its instructions, and Helm guard's injection marks reach it like any agent.

## Known limitations

- The agent can read anything the page shows, including data that page loaded from an authenticated session.
- A page can detect automation (synthetic events) and behave differently; deep mode uses trusted CDP input but is still detectable.
- `browser_eval` runs in the page's main world. A page CSP can block eval; Helm falls back to CDP only when deep mode is on.
- Deep mode shows a browser debugger banner and may interfere with DevTools; close DevTools or the banner to detach.
- Screenshots of sensitive pages are stored in session memory and visible in the panel. Private fields are covered in them, but other content the page shows (an account balance, a message) is not.
- Extensions are loaded unpacked for personal use. This is not a Chrome Web Store-hardened build: the permission set is broad by design.
- **Other accounts on the same computer.** The bridge accepts the extension by its `chrome-extension://<id>` Origin header. Web pages cannot forge it, and a process running as you could already read your browser profile, so on a one-person computer that is enough (decision D9). But only browsers enforce Origin: a program run by *another* user account on the same machine can reach `127.0.0.1:8777`, send that header, and take over the extension link, receiving the agent's calls and answering them. Saved secret values never cross the link. So the build pairs the two: it makes a random secret in `~/.config/helm/token` (mode 0600; `%APPDATA%\helm` on Windows) and puts a copy into the extension's folder, also 0600. The extension proves it knows the secret by answering a nonce with an HMAC, and never sends it. Once one extension has proved itself, the bridge refuses every one that cannot. Until then (right after an update from an older Helm) it still accepts the origin alone. A downloaded extension has no copy: paste the text of the token file under Settings → Connection → Bridge token. `HELM_TOKEN` still works and is then required as well; the extension proves that one too instead of sending it. Release archives never contain the secret.
- The E2E test build (`packages/extension/dist-e2e`) exposes internals to the test harness. Never load it (or `dist-firefox-e2e`) as your everyday extension; production builds (`dist`, `dist-firefox`) do not contain the hook.

## Hardening checklist

1. Keep the sensitive-sites list current; add your bank, work SSO, and password manager.
2. Enable *Confirm risky actions* if you use the agent for shopping or admin work.
3. Leave *Auto deep mode* off; turn deep mode on only for the tab that needs it.
4. Review site grants periodically and revoke anything you no longer use.
5. Use a dedicated browser profile for agent work if you want a smaller cookie jar.
6. Turn on Helm guard if the agent reads untrusted pages, email or chat.
7. Keep Helm, your agent, the browser, and dependencies updated (`npm audit`, browser updates).
8. Do not expose port 8777 beyond loopback; do not run Helm on a shared machine account.
9. If something goes wrong: press Stop, revoke the site grant, close the tab, remove the extension, and run `npm run setup -- --remove`.

## Reporting

Please report security problems privately, not in a public issue: use **Report a vulnerability** on the repository's Security tab (GitHub private vulnerability reporting). Include the Helm version, browser, agent, and the steps to reproduce. Do not include live cookies, tokens or personal data; a fixture page that shows the problem is best.

You should get an answer within a week. Fixes are released as soon as they are ready and credited in the changelog unless you ask otherwise.

Supported versions: the latest release and `main`.
