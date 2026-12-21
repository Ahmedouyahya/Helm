import { toErrorShape } from "@helm/shared/errors";
import type { ContentRequest, ContentResponse } from "../common/types.ts";
import { armChooser, takeChooser } from "./chooser.ts";
import { listenForDialogs, markAgentActive } from "./dialogs.ts";
import { accName, isSensitiveField } from "./dom.ts";
import { armNewTabs, listenForEffects } from "./effects.ts";
import { type ContentOp, ops } from "./ops.ts";
import { keepPageLive, listenForTicks } from "./wait.ts";

/**
 * Content script entry: one instance per document and extension build (a rebuilt extension
 * injects a fresh copy), routing the worker's messages to ops.
 */
const G = globalThis as unknown as { __helmContent?: string; __helmIsSensitive?: (el: Element) => boolean };
// the worker's screenshot mask runs in this same isolated world and uses the same test as snapshots,
// so a field a secret was typed into is masked in pictures whatever its type
G.__helmIsSensitive = isSensitiveField;

/** Ops that only look or draw; everything else is an agent action the page may react to. */
const PASSIVE = new Set<ContentOp>([
  "abort",
  "ping",
  "codeLoaded",
  "snapshot",
  "overlay",
  "overlayHide",
  "viewport",
  "read",
  "find",
  "extract",
  "inspect",
  "appear",
  "awaitChange",
  "expect",
  "describe",
  "storageDump",
  "annotate",
  "pick",
  "record",
]);

/** An action that made the page open a file chooser says so: nothing on the page would show it. */
function withChooser(op: ContentOp, data: unknown): unknown {
  if (PASSIVE.has(op) || op === "upload" || !data || typeof data !== "object") return data;
  const field = takeChooser();
  return field ? { ...data, chooser: { name: accName(field) || field.name, accept: field.accept, multiple: field.multiple } } : data;
}

if (G.__helmContent !== __HELM_BUILD__) {
  G.__helmContent = __HELM_BUILD__;
  listenForDialogs();
  listenForEffects();
  listenForTicks();
  chrome.runtime.onMessage.addListener((msg: ContentRequest, _sender, reply: (r: ContentResponse) => void) => {
    if (msg?.helm !== 1) return;
    if (!Object.hasOwn(ops, msg.op)) {
      reply({ ok: false, error: { code: "UNSUPPORTED", message: `Unknown content op ${msg.op}` } });
      return;
    }
    const op = msg.op as ContentOp;
    if (!PASSIVE.has(op)) {
      markAgentActive();
      keepPageLive();
      armNewTabs();
      // "idle" ends a trusted click: what that click opened is reported there, not forgotten
      if (op !== "idle") armChooser();
    }
    (async () => (ops[op] as (a: unknown) => unknown)(msg.args ?? {}))().then(
      (data) => reply({ ok: true, data: withChooser(op, data) ?? null }),
      (e) => reply({ ok: false, error: toErrorShape(e) }),
    );
    return true;
  });
}
