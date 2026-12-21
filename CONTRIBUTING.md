# Contributing to Helm

Thanks for helping. Helm drives a real browser on someone's machine, so the bar is: correct, visible, stoppable, and tested.

## Setup

```bash
npm ci
npm run build
npm run verify     # lint + typecheck + unit + build + real-browser E2E (Firefox too when installed)
```

Node 22 or newer. E2E needs a Chromium-based browser that honours `--load-extension` (Chromium, Brave, or Chrome for Testing); point `HELM_BROWSER` at it if it is not found. Branded Google Chrome no longer loads unpacked extensions from the command line.

## Before you open a pull request

- `npm run verify` passes.
- `npm run test:coverage` does not lower coverage of the files you touched.
- New behaviour has a unit test. Use an E2E check only when the behaviour needs a real browser.
- Tool schema changes: run `node scripts/gen-tool-docs.mjs` and commit `docs/TOOLS.md`. CI fails when it is stale.
- Every tool call stays visible in Activity and stoppable. No hidden automation paths.

## Code conventions

- **Formatting and imports** are enforced by Biome (`npm run lint`, `npm run format`). Do not hand-format.
- **Types are strict**: no `any`, no unused locals or parameters, and every code path returns. Prefer narrowing over `as` casts; a cast needs a reason.
- **Errors** cross package boundaries as `HelmError` with a code from `packages/shared/src/errors.ts`. Never throw a bare `Error` from a tool handler.
- **No magic numbers** in logic: shared limits live in `packages/shared/src/constants.ts`, extension-only ones in the background `config.ts`.
- **Writing**: sentence case UI copy, plain words, no exclamation marks, no em dashes.
- **Cancellation**: anything that waits (sleep, polling, page messages, approvals) takes the call's `AbortSignal`.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the layers, the call flow and how to add a tool, a content op or a panel command.

## Looking at the UI

`npm run shots` renders the side panel and the on-page overlay in their main states (onboarding, activity, a running call, approvals, paused, takeover, offline, every view, flows, the assistant against a stand-in model server, eco mode, a 300 px panel, Arabic, light theme) in a headless browser and writes screenshots to `.e2e/shots`. Run it before and after a UI change and compare. The pictures in `docs/screenshots/` come from `npm run shots:readme` instead: clean states on a stand-in shop site, saved losslessly (a 256-colour pass dithers soft shadows into visible noise).

The README charts are drawn from measurements, not typed in: a full passing `npm run e2e` writes `.e2e/metrics.json`, and `npm run charts -- --fresh` copies it to `docs/assets/metrics.json` and redraws the SVGs in a light and a dark version.

## Adding a language

The panel's text lives in `packages/extension/src/panel/i18n/`, one JSON file per language, with English (`en.json`) as the source. The panel finds language files by itself; no code changes.

1. `npm run i18n -- --add <code> --name "<name in that language>"` (add `--rtl` for Arabic, Hebrew, Persian, Urdu and other right-to-left languages). This writes `<code>.json` with the English text.
2. Translate every value. Keep the keys, keep `{placeholders}` exactly, keep product and tool names (Helm, `browser_flow`) as they are, and follow the writing rules: sentence case, plain words, no exclamation marks, no em dashes.
3. `npm run i18n -- --todo <code>` lists what is still in English; `npm run i18n -- --check` fails on a missing placeholder, an unknown key or an em dash.
4. `npm run verify`, then `npm run shots` and look at the panel in the new language (Settings → Language).

A new English string goes into `en.json` and is used through `t("key")`; other languages show it in English until someone translates it.

## Tests

| Kind | Where | Run |
|---|---|---|
| Unit (node) | `tests/unit/*.test.ts` | `npm test` |
| Unit (jsdom, content scripts and panel) | files starting with `// @vitest-environment jsdom` | `npm test` |
| Background worker | `tests/unit/background/*` with `tests/support/chrome-fake.ts` | `npm test` |
| End to end | `scripts/e2e.mjs` and `tests/fixtures` | `npm run e2e`, `npm run e2e:firefox` (`HELM_E2E_FILTER=substring` to run a subset) |

## Commits

One logical change per commit, imperative subject line under 72 characters, a body that says why. Do not add tool or AI attribution trailers.

## Security issues

Do not open a public issue. Follow [SECURITY.md](SECURITY.md).

## License

Helm is MIT licensed. By contributing you agree that your contribution is released under the same license.
