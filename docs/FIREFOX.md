# Helm in Firefox

Helm runs in Firefox 140 and newer. The extension is the same code as in Chromium with a manifest of its own, built into `packages/extension/dist-firefox`.

## Set it up

```bash
npm run quickstart -- --browser firefox
```

This builds Helm, adds it to your agents with `HELM_FIREFOX=1` (see [below](#why-the-bridge-has-to-be-told)), and opens `about:debugging#/runtime/this-firefox`. There, once:

1. Click **Load Temporary Add-on**.
2. Choose `packages/extension/dist-firefox/manifest.json`.

Restart your agent, then click the Helm toolbar icon (or press `Alt+Shift+H`). The panel opens in the Firefox sidebar.

Already set up for Chromium? `npm run setup -- --firefox` adds the Firefox setting to the entries you have. Chromium browsers keep working with it; one browser at a time holds the bridge.

## Keep it after a restart

Firefox removes a temporary add-on when it closes. Load it again the same way: your settings, site grants and site memory are still there. To keep it loaded for good, Firefox wants one of these:

- **A signature from Mozilla.** Signing is free and the add-on does not have to be listed publicly. Create API keys at [addons.mozilla.org](https://addons.mozilla.org/developers/addon/api/key/), then:

  ```bash
  npm run build
  npx web-ext sign --channel unlisted --source-dir packages/extension/dist-firefox --ignore-files pair.json --api-key <key> --api-secret <secret>
  ```

  Open the `.xpi` it saves with Firefox. The add-on id belongs to the account that signs it first, so if you sign your own copy, change `FIREFOX_ADDON_ID` in `packages/shared/src/constants.ts` before building. This sends the built extension to Mozilla.
- **Firefox Developer Edition, Nightly or ESR**, with `xpinstall.signatures.required` set to `false` in `about:config`. Then open `release/helm-firefox-<version>.xpi` (made by `npm run package`) with it. Regular Firefox ignores that setting.

## What is different

Firefox gives extensions no debugger API, so there is no **deep mode**. These need it and answer `UNSUPPORTED` at once, without asking you anything:

| Not in Firefox | Instead |
|---|---|
| `trusted: true` input, CSS `:hover` menus | normal clicks, typing and drags, which most sites accept |
| `browser_intercept`, `browser_throttle`, `browser_emulate` | none |
| `browser_pdf` | `browser_screenshot {mode:"full"}` |
| `browser_cdp` | `browser_eval` |
| Response bodies in `browser_network` | method, status, timing and headers are captured |

**Scripts on strict pages.** Some sites (GitHub, for one) have a security policy that forbids `eval`, and `browser_eval` is refused there. To let the agent run scripts on them too, turn on **Settings → Scripts on strict pages** in the Helm panel and accept Firefox's question. It uses Firefox's `userScripts` permission, which Helm never asks for by itself; turning the switch off gives it back.

**Files.** Firefox shows JSON and PDF files in viewers of its own that extensions cannot touch. For JSON, `browser_read` and snapshots return the file itself, read again from the same address (from the cache when possible). A PDF has to be saved with `browser_download` and read from disk, as in Chromium.

**Download folder.** The folder set in Settings applies to files the agent saves by address. Files a page saves by itself go where Firefox puts them; only Chromium lets an extension choose.

Some things are better: full-page, element and annotated screenshots need no deep mode, and a background tab is pictured without bringing it to the front.

Also: approval notifications have no buttons (a click brings the tab forward, where the card is), and a private window needs **Run in Private Windows** turned on for Helm in `about:addons`.

## Why the bridge has to be told

In Chromium the extension has a fixed id, and the bridge accepts only that one. Firefox gives each install a random address (`moz-extension://<uuid>`), so there is nothing to pin in advance. A build made on this computer proves itself instead with a secret only your account can read, and needs nothing else. For a copy without it (signed, or downloaded) the bridge refuses Firefox unless you ask for it with `HELM_FIREFOX=1` (or `--firefox`), and then accepts any Firefox extension. Web pages are still refused. If you have other Firefox extensions you do not trust, accept only yours:

1. Copy the id from the Helm panel, **Settings → About**.
2. In your agent's MCP entry, replace `HELM_FIREFOX=1` with `HELM_EXTENSION_ID=<that id>`.

A `HELM_TOKEN` works too. Both are explained in [SECURITY.md](../SECURITY.md).

## If it does not connect

- **Firefox did not open**: it is not on your `PATH` (or you are on Windows). Open `about:debugging#/runtime/this-firefox` yourself and follow the same two steps; the rest of the setup is done.
- **Quickstart says a bridge that does not accept Firefox is running**: a program that started Helm earlier still holds the port. Restart that program, or stop it.
- **"This Helm bridge is not set up for Firefox"**: run `npm run setup -- --firefox` and restart your agent. If several agents run at once they share one bridge, the first one started, so restart all of them.
- **Errors in the extension**: `about:debugging#/runtime/this-firefox` → Helm → **Inspect**.
- **After an update**: nothing to do. Helm loads the new build by itself when it is idle.
