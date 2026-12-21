import { HelmError } from "@helm/shared";
import { inFirefox } from "../../common/browser.ts";
import { deepSupported } from "../core/firefox.ts";
import { store } from "../core/store.ts";
import { cdp, isAttached } from "./cdp.ts";
import { enableDeep } from "./deep/lifecycle.ts";
import { untilReplaced } from "./page.ts";

/**
 * Runs in the page MAIN world. Self-contained: no closures. Returns a JSON string envelope.
 * `ready` is the code already compiled, for the userScripts API, which takes source text.
 */
async function pageEval(code: string, ready?: () => Promise<unknown>): Promise<string> {
  // the agent is acting: dialogs this code opens get the tab's dialog policy (see installHooks)
  document.dispatchEvent(new CustomEvent("__helm_agent", { detail: Date.now() }));
  const ser = (v: unknown): string => {
    const seen = new WeakSet<object>();
    const conv = (x: unknown, depth: number): unknown => {
      if (x === undefined) return "undefined";
      if (x === null || typeof x === "number" || typeof x === "boolean" || typeof x === "string") return x;
      if (typeof x === "bigint") return `${x}n`;
      if (typeof x === "function") return `[Function ${(x as { name?: string }).name || "anonymous"}]`;
      if (typeof x === "symbol") return x.toString();
      if (x instanceof Error) return { error: x.name, message: x.message, stack: x.stack?.split("\n").slice(0, 5).join("\n") };
      if (typeof Node !== "undefined" && x instanceof Node) {
        const el = x as Element;
        return `<${el.tagName?.toLowerCase() ?? x.nodeName}${el.id ? `#${el.id}` : ""}${el.className && typeof el.className === "string" ? `.${el.className.trim().split(/\s+/).join(".")}` : ""}>`;
      }
      if (depth > 6) return "[…]";
      if (typeof x === "object") {
        if (seen.has(x as object)) return "[Circular]";
        seen.add(x as object);
        if (x instanceof Map) return { Map: [...x.entries()].slice(0, 200).map(([k, val]) => [conv(k, depth + 1), conv(val, depth + 1)]) };
        if (x instanceof Set) return { Set: [...x.values()].slice(0, 200).map((val) => conv(val, depth + 1)) };
        if (x instanceof Date) return x.toISOString();
        if (
          Array.isArray(x) ||
          (typeof NodeList !== "undefined" && x instanceof NodeList) ||
          (typeof HTMLCollection !== "undefined" && x instanceof HTMLCollection)
        )
          return Array.from(x as ArrayLike<unknown>)
            .slice(0, 500)
            .map((i) => conv(i, depth + 1));
        const out: Record<string, unknown> = {};
        let n = 0;
        for (const k of Object.keys(x as object)) {
          if (n++ > 300) {
            out["…"] = "truncated";
            break;
          }
          try {
            out[k] = conv((x as Record<string, unknown>)[k], depth + 1);
          } catch {
            out[k] = "[unreadable]";
          }
        }
        return out;
      }
      return String(x);
    };
    return JSON.stringify(conv(v, 0));
  };
  let fn: () => Promise<unknown>;
  try {
    if (ready) fn = ready;
    else
      try {
        fn = new Function(`return (async () => (${code}\n))();`) as () => Promise<unknown>;
      } catch (e) {
        if (!(e instanceof SyntaxError)) throw e;
        fn = new Function(`return (async () => {${code}\n})();`) as () => Promise<unknown>;
      }
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    return JSON.stringify({
      ok: false,
      csp: /unsafe-eval|Content Security Policy|EvalError/i.test(msg) || e instanceof EvalError,
      error: msg,
    });
  }
  try {
    const v = await fn();
    return JSON.stringify({ ok: true, value: ser(v) });
  } catch (e) {
    // Chromium's stack starts with the message, Firefox's has only the places
    const stack = (e as Error)?.stack;
    return JSON.stringify({ ok: false, error: !stack ? String(e) : stack.includes((e as Error).message) ? stack : `${e}\n${stack}` });
  }
}

type Envelope = { ok: boolean; value?: string; error?: string; csp?: boolean };

/** Not in @types/chrome for Firefox: present once the user allowed scripts on strict pages (panel, Settings). */
interface UserScripts {
  execute(injection: {
    target: { tabId: number; frameIds: number[] };
    world: "MAIN";
    injectImmediately: boolean;
    js: { code: string }[];
  }): Promise<{ result?: unknown; error?: unknown }[]>;
}

/**
 * Run code the browser compiles itself, which a page's Content-Security-Policy does not cover.
 * Null when the user did not allow it (or the browser has no such API).
 */
async function strictEval(tabId: number, code: string, frameId: number): Promise<Envelope | null> {
  const api = (chrome as unknown as { userScripts?: UserScripts }).userScripts;
  if (!inFirefox() || !api?.execute) return null;
  // the envelope, or why the browser would not compile the code (nothing ran then)
  const run = async (body: string): Promise<Envelope | string> => {
    const js = [{ code: `(${pageEval.toString()})("", async () => ${body})` }];
    const target = { tabId, frameIds: [frameId] };
    const [res] = await untilReplaced(tabId, api.execute({ target, world: "MAIN", injectImmediately: true, js }));
    if (typeof res?.result === "string") return JSON.parse(res.result) as Envelope;
    const why = res?.error as { message?: string } | string | undefined;
    return String((typeof why === "object" ? why?.message : why) ?? "no result");
  };
  // as in pageEval: an expression, else a block of statements; never the second after the first has run
  let r = await run(`(${code}\n)`);
  if (typeof r === "string") r = await run(`{${code}\n}`);
  return typeof r === "string" ? { ok: false, error: r } : r;
}

/** Evaluate JS in the page (MAIN world); falls back to CDP when the page's CSP forbids eval. */
export async function evalInTab(tabId: number, code: string, frameId = 0): Promise<unknown> {
  let env: Envelope;
  try {
    const [res] = await untilReplaced(
      tabId,
      chrome.scripting.executeScript({
        target: { tabId, frameIds: [frameId] },
        world: "MAIN",
        func: pageEval,
        args: [code],
      }),
    );
    env = JSON.parse(String(res?.result ?? '{"ok":false,"error":"no result"}'));
  } catch (e) {
    throw new HelmError("EVAL_FAILED", `Could not run script: ${String((e as Error).message ?? e)}`);
  }
  if (!env.ok && env.csp) env = (await strictEval(tabId, code, frameId).catch(() => null)) ?? env;
  if (!env.ok && env.csp) {
    // Auto deep mode already allows the debugger, so use it instead of failing on a CSP page.
    if (frameId === 0 && !isAttached(tabId) && deepSupported() && store.deepAllowed((await chrome.tabs.get(tabId).catch(() => null))?.url))
      await enableDeep(tabId);
    if (!isAttached(tabId) || frameId !== 0)
      throw new HelmError(
        "EVAL_FAILED",
        `The page's Content-Security-Policy blocks eval: ${env.error}`,
        deepSupported()
          ? "browser_read, browser_extract and browser_inspect work here without scripts. If you do need one, enable deep mode (browser_deep_mode) and retry."
          : 'The user can allow it once: Helm panel, Settings, "Scripts on strict pages". Without it, read the page with browser_read, browser_extract or browser_inspect, and act on refs.',
      );
    type CdpEval = {
      result: { value?: unknown; description?: string; type: string };
      exceptionDetails?: { text: string; exception?: { description?: string } };
    };
    const evaluate = (expression: string) =>
      cdp<CdpEval>(tabId, "Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    // pageEval accepts a bare expression or a statement block. Mirror that here: the
    // statement form is only tried if the expression wrap did not parse.
    let r = await evaluate(`(async () => (${code}\n))()`);
    const syntaxError = r.exceptionDetails?.exception?.description ?? r.exceptionDetails?.text ?? "";
    if (r.exceptionDetails && /SyntaxError/.test(syntaxError)) r = await evaluate(`(async () => {${code}\n})()`);
    if (r.exceptionDetails) throw new HelmError("EVAL_FAILED", r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value ?? r.result.description ?? (r.result.type === "undefined" ? undefined : null);
  }
  if (!env.ok) throw new HelmError("EVAL_FAILED", env.error ?? "Script failed", "Fix the script; the error above is from the page.");
  return env.value === undefined ? undefined : JSON.parse(env.value);
}
