import { toErrorShape } from "@helm/shared/errors";
import type { ContentRequest, ContentResponse } from "../common/types.ts";
import { listenForDialogs, markAgentActive } from "./dialogs.ts";
import { isSensitiveField } from "./dom.ts";
import { type ContentOp, ops } from "./ops.ts";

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
  "snapshot",
  "overlay",
  "overlayHide",
  "viewport",
  "read",
  "find",
  "extract",
  "inspect",
  "check",
  "expect",
  "describe",
  "storageDump",
  "annotate",
  "pick",
  "record",
]);

if (G.__helmContent !== __HELM_BUILD__) {
  G.__helmContent = __HELM_BUILD__;
  listenForDialogs();
  chrome.runtime.onMessage.addListener((msg: ContentRequest, _sender, reply: (r: ContentResponse) => void) => {
    if (msg?.helm !== 1) return;
    if (!Object.hasOwn(ops, msg.op)) {
      reply({ ok: false, error: { code: "UNSUPPORTED", message: `Unknown content op ${msg.op}` } });
      return;
    }
    const op = msg.op as ContentOp;
    if (!PASSIVE.has(op)) markAgentActive();
    (async () => (ops[op] as (a: unknown) => unknown)(msg.args ?? {}))().then(
      (data) => reply({ ok: true, data: data ?? null }),
      (e) => reply({ ok: false, error: toErrorShape(e) }),
    );
    return true;
  });
}
