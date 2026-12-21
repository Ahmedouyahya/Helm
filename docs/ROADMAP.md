# Roadmap

## Shipped in v0.1

**Transport and agent integration**

- MCP stdio bridge, loopback WebSocket, pinned extension origin, peer sessions, health endpoint, `--print-config`.
- 50 tools generated from one schema source; tool reference generated from the same source.
- OpenCode V2 setup with comment-preserving JSONC edits, backup, 180 s timeout, idempotent add/remove; Claude Code setup through its CLI; a printed entry for other MCP clients.
- Fast and demo modes; change-only action results; per-site memory (page graph, routes, notes) with a Map view.
- Narrated demo mode with a pace control; secrets typed by name and scrubbed from results; page watches for long-running monitoring; a screen view setting; update check and `npm run update`.

**Browser control**

- Tabs, windows, groups, pin/mute/duplicate/move/restore; one-click claims; per-tab leases.
- Navigation, history, refs/accessibility snapshots, full mode, text read, find, inspect, extract (links/tables/forms/Markdown).
- Click (left/right/middle, double, modifiers), type, press, scroll, hover, focus, select, drag/drop, clipboard, upload, download.
- Wait-for, expect, diff, batch, checkpoints (URL + cookies + localStorage/sessionStorage).
- Screenshots (viewport/full/element/annotated), PDF, JS eval, script/style injection, console capture.
- Cookies, localStorage/sessionStorage, IndexedDB, Cache Storage.
- Network capture (webRequest + CDP bodies), HAR-style dump, request interception/mocking, throttling, emulation (device, UA, locale, timezone, theme, geolocation, permissions, offline), dialogs.
- Deep mode: trusted input, debugger attach/detach, raw `browser_cdp`.

**UX**

- Side panel: Activity, Tabs, Inspect (network/console/storage/shots), Settings, command palette, first-run tour, onboarding, activity export.
- On-page overlay: glow, cursor, target label, Stop/Resume pill, claim cards, reduced-motion support.
- Pause, takeover/hand-back, site grants, sensitive-site guard, optional risky-action confirmation, notifications, dark/light/system themes.

**Safety**

- Origin pinning, loopback-only bind, per-tab consent, sensitive-site approvals, cookie scope limited to granted hosts (no parent widening), file-write allowlist, password/clipboard/upload redaction, restored tabs need a claim, stale-bridge exit, multi-browser yield.

**Fewer tokens, any device**

- Flows (record, replay with no model, hand-off steps, fixes saved on resume), eco mode, a built-in assistant on a Claude key or a local model, panel languages (English, French, Arabic) with `npm run i18n`, private fields covered in pictures.

**Verification**

- 575 unit tests (line coverage enforced as a floor in CI), 80 real-browser E2E checks in Chromium and 81 in Firefox, full `npm run verify`, GitHub Actions CI.
- Measured on this machine: snapshot median ~4 ms, Stop ~3 ms, reconnect ~106 ms after a bridge restart.

## Next (v0.2 candidates)

These are deliberately *not* in v0.1. `browser_cdp` can already reach most of them for an agent that knows the protocol; the work is making them one safe, tested tool plus a panel surface.

1. **Screencast recording** - `browser_record {action:start|stop|save}` using `Page.startScreencast`, encoded to WebM/MP4, saved through the file-path allowlist. Panel indicator while recording.
2. **Performance traces** - `browser_trace` wrapping `Tracing.start` / `Performance.getMetrics`, export JSON or a Chrome-loadable trace. A "Performance" inspector tab with LCP/CLS/INP and request waterfalls.
3. **WebAuthn virtual authenticator** - `browser_webauthn` over CDP (`WebAuthn.enable`, `addVirtualAuthenticator`), create/get credentials, so passkey flows can be tested without a real authenticator.
4. **Print preview and print-to-PDF** - a `browser_print` tool that opens the print preview / emits PDF with page ranges and background options, plus a panel preview.
5. **Download shelf in the panel** - list in-progress/completed downloads, progress, pause/resume/cancel, reveal in folder, clear. Today the browser's own shelf is the only UI.
6. **Scheduled flows** - run a saved flow at a time or interval while the browser is open, with a visible schedule and a cancel. Flows exist now; the open work is durable schedules and explicit consent per schedule. Not a background daemon.
11. **Flow variables from the page** - let a step read a value (an order number) into a variable the next steps type, so more flows can run start to end without a hand-off.
12. **More languages** - each is one JSON file; `npm run i18n -- --add <code>`.
7. **Automatic pairing** - the Settings field for `HELM_TOKEN` exists; the open work is having setup generate the token, write it into the agent configs, and pair the panel in one step, so it can be on by default.
8. **Per-site policy presets** - e.g. "read-only" origins where writes/clicks are blocked, and a one-click "grant for 1 hour" in addition to once/always.
9. **Signed Firefox add-on** - an unlisted build signed by Mozilla on each release, so Firefox keeps it installed; perhaps WebDriver BiDi for what deep mode does in Chromium.
10. **Packaging** - a signed CRX/zip for personal installs, versioned release notes, and a permission-justification doc. Not a Web Store submission while `debugger` and `<all_urls>` are required.

## Known limitations

- **No deep mode in Firefox**, which has no debugger API for extensions, and no signed Firefox add-on yet ([FIREFOX.md](FIREFOX.md)). No Safari or mobile build.
- **One extension link.** Multiple agent sessions share a bridge; multiple browsers/profiles require Reconnect. There is no simultaneous multi-browser fan-out.
- **Page coverage.** `chrome://` pages, the Web Store, and some browser-internal surfaces cannot be scripted. Closed shadow roots and cross-origin frames generally need deep mode and frame refs.
- **Automation detection.** Synthetic events can be detected; deep mode uses trusted CDP input but is still detectable. Canvas-only apps need coordinates or CDP.
- **Prompt injection is not solved.** Helm makes actions visible and stoppable, marks page content untrusted, and limits cookies/storage, but a clever page can still steer an agent that follows it. Deep mode, `browser_eval`, uploads, and cookies are privileged.
- **Debugger banner.** Deep mode shows a browser banner and conflicts with open DevTools; closing the banner detaches.
- **The built-in assistant is small on purpose.** It has 21 tools, keeps the chat for the browser session only, and passes pictures only to Claude. For long or technical work a coding agent is the better driver.
- **Tier 3 UI surfaces.** No screencast, trace viewer, virtual authenticator UI, print preview, panel download shelf, or scheduler yet.
- **Not store-hardened.** Broad permissions, unpacked install, personal-use threat model. Review `SECURITY.md` before using it on sensitive accounts.

## Explicit non-goals

- Cloud relay, remote control, shared sessions.
- A model bundled inside the extension. The assistant and the guard's reviewer use a model you choose and run.
- Captcha solving, anti-bot evasion, stealth fingerprinting.
- Silent background automation the user cannot see or stop.
- Mobile browsers.

## How to propose the next item

Add it above with: the user problem, the smallest tool/UI that solves it, the consent model (does it need deep mode or an approval?), a test scenario, and the security note. A feature that cannot be observed in the activity feed or stopped should not ship.
