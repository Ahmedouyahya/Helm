# Troubleshooting Helm

Start here when the panel is not green or a call fails. Most problems are one of: the extension is not loaded in the browser you are using, your agent has not been restarted since setup, or the bridge port does not match the extension setting.

## 60-second checklist

```bash
# 1. Is the bridge listening?
curl -s http://127.0.0.1:8777/health
# → {"name":"helm-bridge","version":"0.2.2","protocol":1,"extension":true,"pair":{"nonce":"...","needed":true}}

# 2. Is your agent configured?
npm run setup -- --list  # which agents Helm knows and found here
claude mcp list          # Claude Code
opencode mcp list        # OpenCode
codex mcp list           # Codex CLI

# 3. Did the build produce the extension?
ls packages/extension/dist/manifest.json

# 4. What is on the port?
ss -ltnp | grep 8777
```

1. `brave://extensions` (or `chrome://extensions`) → **Developer mode** → Helm enabled → **Reload**.
2. Restart your agent (quit the app; a new session alone may not restart the MCP process).
3. Open the Helm panel (`Alt+Shift+H`) and check the header.

## Connection problems

### Panel says "Waiting for bridge" / "No Helm bridge on 127.0.0.1:8777"

- The bridge is launched by your agent. Start or restart it (quit the app, not just the chat). `curl http://127.0.0.1:8777/health` should answer.
- If curl answers but the panel is disconnected, click **Reconnect** in Settings.
- If curl fails, check that `npm run build` produced `packages/bridge/dist/index.js` and that `npm run setup` added Helm to the config.
- Check the agent's config: `npm run setup -- --list` prints where each agent keeps it. The entry is named `helm` and runs `node <repo>/packages/bridge/dist/index.js`.
- Every edit leaves a backup next to the config (`<file>.bak-helm-<time>`); restore it if an edit went wrong.
- `opencode mcp list` should show Helm connected. If it shows a startup error, run the bridge by hand to see the message:
  ```bash
  node packages/bridge/dist/index.js --version
  node packages/bridge/dist/index.js --print-config
  ```

### Panel says the extension is not connected, but the browser is open

- Is Helm enabled in the browser you are actually using? Loading it in Brave does not load it in Chrome or a different profile.
- The extension ID is pinned. In `brave://extensions` → Helm → Details, the ID should match `EXTENSION_ID` in `packages/shared/src/identity.ts`. If it differs, the unpacked folder was changed or the manifest was edited; remove and load `packages/extension/dist` again.
- Firefox: a build from this folder pairs with the bridge by itself. A signed or downloaded copy needs `npm run setup -- --firefox` and a restart of your agents; see [docs/FIREFOX.md](docs/FIREFOX.md).
- Open the extension's service worker console: `brave://extensions` → Helm → **service worker**. Errors appear there.
- After `npm run build` the extension loads the new build by itself once Helm is idle; to have it at once, click **Update** in the panel.
- Use the exact port: panel Settings and the bridge's `HELM_PORT` must match. Default is `8777`.

### "This copy of Helm is not paired with the bridge"

The bridge and the extension share a secret that `npm run build` makes: `~/.config/helm/token` and `pair.json` in the extension's folder. This message means the extension has none or an old one.

- Loaded from the Helm folder: run `npm run build`, then reload the extension once in `brave://extensions`.
- A downloaded extension: paste the text of `~/.config/helm/token` into **Settings → Connection → Bridge token**.
- "The bridge asks for a token": your agent's MCP entry sets `HELM_TOKEN`. Enter the same value there.

To start over, delete the folder `~/.config/helm`, build, and reload the extension.

### "Another browser or profile is using this Helm bridge"

The bridge is single-extension. A second browser/profile waits instead of stealing the connection. Click **Reconnect** in the panel of the browser you want to drive. Close the other Helm browser to stop the fight.

### "Bridge and extension versions differ" / `PROTOCOL_MISMATCH`

You rebuilt one side but not the other, or the extension was not reloaded.

```bash
npm run build
```

Both sides load the new build by themselves within a minute of being idle. If the message stays, reload the extension in `brave://extensions` and restart your agent.

### Port 8777 is taken by something that is not Helm

The bridge writes a token file `helm-bridge-8777.token`; if it sees the port occupied without that file, it refuses to attach.

```bash
ss -ltnp | grep 8777
```

Choose another port in two places:

```bash
npm run setup -- --port 8788
```

Then set **Bridge port** to `8788` in the panel's Settings. The setup script writes `HELM_PORT` into the entry for non-default ports. Restart your agent and the extension reconnects.

### Calls fail with `NOT_CONNECTED` mid-task

The extension link dropped (browser slept, extension reloaded, bridge restarted). The extension reconnects automatically in about a second. Take a fresh snapshot and retry; do not loop. If it persists, see the connection checks above.

## MCP client problems

### The agent does not see the browser tools

- `opencode mcp list` (or `claude mcp list`) must show `helm`. For another client, `npm run setup -- --client print` prints the entry to add.
- The `timeout` in the config must be large enough. `npm run setup` sets `180000`; if you wrote the entry by hand, add it. The default 5 s is too short for `browser_tab_claim` (120 s) and long waits.
- Restart the agent after editing the config.
- Tool names are namespaced by the client; look for `helm` / `browser_*`.

### A tool call hangs, then fails in the agent

Long waits, claims, and network dumps can exceed a short MCP timeout. Re-run `npm run setup` (it preserves comments) or set `"timeout": 180000` manually. Check the page is not stuck on a native dialog: set *Page dialogs* to Accept or Dismiss in Settings.

### Tools work in one agent session but not another

Multiple sessions share the first bridge as peers. If the primary session exits, a peer promotes itself. A call that was in flight during the switch fails with a retry hint. Tab leases (`TAB_BUSY`) mean another session is driving that tab; open a new tab for this session.

## Agent-call errors

### `PAUSED`

You pressed Stop, Takeover, or `Alt+Shift+P`. The agent is told to wait, not loop. Click **Resume** (or **Hand back** if you took over) in the panel or the page pill.

### `NEED_GRANT` / `DENIED`

- The agent targeted a tab you own. It must call `browser_tab_claim`; approve in the panel or on the page.
- If the card does not appear, open the panel and check the tab still exists. Claims expire after 120 s.
- For repeated work on a site, choose **Always this site**. Revoke it later in Settings → Site grants.
- Sensitive sites (banking, password managers, Google account) need an extra approval per tab, even for Helm-opened tabs.

### `DEEP_MODE_REQUIRED`

Only some operations need the Chrome debugger: trusted input for stubborn sites, network bodies/interception, full-page/element/annotated screenshots, PDF, uploads, emulation, throttling, raw CDP.

Enable it in **Tabs → Deep mode**, or let the agent call `browser_deep_mode {enable:true}` and approve the one-time card. Brave/Chrome shows a yellow "started debugging this browser" banner; close the banner to turn deep mode off. The tab chip shows a red **DEEP** badge while it is on.

### `ELEMENT_NOT_FOUND`

The ref is stale: the page changed, scrolled a virtual list, closed a dialog, or navigated. Take a fresh `browser_snapshot` and use the new refs. Prefer `browser_click {label:"Sign in"}` when the page re-renders often; it matches by accessible name. Ref format inside frames is `e3@7`.

### `TAB_BUSY`

Another agent session holds a lease on that tab. Open your own tab (`browser_tab_open`) or wait a few seconds.

### `EVAL_FAILED`

- A syntax/runtime error in the script is returned with the page's stack.
- A CSP that blocks eval is reported separately. With **auto deep mode** on, `browser_eval` attaches the debugger and retries through CDP automatically; otherwise it returns `EVAL_FAILED` with a hint - enable deep mode and retry (CDP evaluation bypasses CSP). In Firefox, turn on **Settings → Scripts on strict pages** instead.
- `chrome://`, the Web Store, and some browser-internal pages cannot be scripted at all.

### `NAVIGATION_FAILED` / page never settles

The URL may be wrong, offline, or blocked by the network. Check with a normal tab. Increase `browser_wait_for` only when the page really is slow; after an action Helm waits until nothing the action set off is pending, for 3 s at most.

### `EXPECT_FAILED`

The assertion did not match; the error lists actual vs expected. This is a normal test result, not a Helm failure.

## Page and UI problems

### Snapshot seems to miss elements

- Hidden/`aria-hidden` elements are skipped on purpose.
- Elements inside closed shadow roots and cross-origin frames need deep mode and/or the frame ref syntax.
- Virtualized lists only expose what is rendered; scroll first.
- If a page renders slowly, `browser_wait_for` or a fresh snapshot after the page settles.
- `browser_snapshot {mode:"full"}` adds headings and text blocks; `browser_read` is better for long text.

### Click does nothing on a stubborn site

The site may ignore synthetic events. Enable deep mode on that tab (trusted CDP input). Some canvas/WebGL apps expose no DOM at all; use `browser_click {x,y}` or `browser_cdp`.

### Screenshot is blank or only the visible area

Viewport screenshots use the active tab. Bring it to the front (or enable *Follow the agent*). Full-page, element, clipped, and annotated screenshots require deep mode.

### The agent's results show "Page changes" instead of a snapshot

That is the normal result: only what changed since the agent's last snapshot. If the agent has lost track of the page, it can call `browser_snapshot`, or pass `snapshot: "full"` on an action.

### Demo mode shows no cursor

The cursor only animates in a tab you can see. Demo brings the agent's tab to the front in its window; if that window is behind another, raise it. With the system "reduce motion" setting on, the cursor appears at the target without travelling. Check Settings → On-page overlay is on.

### The agent keeps following an outdated step from site memory

Sites change. Memory is a hint and the agent should fall back to the snapshot, but you can remove the stale entry: Inspect → Map → Forget (this site), or Settings → Site memory. Turn it off there if you do not want it at all.

### `DENIED` when typing a secret

The secret is not allowed on that site (or the field is inside a frame from another site). Open Settings → Secrets, delete it and add it again with the right site. The agent cannot change this.

### A watch reports nothing

Check the selector matches the part of the page that changes (the agent can test it with `browser_find`), and that `contains` is not too narrow. A watch reports new lines of text, not style changes. If the tab was closed or its grant revoked, the watch ended; the panel no longer lists it.

### `npm run update` refuses to run

It stops when the folder has local changes or the branch has no upstream. Commit or stash your changes and check out `main`. For a release download, replace the files with the new release instead. **Update** in the panel runs the same script and shows the same reason.

### Overlay does not appear

- The overlay is injected only on pages Helm may act on. Grant the tab or let the agent open one.
- Check Settings → On-page overlay.
- Some pages use aggressive z-index/stacking; the overlay lives in a shadow root at maximum z-index. Reload the tab after installing or reloading the extension.

### Panel is blank, stale, or shows an old version

Reload the extension, close and reopen the side panel. Check the service worker console under `brave://extensions`. If the panel shows "v0.2.2" but you rebuilt, the browser is still running the old service worker.

### An agent tab closed by itself

Helm closes tabs an agent opened after 30 minutes without use and gives yours back. Reopen one from the panel's **Tabs** view, keep one open with its pin, or change the time under **Settings → Tabs**.

### Downloads or uploads fail

- Uploads need **absolute** paths (or `~/`), 46 MB in one call at most.
- Downloads go through Chrome's normal download shelf; `browser_download {action:"list"}` shows what Helm saw. Check `brave://downloads`.
- `DENIED` means the Uploads or Downloads setting says so (panel, **Settings → Files**), or you answered no.
- "Nothing was attached" means the page opened no file chooser for that element and takes no drop there: name the page's own upload button or drop area.
- The bridge will write a file to disk only when the tool call asked for that exact `path`; a refused path is reported in the result.

## Reset and uninstall

```bash
# Remove Helm from an agent (keeps a backup), or several: --client codex,cursor
npm run setup -- --client opencode --remove

# Restore an earlier config if needed (OpenCode shown; every client's backups sit next to its config)
ls ~/.config/opencode/opencode.jsonc.bak-helm-*
cp ~/.config/opencode/opencode.jsonc.bak-helm-XXXX ~/.config/opencode/opencode.jsonc

# Rebuild from scratch
npm run clean && npm run build
```

Then remove the extension from `brave://extensions` and restart your agent.

## Development / E2E issues

### `npm run e2e` cannot start a browser

- It looks for `HELM_BROWSER`, then Brave, Chromium, Chrome. `npm run e2e:firefox` looks for `HELM_FIREFOX_BIN`, then Firefox.
- Headless mode is the default. If the extension does not load headless on your build:
  ```bash
  HELM_E2E_HEADFUL=1 npm run e2e
  ```
  (requires a working `DISPLAY`).
- Filter a scenario while debugging: `HELM_E2E_FILTER=screenshot npm run e2e`.
- The E2E harness uses its own profile and a random bridge port; it does not touch your real browser or any agent config, and the setup tests run in a sealed temporary home.

### Leftover test browsers or profile folders

The harness launches the browser in its own process group and kills the group, then removes its profile. If a run is interrupted (Ctrl+C, crash), clean up manually:

```bash
pkill -f 'helm-e2e' || true
rm -rf /tmp/helm-e2e-*
```

Check for stray processes with `ps -eo pid,cmd | grep -E 'helm-e2e|helm-bridge'`.

### `npm run verify` fails only in E2E

Run the steps separately to isolate: `npm run typecheck`, `npm test`, `npm run build`, `npm run e2e`. The E2E output names the failing scenario and includes the tool result. If a browser update changed a behavior, try headful; if the failure is flaky timing in a fixture, capture the log before rerunning.

## Helm guard

### A call I expected was stopped, or asked about

The card says which rule fired. Common cases: a value the agent read from a cookie or storage was in a URL for another site, a script contacted another site, or the call came right after a page with text aimed at agents. Allow it if it is what you asked for. If the guard flags a page that only writes about prompt injection (a security blog, this README), that is a known false positive; switch the guard to On instead of Strict, or add a reviewer model, which can clear page-text alarms.

### The reviewer model test fails

- `HTTP 404`: the endpoint needs the `/v1` part (`http://127.0.0.1:11434/v1` for Ollama). Helm adds `/chat/completions`.
- `Failed to fetch` or a timeout: the server is not running, or the model is still loading; run one request by hand first (`ollama run llama-guard3:1b hi`).
- "answered, but not with safe or unsafe": the model is too small to follow the format. Llama Guard and 3B+ instruct models work.
- "called an obvious injection safe": pick another model; the rules still run without it.

## Built-in assistant

### "Add a model" keeps coming back, or the first message fails

- **Claude**: the key must be an API key from the Claude Console (it starts with `sk-ant-`), not a claude.ai login. `401` means the key is wrong or revoked; `credit balance is too low` means that Console organization has no credits.
- **OpenAI-compatible**: give the base address with `/v1` (`http://127.0.0.1:11434/v1` for Ollama); Helm adds `/chat/completions`. The model must support tool calls (most current instruct models do; very small ones often answer in plain text instead of calling tools).
- `Failed to fetch` with a local server: it is not running, or the model is still loading. `HTTP 403` from Ollama means it refused the extension's origin; start it with `OLLAMA_ORIGINS=chrome-extension://*`.

### The assistant says a tab is busy

That tab belongs to an agent session. The assistant is its own session and opens its own tab; ask it to "open a new tab for this".

### Local models do not see pictures

Pictures are only passed to Claude. With an OpenAI-compatible server the assistant works from page text, which is what Helm uses most of the time anyway.

## Flows

### A run paused on a step that used to work

The page changed: a button was renamed or moved. The pause names the step and the error. Do the step by hand, then **Skip**, or have the agent resume with a replacement step, which is saved into the flow so the next run works.

### "Record on this tab" is greyed out

Recording works on normal web pages (`http` and `https`), not on the browser's own pages, the new tab page or extension pages. Open the site first.

### A flow typed the wrong thing into a password field

Passwords are never saved; the step holds a `{{placeholder}}`. Pass it in `vars` when running, or save the password as a secret and record the step with the secret.

## Languages

### The panel is in the wrong language

Settings → Language. *Follow the browser* uses the browser's UI language if Helm has it, else English. Text missing from a translation shows in English.
