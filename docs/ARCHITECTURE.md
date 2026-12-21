# Architecture

How Helm is put together, the patterns every part follows, and where to make common changes.
For why things are this way, see [DECISIONS.md](DECISIONS.md).

## The pieces

```mermaid
flowchart LR
  Agent["Agent (any MCP client)"] -- "MCP over stdio" --> Bridge
  subgraph Bridge["packages/bridge (Node)"]
    MCP["mcp.ts: validate, read upload files, write requested files"] --> Hub["hub/: one extension link, peer relay, promotion"]
  end
  Peer["Another agent session's bridge"] -- "WebSocket /peer (token)" --> Hub
  Hub -- "WebSocket /ext (pinned origin)" --> SW
  subgraph Extension["packages/extension (MV3)"]
    SW["background/ service worker"] -- "tabs.sendMessage (typed ops)" --> CS["content/ scripts in each page"]
    SW -- "chrome.debugger (deep mode)" --> Page[(Page)]
    CS --> Page
    Panel["panel/ side panel (React)"] -- "port 'panel' (typed RPC)" --> SW
  end
  Panel -. "optional: the built-in assistant" .-> Model["A model the user set up (Claude API or OpenAI-compatible)"]
  Shared["packages/shared: protocol, tool catalogue, errors, snapshot format"] -.-> Bridge
  Shared -.-> Extension
```

| Package | Role | Entry |
|---|---|---|
| `packages/shared` | The contracts: wire protocol, tool catalogue (names, schemas, descriptions, timeouts), error codes, snapshot format, key parsing | `src/index.ts` |
| `packages/bridge` | MCP stdio server and the WebSocket hub the extension connects to | `src/index.ts` |
| `packages/extension` | Service worker (executes tools), content scripts (read and act on pages), side panel (watch and control) | `build.mjs` |

## Life of a tool call

1. **Agent → bridge.** `mcp.ts callTool` validates arguments against the shared schema, reads local files for uploads, and sends a `call` frame through the hub with the tool's timeout.
2. **Hub → extension.** `hub/hub.ts` sends it on the extension link (or, in a peer bridge, to the primary, which relays it). `hub/pending.ts` tracks it by id and the link it went out on.
3. **Extension link.** `background/core/bridge-link.ts` parses the frame with the bridge-to-extension parser and hands it to the executor.
4. **Executor pipeline** (`background/executor/index.ts`):

   | Stage | What it does |
   |---|---|
   | record | creates the Activity entry first, so every call is visible, even rejected ones |
   | resolve | finds the shared `ToolDef` and the extension `Spec` |
   | validate | parses arguments with the shared schema |
   | pause check | refuses while paused or taken over |
   | resolve tab | picks the target tab and asks the policy at the `resolve` moment (granted at all), so a refused call never waits in the queue |
   | queue | waits for the tab's turn (`executor/tab-queue.ts`); calls on different tabs run in parallel |
   | preflight | asks the policy at the `before` moment (grant, lease, sensitive-site approval, scripts and pictures on a page holding a secret, deep mode) and carries out its answer |
   | Helm guard | when on: `services/guard.ts guardCall` reviews the call against the page as it is now (`shared/guard.ts reviewCall`); high risk waits for an approval card |
   | run | calls the spec's handler with a `Ctx` (signal, tab, summary updates, `run` for batch steps) |
   | after-check | asks the policy at the `after` moment, on the page the call ended on: a call that navigated into a sensitive site waits for the user's yes before anything it read goes back |
   | finish | `executor/result.ts finishResult`: the adding stages (resume note, site memory, Helm guard result scan, flow notes, the guard's note), then the secret scrub of text, summary and text files, then the shaping stages (eco-mode cut), then the optional picture; lease renewal and the Activity result follow |

5. **Handlers** (`background/tools/*`) use services: `services/page.ts send()` for content-script ops, `services/cdp.ts` for deep mode, `services/approvals.ts` for one-click consent.
6. **Result back.** The executor answers with a `result` frame; the bridge writes any files the call asked for and returns text and images to the agent.

Other callers use the same pipeline. A flow replay (`services/flows.ts runFlow`) runs each saved step as a child call through `Ctx.run`, so every step is its own Activity row and Stop ends the run. The built-in assistant runs its model loop in the panel (`panel/lib/assistant*.ts`) and sends each tool call as a `chatCall` panel command, which `panel-rpc.ts` passes to `execute()` as the session *Assistant*.

Pictures pass through `services/privacy.ts withMasks`, which covers private fields in every frame before the capture and removes the cover after; network bodies pass through `redactBody`.

## Patterns

**Contracts live in one place.** Tool names, argument schemas, deep-mode needs and timeouts are defined once in `packages/shared/src/tools/`. The MCP tool list, argument validation on both sides and `docs/TOOLS.md` are generated from them.

**Registries are typed as complete.** Three name-keyed tables exist, and a missing entry is a compile error:

| Registry | Keys | Typed by |
|---|---|---|
| `background/tools/index.ts REGISTRY` | every catalogue tool | `{ [N in ToolName]: Spec<ToolArgs<N>> }` |
| `content/ops.ts ops` | every page operation | `ContentOps`, from which `page.send()` takes its argument and result types |
| `background/panel-rpc.ts handlers` | every panel command | `PanelResponses`, which the panel's `req()` also uses |

**A spec owns everything about its tool on the extension side**: scope, how it reads in Activity (`describe` gives the doing and done phrases), how its arguments are redacted, and how it runs.

**Cancellation is first class.** Every call has an `AbortSignal`, aborted by Stop, takeover, a bridge cancel or timeout, a revoked grant, or the bridge link dropping. The call that holds a tab's queue also holds that tab's cancellation lane (`core/cancellation.ts`), so page messages, load waits, sleeps and trusted input stop without every helper taking a signal parameter. Paced work inside the page is told to abort too (`content/cancel.ts`). A handler that ignores its signal still frees the tab after a short grace.

**One policy decides what a call may do to a page.** `policy/rules.ts decide(facts)` is a pure function: given what the call can do (`caps` on its spec, such as `"script"` or `"picture"`), the moment (`resolve`, `before`, `after`) and facts about the page (granted, lease, sensitive host and whether the user said yes, a typed secret, screen view, deep mode), it answers allow, deny, ask or attach deep mode. `policy/enforce.ts` gathers the facts, carries out an ask or an attach, and asks again. The executor, the cookie tools, watches and the picture after a step all go through it, and `tests/unit/background/policy.test.ts` is its table of cases. A tool never checks these flags itself; a new tool is covered by declaring its `caps`.

**Page state belongs to the document.** `core/documents.ts` keys state by Chrome's `documentId` from `webNavigation.onCommitted`, so a page brought back by back/forward keeps its state and a new page in the same tab starts clean. Two cases are carried over on purpose, because the browser may restore form values into a new document: back/forward to the address of a page that held a secret, and a duplicated tab. It keeps its own session storage, and a closed tab is forgotten.

**The secret scrub has a fixed place.** `executor/result.ts` splits result stages into those that may add text (`ADD`) and those that may only shorten it (`SHAPE`), with `scrubSecrets` between the two lists rather than in one, so no stage can add text after it and no cut can leave half a secret. A new stage that adds text goes in `ADD`. Files a tool returns (a HAR, an export) are scrubbed when they decode as text.

**Per-tab state is cleaned up in one place.** Modules that keep state by tab id register a cleanup with `core/lifecycle.ts onTabClosed()` from the composition root (`background/index.ts`). Deep-mode state follows the debugger session: `services/cdp.ts onDetached()` fires however a session ends.

**Stateful services are objects, not exported maps.** `DebuggerSession` (per tab), `InterceptRules`, `TabQueue`, `PendingCalls` and `PeerRelay` each own their state and expose operations.

**Layers.** Imports only point down:

```
shared  ←  bridge
shared  ←  extension/common  ←  background, content, panel

background:  index.ts, control.ts, panel-rpc.ts   (composition: wiring and user controls)
               ↓
             executor/                            (pipeline, tab queue)
               ↓
             tools/                               (specs only; a tool never imports another tool)
               ↓
             services/                            (page, cdp, deep/, network, approvals, cookies, eval…)
               ↓
             policy/                              (rules: pure decisions; enforce: facts, asks, deep attach)
               ↓
             core/                                (store, documents, config, lifecycle, cancellation, bridge link)
```

**Waits are answered by the page, not guessed.** `content/wait.ts` owns timing inside the page: `sleep()` is timed by the worker when the tab is hidden, and `waitIdle()` returns when the DOM is quiet and the page hook (`services/page-hooks.ts installHooks`, MAIN world) reports no pending short timer or request. How much quiet is enough depends on how much the hook can vouch for: 60 ms when it was there early and saw nothing it cannot count, 120 ms when it came late or after a load, 200 ms otherwise. What only the worker sees, a script imported for a new view, is `codeArrived()` in `services/network.ts`; `settle()` waits for it. Nothing else in the content script should call `setTimeout` to wait.

**Hidden pages are kept running while an agent acts.** Browsers stop frames and slow timers in background tabs. For three seconds after an action (`keepPageLive()`), the page hook asks the worker for a tick when a frame or a timer up to a second long is due, and runs it then. Outside that window the page is as quiet as the browser wants it.

**Presentation never changes behaviour.** `content/overlay.ts` is the only place that knows about fast and demo mode. Actions call `reveal(el)` and `point(el, ...)` and await them; in fast mode both return at once.

**A page is usable before it is complete.** `core/load-state.ts` follows each tab through `webNavigation`: when its document was parsed, whether a navigation is on its way, and why one failed. `waitForLoad()` returns when the browser says the page is complete or two seconds after the parse, whichever is first. Do not test `tab.status === "loading"` alone: one stalled image keeps it on.

**What a real click may do.** `services/effects.ts` carries out the new tabs and clipboard writes that browsers refuse after a synthetic click. The page hook and `content/effects.ts` report them, and the worker accepts them only inside `withEffects()`, which the executor wraps around every call.

**Tabs and files.** `services/agent-tabs.ts` is the one place that opens, groups, finds, gives back and closes agent tabs; use `own()` for any tab an agent gets, never `meta().owned = true`, or it will not be tidied. `services/downloads.ts` ties each download to the action it follows (`expectDownloads()`; an action stays open while a request it made, or a wait for it, is open), applies the user's rule and keeps the list the panel shows.

**Ask for few elements.** Reading one page element from a content script is cheap in Chromium and dear in Firefox. Content code gets its elements from `controls()` or `withText()` in `content/dom.ts`, which let the selector engine or the text itself do the search; `walk()` is for full snapshots and pages with shadow roots. Avoid `instanceof` in loops for the same reason.

**Results are differences.** `services/page.ts pageAfter()` compares against the last whole snapshot the agent received (`shared/snapshot.ts changesOrSnapshot`). Tools return its text; they do not format snapshots themselves.

**Site memory sits beside the pipeline, not in it.** `shared/sitemap.ts` is the pure graph (keys, limits, routes, formatting). `services/memory.ts` persists it and decides when to record (`act()` in `tools/common.ts` after a successful click, type, select or key press) and when to recall (`withMemory()` in the executor, once per page per tab). A tool never reads memory to decide what to do.

**Waits run in the page.** `content/await.ts` holds one MutationObserver per wait and checks every condition at once (`until`, `any`, `change`, `label`); `background/services/await.ts` asks each frame and starts again after a navigation. Its timers run on the worker's clock (`content/wait.ts sleep`), because browsers slow the timers of hidden tabs.

**A reload of the extension must not lose the agent's work.** Browsers empty session storage then. `core/carry.ts` writes what is needed to local storage just before and removes it on start; whatever reads session storage waits for `sessionReady` first. Open pages still hold the listeners of the old copy, so watches and recordings are started again there (`background/index.ts`, boot). New per-session state belongs in the list in `carry.ts`, unless it holds page text or values.

**No magic numbers.** Cross-package limits are in `packages/shared/src/constants.ts`; extension tuning knobs, each with a comment on what it trades off, in `background/core/config.ts`.

**Errors are `HelmError` with a code and a hint.** They cross every boundary as `{ code, message, hint }` and reach the agent as `ERROR [CODE]: message / Hint: …`.

## How to

### Add a tool

1. Define it in the matching file under `packages/shared/src/tools/` with `tool({ name, title, description, schema, timeoutMs?, deep?, readOnly? })`. Put cross-field rules in the schema (`.refine(...requiredFor(["set"], "cookie"))`).
2. Add its spec to the matching `packages/extension/src/background/tools/*.ts` object: `scope`, `describe`, optional `redact`, `caps` if it runs agent code in the page (`"script"`) or takes a picture (`"picture"`), and `run`. The compiler tells you until it exists.
3. Page work goes through a content op (next section); browser work through a service.
4. Run `node scripts/gen-tool-docs.mjs`, add a unit test (and an E2E check if it needs a real browser), and run `npm run verify`.

### Add a content op

Add a function to `content/ops.ts` (implementation in `content/actions/`, `content/read.ts` or a new module). Ops that change the page are agent actions: wrap them with `withDialogs`. Read-only ops go in the `PASSIVE` set in `content/index.ts`. Call it from the worker with `send(tabId, frameId, "yourOp", args)`; the types follow.

### Add a panel command

Add the request to `PanelRequest` and its answer to `PanelResponses` in `common/types.ts`, then a handler in `background/panel-rpc.ts`. The panel calls it with `req({ cmd: "yourCommand", … })`.

### Add panel text

Put the English string in `panel/i18n/en.json` under a dotted key and use `t("area.key")` (or `t("key", { n })` with `{n}` in the text). Other languages fall back to English until translated; `npm run i18n -- --check` keeps the files in step.

### Add per-tab state

Keep it inside a service, and register its cleanup with `onTabClosed` in `background/index.ts` (and with `onDetached` if it belongs to a debugger session). State about the page rather than the tab (what was typed into it, what it showed) goes in `core/documents.ts`, so it ends when the page does.

### Add a security rule

Add a fact to `Facts` in `policy/rules.ts` if it needs one, gather it in `policy/enforce.ts factsFor`, add the rule to `decide`, and add rows to the table in `tests/unit/background/policy.test.ts`. If the rule is about a kind of call rather than a tool, add a capability and declare it on the specs that have it.

## Testing

| Layer | How | Where |
|---|---|---|
| shared, bridge | plain unit tests; the hub runs real WebSockets on random ports | `tests/unit/shared`, `tests/unit/bridge` |
| background | real modules against an in-memory `chrome` fake | `tests/unit/background`, `tests/support/chrome-fake.ts` |
| content, panel | jsdom with a small layout shim; the panel hook renders with React | `tests/unit/content`, `tests/unit/panel`, `tests/support/jsdom.ts` |
| everything together | a real Chromium or Firefox with the unpacked E2E build, a fixture server and an MCP client | `scripts/e2e.mjs`, `scripts/lib-firefox.mjs`, `tests/fixtures` |

**Two browser families, one bundle.** `build.mjs` writes `dist` (Chromium) and `dist-firefox` with the same scripts and different manifests. Code asks for a feature through `core/firefox.ts` (`deepSupported()`, `captureTab()`), not for a browser name. The one thing that has no feature to ask for, how Firefox reports a page that went away, is in `services/page.ts`.

The E2E build (`HELM_E2E=1`, `packages/extension/dist-e2e`) is the only one that exposes the `__helm` test hook, and it connects only to the port the harness sets, so tests never touch a developer's real bridge.
