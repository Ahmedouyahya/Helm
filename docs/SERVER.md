# Helm on a server, driven from your phone

`helm-runner` is one process that keeps a browser with Helm running, listens to your Telegram bot and does what you send it.

```
phone ── Telegram ──> helm-runner ──> claude -p ──> helm-bridge ──> Helm in the browser
                          └── /run, /flows ─────────────────────────────┘   (no model)
```

The server opens no port: the runner calls out to Telegram, and the bridge listens on 127.0.0.1 only.

## Set up

Needs Node 22+, Brave or Chromium (not Google Chrome, which no longer loads unpacked extensions from the command line), and Claude Code signed in for the user that runs it (`claude` once, or `ANTHROPIC_API_KEY`).

1. In Telegram, message **@BotFather**, send `/newbot` and copy the token.
2. On the server:

   ```bash
   npm ci && npm run build
   install -d -m 700 ~/.config/helm
   (umask 077; printf 'HELM_TELEGRAM_TOKEN=%s\n' 'PASTE_TOKEN' > ~/.config/helm/runner.env)
   set -a; . ~/.config/helm/runner.env; set +a
   npm run runner
   ```

3. The runner prints `/pair <code>`. Send that line to your bot. From then on only that chat is obeyed.

## Keep it running

`~/.config/systemd/user/helm-runner.service`:

```ini
[Unit]
Description=Helm runner
After=network-online.target

[Service]
WorkingDirectory=%h/helm
EnvironmentFile=%h/.config/helm/runner.env
ExecStart=/usr/bin/env node packages/runner/dist/index.js
Restart=on-failure

[Install]
WantedBy=default.target
```

```bash
systemctl --user daemon-reload && systemctl --user enable --now helm-runner
loginctl enable-linger "$USER"   # keep it running after you log out
```

`claude` must be on the service's PATH; otherwise set `HELM_CLAUDE` to its full path.

## Signing in to sites

The server's browser has its own profile. To log in to a site, record flows or save secrets, stop the runner and start it once with a window (on the server's desktop, over VNC or `ssh -X`):

```bash
HELM_HEADFUL=1 npm run runner
```

## Commands

| Message | What happens |
| --- | --- |
| any text | a task for the agent; the next message continues the conversation |
| `/run <flow> name=value` | replays a saved flow without a model: seconds, no tokens |
| `/flows` | saved flows |
| `/every 30m <task>`, `/daily 08:00 <task>` | repeats a task or a `/run` (server's clock) |
| `/jobs`, `/cancel <n>` | scheduled tasks |
| `/stop`, `/status`, `/new`, `/help` | |

One task runs at a time. Anything you repeat is worth saving as a flow: ask for "save those steps as a flow called report", then schedule `/run report`.

## Settings

| Variable | Default | |
| --- | --- | --- |
| `HELM_TELEGRAM_TOKEN` or `HELM_TELEGRAM_TOKEN_FILE` | | required |
| `HELM_BROWSER` | first Brave or Chromium found | `""`: use a browser you started yourself |
| `HELM_HEADFUL` | `0` | `1` shows the window |
| `HELM_MODEL` | Claude Code's default | a smaller model answers faster |
| `HELM_TASK_MINUTES` | `15` | a task is stopped after this |
| `HELM_AUTO_UPDATE` | `1` | `0`: the runner does not look for new versions |
| `HELM_STATE_DIR` | `~/.local/state/helm-runner` | browser profile, owner, schedules |
| `HELM_PORT` | `8777` | another port also has to be typed once into the server browser's Helm settings (start with `HELM_HEADFUL=1`) |

## Updates

On by default, so a fix reaches a server nobody looks at. Every six hours, and only while nothing runs, the runner looks for a new version number on the branch its folder follows, installs it (`npm run update`), restarts into it and tells your phone. A failed update leaves the old version running, and you are told why.

It needs a `git clone` with `main` checked out and no local edits to tracked files. A downloaded copy cannot update itself. `HELM_AUTO_UPDATE=0` turns the runner's check off; also set **Settings → Updates** in the server's browser, which checks on its own.

Updating means running new code from the repository you cloned: whoever can push to it can run code on your server.

## What to know before you rely on it

- Task text, answers and screenshots pass through Telegram's servers. Bot chats are not end-to-end encrypted.
- Whoever holds your unlocked phone or the bot token can act with every login in that browser. Sign in only to what the automation needs.
- The agent gets browser tools only: no shell and no files. Uploads, saving to a path and updating Helm are refused.
- Web pages can try to instruct an agent. It is told to ask before anything that cannot be undone, but that is an instruction to a model, not a guarantee. For sites where nothing may change, use **Settings → read-only sites**.
- Nobody sees approval cards on a server, so a call that needs one (a site you marked sensitive, deep mode) is refused after the wait. Approving from the phone is not built yet.
- To use the runner again with a new phone, stop it and delete `chatId` from `state.json`.
