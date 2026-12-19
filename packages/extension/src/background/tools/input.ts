import { HelmError, isRiskyLabel, shortUrl, truncate } from "@helm/shared";
import { markSecret } from "../core/documents.ts";
import { store } from "../core/store.ts";
import { requestApproval } from "../services/approvals.ts";
import { trustedClick, trustedDrag, trustedKey, trustedMove, trustedText } from "../services/deep/input.ts";
import { getTab, send } from "../services/page.ts";
import { secretFor } from "../services/secrets.ts";
import { act, ok, sleep, type Target, target, targetName, wantsTrusted } from "./common.ts";
import { type Ctx, say, type ToolSpecs } from "./types.ts";

async function guardRisky(ctx: Ctx, frameId: number, t: Target, verb: string): Promise<void> {
  if (!store.settings.confirmRisky) return;
  const d = await send(ctx.tabId, frameId, "describe", t).catch(() => null);
  if (!d || !isRiskyLabel(d.name)) return;
  const decision = await requestApproval("risky", ctx.tabId, {
    agent: ctx.agent,
    signal: ctx.signal,
    reason: `${verb} ${d.role} "${truncate(d.name, 60)}"`,
  });
  if (decision === "deny") throw new HelmError("DENIED", `The user did not allow: ${verb} "${d.name}".`);
}

/** Demo mode types and clicks at a human pace unless the call says otherwise. */
const defaultPace = () => (store.settings.mode === "demo" ? "natural" : "fast");

export const inputTools = {
  browser_click: {
    describe: (a) => {
      const what = a.x !== undefined && !targetName(a) ? `at ${a.x},${a.y}` : targetName(a);
      return say(`Clicking ${what}`, `Clicked ${what}`);
    },
    scope: "tab",
    async run(a, ctx) {
      const { frameId, t } = target(a);
      const hasTarget = Boolean(t.ref || t.selector || t.label);
      if (hasTarget) await guardRisky(ctx, frameId, t, "Click");
      const pace = a.pace ?? defaultPace();
      const trusted = await wantsTrusted(ctx, a.trusted, frameId);
      if (trusted) {
        let x = a.x ?? 0;
        let y = a.y ?? 0;
        let name = `${x},${y}`;
        let step: { role: string; name: string } | undefined;
        if (hasTarget) {
          const loc = await send(ctx.tabId, frameId, "locate", { ...t, fx: "Click" });
          x = loc.x;
          y = loc.y;
          name = `${loc.role} "${truncate(loc.name, 50)}"`;
          step = { role: loc.role, name: loc.name };
        } else await send(ctx.tabId, 0, "fx", { x, y, label: "Click" }).catch(() => {});
        await trustedClick(ctx.tabId, x, y, { button: a.button, clickCount: a.clickCount, modifiers: a.modifiers, pace });
        const r = await act(ctx, "idle", {}, { snapshot: a.snapshot, step });
        return ok(`Clicked ${name} (trusted${pace === "natural" ? ", natural pace" : ""}).\n${r.text}`, `Clicked ${name}`);
      }
      const r = await act(
        ctx,
        hasTarget ? "click" : "clickAt",
        { ...t, x: a.x, y: a.y, button: a.button, clickCount: a.clickCount, modifiers: a.modifiers, natural: pace === "natural" },
        { frameId, snapshot: a.snapshot },
      );
      // the page left before it could describe what was clicked: name it as the call did
      return ok(r.text, r.data?.summary ?? (r.navigated ? `Clicked ${targetName(a) || "the page"} · page navigated` : undefined));
    },
  },

  browser_type: {
    describe: (a) => say(`Typing into ${targetName(a)}`, `Typed into ${targetName(a)}`),
    scope: "tab",
    caps: (a) => (a.secret !== undefined ? ["secret"] : []),
    async run(a, ctx) {
      const { frameId, t } = target(a);
      if (a.submit) await guardRisky(ctx, frameId, t, "Submit");
      const pace = a.pace ?? defaultPace();
      // a secret is typed by name: its value goes to the page and nowhere else
      const secret = a.secret === undefined ? undefined : secretFor(a.secret, await typingUrls(ctx.tabId, frameId));
      const text = secret ? secret.value : (a.text ?? "");
      const hidden = secret !== undefined;
      // the page checks its own address again when it takes the value, and masks the field from then on
      const secretSites = secret ? { secretSites: secret.sites } : {};
      // text cannot be scrubbed out of pixels: from here until this page is left, Helm takes no pictures of it
      if (hidden) markSecret(ctx.tabId, ctx.url);
      const trusted = await wantsTrusted(ctx, a.trusted, frameId);
      if (trusted) {
        const loc = await send(ctx.tabId, frameId, "typeFocus", { ...t, clear: a.clear !== false, ...secretSites });
        // trusted keys go to whatever has focus: make sure the tab did not move on after the field was focused
        if (a.secret !== undefined) secretFor(a.secret, await typingUrls(ctx.tabId, frameId));
        await trustedText(ctx.tabId, text, pace);
        if (a.submit) await trustedKey(ctx.tabId, "Enter");
        const r = await act(ctx, "idle", {}, { snapshot: a.snapshot, step: loc.target });
        const shown = hidden ? `the secret "${a.secret}"` : loc.sensitive ? "•••" : `"${truncate(text, 40)}"`;
        return {
          text: `Typed ${shown} into ${loc.role} "${truncate(loc.name, 40)}" (trusted${pace === "natural" ? ", natural pace" : ""})${a.submit ? " and pressed Enter" : ""}.\n${r.text}`,
          summary: `Typed ${shown} into "${truncate(loc.name, 40)}"`,
          safeArgs: loc.sensitive && !hidden ? { ...a, text: "•••" } : undefined,
        };
      }
      const r = await act(
        ctx,
        "type",
        {
          ...t,
          text,
          clear: a.clear !== false,
          submit: Boolean(a.submit),
          natural: pace === "natural",
          ...(hidden ? { shownAs: `the secret "${a.secret}"` } : {}),
          ...secretSites,
        },
        { frameId, snapshot: a.snapshot },
      );
      return { text: r.text, summary: r.data?.summary, safeArgs: r.data?.sensitive && !hidden ? { ...a, text: "•••" } : undefined };
    },
  },

  browser_press: {
    describe: (a) => say(`Pressing ${a.key}`, `Pressed ${a.key}`),
    scope: "tab",
    async run(a, ctx) {
      const { frameId, t } = target({ ref: a.ref });
      const trusted = await wantsTrusted(ctx, a.trusted, frameId);
      if (trusted) {
        if (t.ref) await send(ctx.tabId, frameId, "focus", t);
        for (let i = 0; i < (a.repeat ?? 1); i++) await trustedKey(ctx.tabId, a.key);
        const r = await act(ctx, "idle", {}, { snapshot: a.snapshot, step: { role: "key", name: a.key } });
        return ok(`Pressed ${a.key}${(a.repeat ?? 1) > 1 ? ` ×${a.repeat}` : ""} (trusted).\n${r.text}`, `Pressed ${a.key}`);
      }
      const r = await act(
        ctx,
        "press",
        { key: a.key, ...t, repeat: a.repeat },
        { frameId, snapshot: a.snapshot, step: { role: "key", name: a.key } },
      );
      return ok(r.text, r.data?.summary);
    },
  },

  browser_scroll: {
    describe: (a) => {
      const what = a.to ? `to ${a.to}` : a.ref && !a.direction ? `to ${a.ref}` : (a.direction ?? "down");
      return say(`Scrolling ${what}`, `Scrolled ${what}`);
    },
    scope: "tab",
    async run(a, ctx) {
      const { frameId, t } = target({ ref: a.ref });
      const c = a.container ? target({ ref: a.container }) : null;
      const r = await act(
        ctx,
        "scroll",
        { direction: a.direction, amount: a.amount, to: a.to, ref: t.ref, container: c?.t.ref },
        { frameId: c?.frameId ?? frameId, snapshot: a.snapshot },
      );
      return ok(r.text, r.data?.summary);
    },
  },

  browser_hover: {
    describe: (a) => say(`Hovering ${targetName(a)}`, `Hovered ${targetName(a)}`),
    scope: "tab",
    async run(a, ctx) {
      const { frameId, t } = target(a);
      if (await wantsTrusted(ctx, a.trusted, frameId)) {
        const loc = await send(ctx.tabId, frameId, "locate", { ...t, fx: "Hover" });
        await trustedMove(ctx.tabId, loc.x, loc.y);
        const r = await act(ctx, "idle", {}, { snapshot: a.snapshot });
        return ok(`Hovered ${loc.role} "${truncate(loc.name, 50)}" (trusted).\n${r.text}`, `Hovered "${truncate(loc.name, 40)}"`);
      }
      const r = await act(ctx, "hover", t, { frameId, snapshot: a.snapshot });
      const note =
        "Note: synthetic hover runs mouse event handlers but cannot trigger CSS :hover; if a hover menu did not open, retry with trusted:true (deep mode).";
      const [head, ...rest] = r.text.split("\n");
      return ok([head, note, ...rest].join("\n"), r.data?.summary);
    },
  },

  browser_select: {
    describe: (a) => say(`Selecting ${a.values.join(", ")}`, `Selected ${a.values.join(", ")}`),
    scope: "tab",
    async run(a, ctx) {
      const { frameId, t } = target(a);
      const r = await act(ctx, "select", { ...t, values: a.values }, { frameId, snapshot: a.snapshot });
      return ok(r.text, r.data?.summary);
    },
  },

  browser_focus: {
    describe: (a) => say(`Focusing ${targetName(a)}`, `Focused ${targetName(a)}`),
    scope: "tab",
    async run(a, ctx) {
      const { frameId, t } = target(a);
      const r = await act(ctx, "focus", t, { frameId, snapshot: false });
      return ok(r.text, r.data?.summary);
    },
  },

  browser_drag: {
    describe: (a) => {
      const what = `${a.from}${a.to ? ` to ${a.to}` : ""}`;
      return say(`Dragging ${what}`, `Dragged ${what}`);
    },
    scope: "tab",
    async run(a, ctx) {
      const from = target({ ref: a.from });
      const to = a.to ? target({ ref: a.to }) : null;
      if (to && to.frameId !== from.frameId) throw new HelmError("UNSUPPORTED", "Dragging between frames is not supported.");
      if (!to && (a.toX === undefined || a.toY === undefined)) throw new HelmError("INVALID_ARGS", "Give to (a ref) or toX + toY.");
      if (await wantsTrusted(ctx, a.trusted, from.frameId)) {
        const p1 = await send(ctx.tabId, from.frameId, "locate", { ...from.t, fx: "Drag" });
        const p2 = to
          ? await send(ctx.tabId, to.frameId, "locate", { ...to.t, noScroll: true })
          : { x: a.toX ?? 0, y: a.toY ?? 0, name: `${a.toX},${a.toY}` };
        await trustedDrag(ctx.tabId, p1, p2);
        const r = await act(ctx, "idle", {}, { snapshot: a.snapshot });
        return ok(`Dragged "${truncate(p1.name, 40)}" to "${truncate(p2.name, 40)}" (trusted).\n${r.text}`);
      }
      const r = await act(
        ctx,
        "drag",
        { from: from.t.ref ?? a.from, to: to?.t.ref, toX: a.toX, toY: a.toY },
        { frameId: from.frameId, snapshot: a.snapshot },
      );
      return ok(r.text, r.data?.summary);
    },
  },

  browser_upload: {
    describe: (a) => say(`Uploading to ${targetName(a)}`, `Uploaded to ${targetName(a)}`),
    redact: (a) => ({ ...a, files: a.files?.map((f) => ({ name: f.name, bytes: Math.round((f.base64.length * 3) / 4) })) }),
    scope: "tab",
    async run(a, ctx) {
      const { frameId, t } = target(a);
      const files = a.files ?? [];
      const r = await act(ctx, "upload", { ...t, files }, { frameId, snapshot: a.snapshot, timeoutMs: 30_000 });
      return ok(r.text, r.data?.summary);
    },
  },

  browser_clipboard: {
    describe: (a) =>
      a.action === "read" ? say("Reading the clipboard", "Read the clipboard") : say("Writing to the clipboard", "Wrote to the clipboard"),
    redact: (a) => (a.text === undefined ? a : { ...a, text: `${a.text.length} chars` }),
    scope: "none",
    async run(a) {
      await ensureOffscreen();
      if (a.action === "write") {
        if (a.text === undefined) throw new HelmError("INVALID_ARGS", "write needs text.");
        const r = (await chrome.runtime.sendMessage({ helmOffscreen: 1, op: "write", text: a.text })) as { ok: boolean; error?: string };
        if (!r?.ok) throw new HelmError("UNSUPPORTED", `Clipboard write failed: ${r?.error ?? "unknown"}`);
        return ok(`Copied ${a.text.length} chars to the clipboard.`, "Wrote to the clipboard");
      }
      const r = (await chrome.runtime.sendMessage({ helmOffscreen: 1, op: "read" })) as { ok: boolean; text?: string; error?: string };
      if (!r?.ok) throw new HelmError("UNSUPPORTED", `Clipboard read failed: ${r?.error ?? "unknown"}`);
      return ok(
        r.text ? `Clipboard (${r.text.length} chars):\n${r.text}` : "The clipboard is empty (or holds no text).",
        "Read the clipboard",
      );
    },
  },

  browser_download: {
    describe: (a) =>
      a.action === "save"
        ? say(`Saving ${shortUrl(a.url ?? "")}`, `Saved ${shortUrl(a.url ?? "")}`)
        : a.action === "wait"
          ? say("Waiting for a download", "Waited for a download")
          : say("Listing downloads", "Listed downloads"),
    scope: "none",
    async run(a, ctx) {
      const fmt = (d: chrome.downloads.DownloadItem) =>
        `[${d.id}] ${d.state}${d.error ? ` (${d.error})` : ""} · ${d.filename || "(pending)"} · ${shortUrl(d.finalUrl || d.url, 70)} · ${d.totalBytes > 0 ? `${Math.round(d.totalBytes / 1024)} KB` : "?"}`;
      if (a.action === "list") {
        const items = await chrome.downloads.search({ limit: 20, orderBy: ["-startTime"] });
        return ok(items.length ? items.map(fmt).join("\n") : "No downloads yet.");
      }
      let id = a.id;
      if (a.action === "save") {
        if (!a.url) throw new HelmError("INVALID_ARGS", "save needs url.");
        id = await chrome.downloads.download({ url: a.url, filename: a.filename, conflictAction: "uniquify", saveAs: false });
      }
      const timeout = a.timeoutMs ?? 60_000;
      const startedAfter = Date.now();
      const deadline = Date.now() + timeout;
      for (;;) {
        let item: chrome.downloads.DownloadItem | undefined;
        if (id !== undefined) [item] = await chrome.downloads.search({ id });
        else {
          const [latest] = await chrome.downloads.search({
            limit: 1,
            orderBy: ["-startTime"],
            startedAfter: new Date(startedAfter - 1000).toISOString(),
          });
          item = latest;
          if (item) id = item.id;
        }
        if (item && item.state !== "in_progress") {
          if (item.state === "interrupted") throw new HelmError("NAVIGATION_FAILED", `Download ${item.id} failed: ${item.error}`);
          return ok(`Download complete:\n${fmt(item)}`, `Downloaded ${item.filename.split("/").pop()}`);
        }
        if (Date.now() > deadline) throw new HelmError("TIMEOUT", item ? `Download still running:\n${fmt(item)}` : "No download started.");
        await sleep(250, ctx.signal);
      }
    },
  },
} satisfies ToolSpecs;

let offscreenReady: Promise<void> | null = null;
async function ensureOffscreen(): Promise<void> {
  if (!chrome.offscreen) throw new HelmError("UNSUPPORTED", "Clipboard access needs the offscreen API (Chrome 109+).");
  offscreenReady ??= (async () => {
    const has = await chrome.offscreen.hasDocument?.().catch(() => false);
    if (!has)
      await chrome.offscreen.createDocument({
        url: "offscreen.html",
        reasons: [chrome.offscreen.Reason.CLIPBOARD],
        justification: "Read/write the clipboard for the agent's browser_clipboard tool",
      });
  })().catch((e) => {
    offscreenReady = null;
    if (!/single offscreen/i.test(String(e))) throw e;
  });
  return offscreenReady;
}

/** The pages a typed value reaches: the tab, and the frame when the field is inside one. */
async function typingUrls(tabId: number, frameId: number): Promise<(string | undefined)[]> {
  const urls = [(await getTab(tabId)).url];
  if (frameId !== 0) urls.push((await chrome.webNavigation.getFrame({ tabId, frameId }).catch(() => null))?.url);
  return urls;
}
