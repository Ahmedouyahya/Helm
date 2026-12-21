# Installing Helm: steps for an AI agent

This page is for a coding agent (Claude Code, OpenCode, Codex, Gemini CLI, Antigravity, Cursor, and so on) that a user asked to "install Helm" or "set up Helm for me". Follow it top to bottom. Every command is non-interactive. One step needs the user's hands, because browsers do not let any script load an extension: say so plainly and wait for them.

## 1. Check the machine

```bash
node --version        # needs v22 or newer
git --version
```

If Node is older than 22, stop and tell the user; do not install a system Node yourself unless they ask.

## 2. Get the code and set everything up

```bash
git clone https://github.com/Ahmedouyahya/Helm.git
cd Helm
npm run quickstart -- --wait-seconds 600
```

`quickstart` installs dependencies, builds the bridge and the extension, adds Helm to each MCP client it finds on this machine, opens the browser's extensions page, copies the extension folder's path to the clipboard, and then waits for the extension to connect.

Useful options:

| Option | When |
|---|---|
| `--client <id>` | Set up only one agent: `claude-code`, `opencode`, `codex`, `gemini`, `antigravity`, `cursor`, `vscode`, `windsurf`, `zed`, `cline`, `claude-desktop`, or `print` to only print the entry. Several with commas. |
| `--dry-run` | Show what would change in each config file, change nothing. Use it first if the user is careful about their configs. |
| `--browser <name>` | `brave`, `chrome`, `edge`, `chromium`, `vivaldi` or `firefox`, when several are installed. |
| `--no-open` | Do not open the browser (for example on a headless machine). |
| `--port <n>` | Another port than 8777. |

Each config edit changes only Helm's entry, keeps comments, writes a backup next to the file, and refuses a file it cannot parse.

## 3. The user's part (while quickstart waits)

Tell the user exactly this, with the real path from the quickstart output:

> In the browser tab that just opened (the extensions page):
> 1. Turn on **Developer mode** (top right).
> 2. Click **Load unpacked** and choose the folder `…/Helm/packages/extension/dist` (the path is on your clipboard).

For Firefox (`--browser firefox`) tell them this instead:

> In the Firefox tab that just opened (`about:debugging`):
> 1. Click **Load Temporary Add-on**.
> 2. Choose the file `…/Helm/packages/extension/dist-firefox/manifest.json` (the path is on your clipboard).
>
> Firefox forgets it when it closes; [FIREFOX.md](FIREFOX.md) shows how to keep it.

Quickstart prints `✓ The extension is connected.` when it is done. To check later, without quickstart:

```bash
curl -s http://127.0.0.1:8777/health     # {"extension":true,...} once the extension is connected
```

## 4. Restart and confirm

The user restarts their agent (or reloads MCP servers) so it starts the `helm` server. Then a first call proves the whole chain:

```text
browser_tab_open {url: "https://example.com"}
```

The result names the new tab and shows its snapshot. If it fails, read the `ERROR [CODE]` and its hint; the common ones are in [TROUBLESHOOTING.md](../TROUBLESHOOTING.md).

## 5. Teach yourself to use it

Read [docs/TOOLS.md](TOOLS.md) once, or link the agent skill so it loads when needed (the folder name must stay `helm-browser`):

```bash
# Claude Code
mkdir -p ~/.claude/skills && ln -sfn "$PWD/skills/helm-browser" ~/.claude/skills/helm-browser
# OpenCode
mkdir -p ~/.config/opencode/skills && ln -sfn "$PWD/skills/helm-browser" ~/.config/opencode/skills/helm-browser
```

Other agents that read skills or rules files can be pointed at `skills/helm-browser/SKILL.md`.

Short version: open your own tab with `browser_tab_open`, act on snapshot refs (`e12`), read long text with `browser_read`, and for work the user will repeat save a flow with `browser_flow` so later runs cost one call.

## Without a coding agent

If the user has no agent, after step 3 they can open **Chat** in the Helm panel and add a Claude API key or a local model address. Nothing else is needed.

## Updating and removing

```bash
npm run update                         # pull and rebuild
# then reload the extension: browser_update {action:"reload"}, or Reload on the extensions page
npm run setup -- --remove              # take Helm out of each agent config it finds
```

Then the user removes the extension from the browser's extensions page.
