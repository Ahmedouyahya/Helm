import { formatError, HelmError, shortUrl, toErrorShape, truncate } from "@helm/shared";
import { asHelmError } from "../core/cancellation.ts";
import { deepNeeded, deepSupported } from "../core/firefox.ts";
import { store } from "../core/store.ts";
import { textToBase64 } from "../services/base64.ts";
import { cdp, enableDomain, isAttached } from "../services/cdp.ts";
import { interceptRules } from "../services/deep/intercept.ts";
import { clearLog, entries, fillBodies, filterEntries, startCapture, stopCapture, toHar } from "../services/network.ts";
import { getTab, pageAfter, viewer } from "../services/page.ts";
import { injectHooks } from "../services/tabs.ts";
import { assertWebUrl, guardScript, ok } from "./common.ts";
import { byAction, say, type ToolSpecs } from "./types.ts";

const PRESETS = {
  offline: { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 },
  "slow-3g": { offline: false, latency: 400, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8 },
  "fast-3g": { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 },
  "4g": { offline: false, latency: 40, downloadThroughput: (9 * 1024 * 1024) / 8, uploadThroughput: (3 * 1024 * 1024) / 8 },
  none: { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
} as const;

const DEVICES = {
  "iphone-15": {
    width: 393,
    height: 852,
    deviceScaleFactor: 3,
    mobile: true,
    ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  },
  "pixel-8": {
    width: 412,
    height: 915,
    deviceScaleFactor: 2.625,
    mobile: true,
    ua: "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36",
  },
  ipad: {
    width: 820,
    height: 1180,
    deviceScaleFactor: 2,
    mobile: true,
    ua: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  },
  "desktop-1080": { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false, ua: "" },
} as const;

function ms(e: { started: number; ended?: number }): string {
  return e.ended ? `${Math.max(0, Math.round(e.ended - e.started))}ms` : "pending";
}

export const powerTools = {
  browser_network: {
    describe: (a) =>
      byAction(a.action, {
        start: ["Starting network capture", "Started network capture"],
        stop: ["Stopping network capture", "Stopped network capture"],
        clear: ["Clearing the network log", "Cleared the network log"],
        har: ["Exporting a HAR", "Exported a HAR"],
        dump: ["Reading the network log", "Read the network log"],
      }),
    scope: "tab",
    changes: false,
    async run(a, ctx) {
      const tabId = ctx.tabId;
      switch (a.action) {
        case "start":
          await startCapture(tabId);
          return ok(
            `Recording network for tab ${tabId} (${isAttached(tabId) ? "deep mode: headers, timings, bodies" : `metadata via webRequest${deepSupported() ? "; enable deep mode for response bodies" : ""}`}). Reload or act, then use action "dump".`,
            "Started network capture",
          );
        case "stop":
          stopCapture(tabId);
          return ok(`Stopped recording. ${entries(tabId).length} request(s) kept; "dump" still works.`);
        case "clear":
          clearLog(tabId);
          return ok("Cleared the network log.");
        case "har": {
          if (!a.path) throw new HelmError("INVALID_ARGS", "har needs path (absolute).");
          const list = filterEntries(entries(tabId), a);
          await fillBodies(tabId, list);
          const tab = await getTab(tabId);
          const har = JSON.stringify(toHar(list, tab.title ?? ""), null, 1);
          return {
            text: `HAR with ${list.length} entries.`,
            files: [{ path: a.path, base64: textToBase64(har) }],
            summary: `Exported HAR (${list.length} entries)`,
          };
        }
        default: {
          if (!store.peek(tabId)?.netCapture && !entries(tabId).length)
            return ok('Not recording. Call browser_network {action:"start"} first, then act or reload.');
          let list = filterEntries(entries(tabId), a);
          const limit = a.limit ?? 100;
          const total = list.length;
          list = list.slice(-limit);
          if (a.includeBodies) {
            if (!isAttached(tabId))
              throw deepNeeded("Response bodies need deep mode.", "Call browser_deep_mode {enable:true}, then start capture again.");
            await fillBodies(tabId, list);
          }
          if (!list.length) return ok("No matching requests.");
          const lines = list.map((e) => {
            const head = `${e.method} ${e.status ?? (e.failed ? "ERR" : "…")} ${e.type} ${truncate(e.url, 140)} · ${ms(e)}${e.size ? ` · ${Math.round(e.size / 102.4) / 10} KB` : ""}${e.failed ? ` · ${e.failed}` : ""}${e.mocked ? ` · ${e.mocked}` : ""}${e.fromCache ? " · cache" : ""}`;
            if (!a.includeBodies) return head;
            const parts = [head];
            if (e.postData) parts.push(`  request body: ${truncate(e.postData, 1000)}`);
            if (e.body) parts.push(`  response body: ${truncate(e.body, 4000)}`);
            return parts.join("\n");
          });
          return ok(
            `${total > list.length ? `(last ${list.length} of ${total})\n` : ""}${lines.join("\n")}`,
            `Dumped ${list.length} request(s)`,
          );
        }
      }
    },
  },

  browser_intercept: {
    describe: (a) =>
      byAction(a.action, {
        add: ["Adding an intercept rule", "Added an intercept rule"],
        remove: ["Removing an intercept rule", "Removed an intercept rule"],
        clear: ["Clearing intercept rules", "Cleared intercept rules"],
        list: ["Listing intercept rules", "Listed intercept rules"],
      }),
    scope: "tab",
    caps: ["script"],
    async run(a, ctx) {
      const tabId = ctx.tabId;
      if (a.action === "add" && a.rule) {
        const r = await interceptRules.add(tabId, a.rule);
        return ok(
          `Rule ${r.id}: ${r.do} ${r.url}${r.do === "mock" ? ` → ${r.status ?? 200} ${r.contentType ?? "application/json"}` : r.do === "redirect" ? ` → ${r.redirectUrl}` : ""}`,
          `Added ${r.do} rule for ${truncate(r.url, 40)}`,
        );
      }
      if (a.action === "remove" && a.id) {
        if (!(await interceptRules.remove(tabId, a.id))) throw new HelmError("INVALID_ARGS", `No rule ${a.id}.`);
        return ok(`Removed rule ${a.id}.`);
      }
      if (a.action === "clear") {
        await interceptRules.clear(tabId);
        return ok("Cleared all interception rules.");
      }
      const list = interceptRules.list(tabId);
      return ok(
        list.length
          ? list.map((r) => `${r.id}: ${r.do} ${r.url} (${r.hits} hit${r.hits === 1 ? "" : "s"})`).join("\n")
          : "No interception rules.",
      );
    },
  },

  browser_throttle: {
    describe: (a) => say(`Throttling the network (${a.preset ?? "custom"})`, `Throttled the network (${a.preset ?? "custom"})`),
    scope: "tab",
    changes: false,
    async run(a, ctx) {
      await enableDomain(ctx.tabId, "Network");
      const base = a.preset ? PRESETS[a.preset] : PRESETS.none;
      const cond = {
        offline: base.offline,
        latency: a.latencyMs ?? base.latency,
        downloadThroughput: a.downloadKbps !== undefined ? (a.downloadKbps * 1024) / 8 : base.downloadThroughput,
        uploadThroughput: a.uploadKbps !== undefined ? (a.uploadKbps * 1024) / 8 : base.uploadThroughput,
      };
      await cdp(ctx.tabId, "Network.emulateNetworkConditions", cond);
      return ok(
        a.preset === "none" && a.latencyMs === undefined
          ? "Network throttling off."
          : `Network: ${a.preset ?? "custom"} (latency ${cond.latency} ms${cond.offline ? ", offline" : ""}).`,
      );
    },
  },

  browser_emulate: {
    describe: (a) =>
      a.reset
        ? say("Resetting emulation", "Reset emulation")
        : say(`Emulating ${a.device ?? "device settings"}`, `Emulated ${a.device ?? "device settings"}`),
    scope: "tab",
    // a permission is granted to the site itself
    changes: (a) => Boolean(a.permissions?.length),
    async run(a, ctx) {
      const t = ctx.tabId;
      const done: string[] = [];
      if (a.reset) {
        await cdp(t, "Emulation.clearDeviceMetricsOverride").catch(() => {});
        await cdp(t, "Emulation.setUserAgentOverride", { userAgent: "" }).catch(() => {});
        await cdp(t, "Emulation.setTouchEmulationEnabled", { enabled: false }).catch(() => {});
        await cdp(t, "Emulation.setEmulatedMedia", { features: [] }).catch(() => {});
        await cdp(t, "Emulation.clearGeolocationOverride").catch(() => {});
        await cdp(t, "Emulation.setLocaleOverride", {}).catch(() => {});
        await cdp(t, "Emulation.setTimezoneOverride", { timezoneId: "" }).catch(() => {});
        return ok("Emulation reset.");
      }
      const dev = a.device ? DEVICES[a.device] : undefined;
      if (dev || a.width || a.height) {
        const width = a.width ?? dev?.width ?? 0;
        const height = a.height ?? dev?.height ?? 0;
        await cdp(t, "Emulation.setDeviceMetricsOverride", {
          width,
          height,
          deviceScaleFactor: a.deviceScaleFactor ?? dev?.deviceScaleFactor ?? 0,
          mobile: a.mobile ?? dev?.mobile ?? false,
          screenWidth: width,
          screenHeight: height,
        });
        done.push(`viewport ${width}×${height}`);
      }
      const ua = a.userAgent ?? dev?.ua;
      if (ua) {
        await cdp(t, "Emulation.setUserAgentOverride", { userAgent: ua });
        done.push("user agent");
      }
      if (a.touch !== undefined || dev?.mobile) {
        await cdp(t, "Emulation.setTouchEmulationEnabled", { enabled: a.touch ?? true, maxTouchPoints: 5 });
        done.push(`touch ${(a.touch ?? true) ? "on" : "off"}`);
      }
      if (a.locale) {
        await cdp(t, "Emulation.setLocaleOverride", { locale: a.locale });
        done.push(`locale ${a.locale}`);
      }
      if (a.timezone) {
        await cdp(t, "Emulation.setTimezoneOverride", { timezoneId: a.timezone });
        done.push(`timezone ${a.timezone}`);
      }
      const features: { name: string; value: string }[] = [];
      if (a.colorScheme) features.push({ name: "prefers-color-scheme", value: a.colorScheme === "no-preference" ? "" : a.colorScheme });
      if (a.reducedMotion !== undefined)
        features.push({ name: "prefers-reduced-motion", value: a.reducedMotion ? "reduce" : "no-preference" });
      if (features.length) {
        await cdp(t, "Emulation.setEmulatedMedia", { features });
        done.push(features.map((f) => `${f.name}: ${f.value || "default"}`).join(", "));
      }
      if (a.geolocation) {
        await cdp(t, "Emulation.setGeolocationOverride", { ...a.geolocation, accuracy: a.geolocation.accuracy ?? 10 });
        done.push(`geolocation ${a.geolocation.latitude},${a.geolocation.longitude}`);
      }
      if (a.permissions?.length) {
        const tab = await getTab(t);
        try {
          await cdp(t, "Browser.grantPermissions", { origin: new URL(tab.url ?? "").origin, permissions: a.permissions });
          done.push(`permissions ${a.permissions.join(", ")}`);
        } catch (e) {
          done.push(`permissions not granted (${toErrorShape(e).message})`);
        }
      }
      if (!done.length)
        return ok(
          "Nothing to emulate; pass device, width/height, userAgent, locale, timezone, colorScheme, reducedMotion, geolocation, touch or permissions.",
        );
      return ok(`Emulating: ${done.join(" · ")}. Reload if the page only reads these on load.`, `Emulating ${a.device ?? done[0]}`);
    },
  },

  browser_dialogs: {
    describe: (a) =>
      a.policy || a.action === "set" ? say("Setting the dialog policy", "Set the dialog policy") : say("Listing dialogs", "Listed dialogs"),
    scope: "tab",
    // an accepted "Really delete?" is an answer to the site
    changes: (a) => Boolean(a.policy) || a.action === "set",
    async run(a, ctx) {
      const m = store.meta(ctx.tabId);
      if (a.policy || a.action === "set") {
        m.dialogPolicy = a.policy ?? m.dialogPolicy ?? store.settings.dialogPolicy;
        if (a.promptText !== undefined) m.promptText = a.promptText;
        store.changed();
        await injectHooks(ctx.tabId);
        return ok(
          `Dialogs on tab ${ctx.tabId}: ${m.dialogPolicy}${a.promptText !== undefined ? ` (prompt answer "${a.promptText}")` : ""}.`,
        );
      }
      const [r] = await chrome.scripting
        .executeScript({
          target: { tabId: ctx.tabId, frameIds: [0] },
          world: "MAIN",
          func: () =>
            JSON.stringify(
              (window as unknown as Record<symbol, { dialogs: unknown[] } | undefined>)[Symbol.for("helm.hooks")]?.dialogs ?? [],
            ),
        })
        .catch(() => [{ result: "[]" }]);
      const list = JSON.parse(String(r?.result ?? "[]")) as { type: string; message: string; at: number; handled: string }[];
      const policy = m.dialogPolicy ?? store.settings.dialogPolicy;
      if (!list.length) return ok(`No dialogs on this page yet. Policy: ${policy}.`);
      return ok(
        `Policy: ${policy}\n${list.map((d) => `${new Date(d.at).toISOString().slice(11, 19)} ${d.type}("${truncate(d.message, 120)}") → ${d.handled}`).join("\n")}`,
      );
    },
  },

  browser_cdp: {
    describe: (a) => say(`Sending CDP ${a.method}`, `Sent CDP ${a.method}`),
    scope: "tab",
    caps: ["script"],
    async run(a, ctx) {
      const blocked = blockedCdpMethod(a.method, a.params);
      if (blocked) throw new HelmError("DENIED", `${a.method} is not available through browser_cdp: ${blocked}`);
      if (store.settings.confirmRisky && /^Input\.(?!setIgnore)/.test(a.method))
        throw new HelmError(
          "DENIED",
          `${a.method} is not available while the user is asked before risky clicks.`,
          "Use browser_click, browser_press or browser_type with trusted:true.",
        );
      await guardScript(ctx, stringsIn(a.params).join("\n"));
      const r = await cdp(ctx.tabId, a.method, a.params ?? {});
      const text = JSON.stringify(r, null, 1);
      return ok(text.length > 60_000 ? `${text.slice(0, 60_000)}\n… [truncated]` : text, `CDP ${a.method}`);
    },
  },

  browser_batch: {
    describe: (a) => say(`Running ${a.steps.length} steps`, `Ran ${a.steps.length} steps`),
    redact: (a) => ({ ...a, steps: a.steps.length }),
    scope: "tab",
    changes: false,
    async run(a, ctx) {
      const lines: string[] = [];
      const stop = a.stopOnError !== false;
      let failed = 0;
      let firstError: ReturnType<typeof toErrorShape> | null = null;
      const n = a.steps.length;
      const nested = a.steps.findIndex((s) => s.tool === "browser_batch");
      if (nested >= 0) throw new HelmError("INVALID_ARGS", `Step ${nested + 1}: batches cannot be nested.`);
      for (const [i, step] of a.steps.entries()) {
        // Stop, takeover or a cancel ends the batch between steps, even with stopOnError:false
        if (ctx.signal.aborted) throw asHelmError(ctx.signal.reason);
        // steps skip their own snapshot: the batch appends one at the end
        const args: Record<string, unknown> = { snapshot: false, ...(step.args ?? {}) };
        ctx.summary(`Step ${i + 1}/${n}: ${step.tool.replace(/^browser_/, "")}`);
        try {
          const r = await ctx.run(step.tool, args);
          lines.push(`${i + 1}. ✓ ${step.tool} - ${truncate(r.summary ?? r.text.split("\n")[0] ?? "", 160)}`);
        } catch (e) {
          failed++;
          if (ctx.signal.aborted) throw asHelmError(ctx.signal.reason);
          const shape = toErrorShape(e);
          firstError ??= shape;
          lines.push(`${i + 1}. ✗ ${step.tool} - ${formatError(shape).replace(/\n/g, " ")}`);
          if (stop) {
            lines.push(`Stopped after step ${i + 1} of ${n}.`);
            break;
          }
        }
      }
      let snap = "";
      try {
        snap = await pageAfter(ctx.tabId, viewer(ctx));
      } catch (e) {
        snap = `(no snapshot: ${toErrorShape(e).message})`;
      }
      const tab = await getTab(ctx.tabId).catch(() => null);
      const text = `${lines.join("\n")}\n\n${snap}`;
      if (failed && stop && firstError)
        throw new HelmError(
          firstError.code,
          `Batch stopped at a failing step:\n${text}`,
          firstError.hint ?? "Fix the failing step and run the remaining steps.",
        );
      return ok(text, `Ran ${n} steps${failed ? ` (${failed} failed)` : ""} on ${shortUrl(tab?.url ?? "")}`);
    },
  },
} satisfies ToolSpecs;

/**
 * browser_cdp is the escape hatch, but it must not step outside Helm's consent model. Only domains
 * that act on this tab's own page are allowed. Storage, IndexedDB, CacheStorage, DOMStorage and
 * cookie methods take arbitrary origins; Target and Browser reach other tabs; Fetch would fight
 * browser_intercept and expose cookie headers. Network is allowed except cookies and loading
 * arbitrary resources. Returns why a method is refused, or null.
 */
const CDP_ALLOWED_DOMAINS = new Set([
  "Accessibility",
  "Animation",
  "Audits",
  "CSS",
  "Debugger",
  "DOM",
  "DOMDebugger",
  "DOMSnapshot",
  "Emulation",
  "HeapProfiler",
  "Input",
  "LayerTree",
  "Log",
  "Media",
  "Network",
  "Overlay",
  "Page",
  "Performance",
  "PerformanceTimeline",
  "Profiler",
  "Runtime",
  "Security",
  "Tracing",
  "WebAudio",
  "WebAuthn",
]);

/** Every text in the parameters, as it is: a script can be in any of them. */
function stringsIn(v: unknown): string[] {
  if (typeof v === "string") return [v];
  return v && typeof v === "object" ? Object.values(v).flatMap(stringsIn) : [];
}

/** Methods that would step around a check Helm makes elsewhere: files, downloads, pictures, page copies. */
const CDP_BYPASS: Record<string, string> = {
  "DOM.setFileInputFiles": "files go through browser_upload, which checks the paths.",
  "Page.setDownloadBehavior": "downloads go through browser_download, which keeps them in the downloads folder.",
  "Page.captureScreenshot": "pictures go through browser_screenshot, which covers private fields and follows the screen-view setting.",
  "Page.startScreencast": "pictures go through browser_screenshot, which covers private fields and follows the screen-view setting.",
  "Page.printToPDF": "PDFs go through browser_pdf, which covers private fields and follows the screen-view setting.",
  "Page.captureSnapshot": "page copies would carry form values; read the page with browser_snapshot or browser_read.",
  "DOMSnapshot.captureSnapshot": "page copies would carry form values; read the page with browser_snapshot or browser_read.",
  "DOMSnapshot.getSnapshot": "page copies would carry form values; read the page with browser_snapshot or browser_read.",
};

export function blockedCdpMethod(method: string, params?: Record<string, unknown>): string | null {
  const [domain = "", name = ""] = method.split(".");
  if (method === "Browser.getVersion") return null;
  if (CDP_BYPASS[method]) return CDP_BYPASS[method];
  if (method === "Input.dispatchDragEvent" && (params?.data as { files?: unknown[] } | undefined)?.files?.length)
    return "dropped files go through browser_upload, which checks the paths.";
  if (method === "Page.navigate" && typeof params?.url === "string") {
    try {
      assertWebUrl(params.url);
    } catch (e) {
      return (e as Error).message;
    }
  }
  if (!CDP_ALLOWED_DOMAINS.has(domain))
    return `the ${domain || "(none)"} domain reaches beyond this tab; only page-scoped domains (${[...CDP_ALLOWED_DOMAINS].join(", ")}) are available.`;
  if (/cookie/i.test(name)) return "cookies go through browser_cookies, which limits them to sites Helm may act on.";
  if (domain === "Network" && name === "loadNetworkResource") return "it loads arbitrary resources with the browser's credentials.";
  return null;
}
