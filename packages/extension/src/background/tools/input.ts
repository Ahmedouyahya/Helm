import {
  base64Size,
  formatBytes,
  HelmError,
  isRiskyLabel,
  parseChord,
  shortUrl,
  type ToolArgs,
  toErrorShape,
  truncate,
} from "@helm/shared";
import { type Allowed, covers } from "../../common/risk.ts";
import type { Located } from "../../content/actions/pointer.ts";
import type { OpResult } from "../../content/ops.ts";
import { markSecret } from "../core/documents.ts";
import { deepSupported } from "../core/firefox.ts";
import { originOf, store } from "../core/store.ts";
import { currentTab } from "../services/agent-tabs.ts";
import { requestApproval } from "../services/approvals.ts";
import { frameWith } from "../services/await.ts";
import { readClipboard, writeClipboard } from "../services/clipboard.ts";
import { trustedClick, trustedDrag, trustedKey, trustedMove, trustedText } from "../services/deep/input.ts";
import { cancelDownload, downloadLine, listDownloads, outcome, save, waitForDownload } from "../services/downloads.ts";
import { getTab, pageAfter, send, sendStable, viewer } from "../services/page.ts";
import { secretFor } from "../services/secrets.ts";
import { act, aim, normalizeUrl, ok, pageOf, type Target, target, targetName, wantsTrusted } from "./common.ts";
import { byAction, type Ctx, say, type ToolSpecs } from "./types.ts";

interface Checked {
  frameId: number;
  t: Target;
  /** the frame was looked up and what is in it was checked, so the action may go nowhere else */
  here?: boolean;
  /** set while the user is asked before risky clicks: what was looked at, and what they said yes to */
  allowed?: Allowed;
}
type Asked = { x?: number; y?: number; sends?: boolean; types?: boolean };

/** What an action would act on, and the frame it is in: found the way the action itself finds it. */
async function whatIs(ctx: Ctx, frameId: number, t: Target, o: Asked = {}): Promise<{ frameId: number } & OpResult<"describe">> {
  const look = async (f: number) => ({ frameId: f, ...(await sendStable(ctx.tabId, f, "describe", { ...t, ...o })) });
  try {
    return await look(frameId);
  } catch (e) {
    if (!(e instanceof HelmError) || e.code !== "ELEMENT_NOT_FOUND" || frameId || t.ref || !(t.label || t.selector)) throw e;
    const frame = await frameWith(ctx.tabId, { label: t.label, near: t.near, selector: t.selector }, 0, ctx.signal);
    if (!frame) throw e;
    return look(frame);
  }
}

/**
 * With "Ask before risky clicks" on: the user's yes for a button that pays or deletes. A target that cannot
 * be looked at is not acted on either, and the action then stays in the frame that was looked at.
 */
async function guardRisky(ctx: Ctx, at: Checked, verb: string, o: Asked = {}): Promise<Checked> {
  if (!store.settings.confirmRisky) return at;
  const d = await whatIs(ctx, at.frameId, at.t, o);
  const checked = { ...at, frameId: d.frameId, here: true };
  if (covers(at.allowed, d)) return { ...checked, allowed: at.allowed ?? { control: d.control, risky: [] } };
  const all = [...new Set(d.risky.map((r) => `"${truncate(r.name, 60)}"`))];
  const names = `${all.slice(0, 4).join(", ")}${all.length > 4 ? ` and ${all.length - 4} more` : ""}`;
  const page = await pageOf(ctx.tabId, d.frameId);
  const blind = d.frame && !d.names.some(isRiskyLabel);
  const decision = await requestApproval("risky", ctx.tabId, {
    agent: ctx.agent,
    signal: ctx.signal,
    reason: blind ? `${verb} something inside a frame. Helm cannot tell from outside what it is.` : `${verb} ${d.role} ${names}`,
  });
  if (decision === "deny") throw new HelmError("DENIED", `The user did not allow: ${verb} ${names}.`);
  // the yes is for exactly that: the same control, and nothing on it that the card did not say
  const now = await whatIs(ctx, d.frameId, at.t, o);
  const moved = (await pageOf(ctx.tabId, d.frameId)) !== page;
  if (moved || now.frameId !== d.frameId || now.control !== d.control || !now.risky.length || !covers(d, now))
    throw new HelmError("DENIED", "The page changed while the user was deciding, so nothing was done.", "Look at the page and ask again.");
  return { ...checked, allowed: { control: d.control, risky: d.risky } };
}

/**
 * Trusted input goes to what is under the point or has the focus, which may be something else than the target
 * that was checked: a cover over it, or a field the page moved the focus to. So that is looked at too.
 */
const guardReal = (ctx: Ctx, was: Checked, verb: string, o: Asked): Promise<Checked> =>
  guardRisky(ctx, { frameId: 0, t: {}, allowed: was.allowed }, verb, o);

/** Does this key press buttons? Read the way it is pressed, so that "Return" and "Spacebar" count. */
function presses(key: string): boolean {
  const k = parseChord(key).key.key;
  return k === "Enter" || k === " ";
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
      const checked = await guardRisky(ctx, await aim(ctx, a), "Click", { x: a.x, y: a.y });
      const { frameId, t, here } = checked;
      const hasTarget = Boolean(t.ref || t.selector || t.label);
      const pace = a.pace ?? defaultPace();
      const trusted = await wantsTrusted(ctx, a.trusted, frameId);
      if (trusted) {
        let x = a.x ?? 0;
        let y = a.y ?? 0;
        let name = `${x},${y}`;
        let step: Located["target"];
        if (hasTarget) {
          const loc = await send(ctx.tabId, frameId, "locate", { ...t, fx: "Click" });
          x = loc.x;
          y = loc.y;
          name = `${loc.role} "${truncate(loc.name, 50)}"`;
          step = loc.target;
        } else await send(ctx.tabId, 0, "fx", { x, y, label: "Click" }).catch(() => {});
        // looked at when the pointer is there, before each press: moving it may have changed what is under it
        let seen = checked;
        const before = async () => {
          seen = await guardReal(ctx, seen, "Click", { x, y });
        };
        await trustedClick(ctx.tabId, x, y, {
          button: a.button,
          clickCount: a.clickCount,
          modifiers: a.modifiers,
          pace,
          before: store.settings.confirmRisky ? before : undefined,
        });
        const r = await act(ctx, "idle", {}, { snapshot: a.snapshot, step, until: a.until });
        return ok(`Clicked ${name} (trusted${pace === "natural" ? ", natural pace" : ""}).\n${r.text}`, `Clicked ${name}`);
      }
      const r = await act(
        ctx,
        hasTarget ? "click" : "clickAt",
        {
          ...t,
          x: a.x,
          y: a.y,
          button: a.button,
          clickCount: a.clickCount,
          modifiers: a.modifiers,
          natural: pace === "natural",
          allowed: checked.allowed,
        },
        { frameId, here, snapshot: a.snapshot, until: a.until },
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
      const aimed = await aim(ctx, a);
      const checked: Checked = a.submit ? await guardRisky(ctx, aimed, "Submit", { sends: true, types: true }) : aimed;
      const { frameId, t, here } = checked;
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
      const loc = trusted ? await send(ctx.tabId, frameId, "typeFocus", { ...t, clear: a.clear !== false, ...secretSites }) : null;
      if (loc && !loc.whole) {
        // trusted keys go to whatever has focus: make sure the tab did not move on after the field was focused
        if (a.secret !== undefined) secretFor(a.secret, await typingUrls(ctx.tabId, frameId));
        await trustedText(ctx.tabId, text, pace);
        if (a.submit) {
          await guardReal(ctx, checked, "Submit", { sends: true });
          await trustedKey(ctx.tabId, "Enter");
        }
        const r = await act(ctx, "idle", {}, { snapshot: a.snapshot, step: loc.target, until: a.until });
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
          allowed: checked.allowed,
        },
        { frameId, here, snapshot: a.snapshot, until: a.until },
      );
      return { text: r.text, summary: r.data?.summary, safeArgs: r.data?.sensitive && !hidden ? { ...a, text: "•••" } : undefined };
    },
  },

  browser_fill: {
    describe: (a) => say(`Filling ${a.fields.length} field(s)`, `Filled ${a.fields.length} field(s)`),
    redact: (a) => ({ ...a, fields: a.fields.map((f) => ({ ...f, ...(f.value === undefined ? {} : { value: "•••" }) })) }),
    scope: "tab",
    async run(a, ctx) {
      const lines: string[] = [];
      let last: Record<string, unknown> = {};
      /** the text fields, to read back once all are in: a page may change one when the next gets the focus */
      const typed: { line: number; f: Field; want: string }[] = [];
      // every field is a call of its own: checked, recorded and stoppable like any other
      for (const [i, f] of a.fields.entries()) {
        const { value, secret, ...t } = f;
        ctx.summary(`Filling ${i + 1} of ${a.fields.length}: ${targetName(f)}`);
        try {
          const at = await fieldOf(ctx, f);
          last = t;
          const note = await fillOne(ctx, { ...t, snapshot: false }, at, value, secret);
          lines.push(`${i + 1}. ✓ ${at.role} "${truncate(at.name, 50)}"${note}`);
          if (secret === undefined && at.kind === "text" && typeof value !== "boolean" && value !== undefined)
            typed.push({ line: i, f: t as Field, want: [value].flat().join(", ") });
        } catch (e) {
          if (ctx.signal.aborted) throw e;
          const shape = toErrorShape(e);
          lines.push(`${i + 1}. ✗ ${targetName(f)}: ${shape.message}`);
          throw new HelmError(
            shape.code,
            `Stopped at field ${i + 1} of ${a.fields.length}:\n${lines.join("\n")}`,
            `${shape.hint ?? "Correct this field."} The fields before it are filled: call again with the rest only.`,
          );
        }
      }
      let wrong = 0;
      for (const { line, f, want } of typed) {
        // a field that is gone (the page moved on) has nothing to compare
        const at = await fieldOf(ctx, f, want).catch(() => null);
        if (at?.holds === undefined) continue;
        wrong++;
        lines[line] = `${(lines[line] ?? "").replace("✓", "⚠")} - the field holds "${at.holds}", not what was asked`;
      }
      if (a.submit && wrong) {
        const page = a.snapshot === false ? "" : `\n\n${await pageAfter(ctx.tabId, viewer(ctx), a.snapshot === "full")}`;
        return ok(
          `${lines.join("\n")}\nNot submitted: correct the field marked ⚠, or submit on purpose with browser_click.${page}`,
          `Filled ${a.fields.length} field(s), not submitted: ${wrong} differ`,
        );
      }
      if (a.submit) {
        const after = { snapshot: a.snapshot ?? true, ...(a.until ? { until: a.until } : {}) };
        const r = await (typeof a.submit === "string"
          ? ctx.run("browser_click", { label: a.submit, ...after })
          : ctx.run("browser_press", { ...last, key: "Enter", ...after }));
        return ok(`${lines.join("\n")}\n${r.text}`, `Filled ${a.fields.length} field(s) and submitted`);
      }
      const page = a.snapshot === false ? "" : `\n\n${await pageAfter(ctx.tabId, viewer(ctx), a.snapshot === "full")}`;
      return ok(`${lines.join("\n")}${page}`);
    },
  },

  browser_press: {
    describe: (a) => say(`Pressing ${a.key}`, `Pressed ${a.key}`),
    scope: "tab",
    async run(a, ctx) {
      const aimed = await aim(ctx, a);
      // Enter and Space press a button as a click does, and Enter in a field sends its form
      const pressing = presses(a.key);
      if (pressing && (a.repeat ?? 1) > 1 && store.settings.confirmRisky)
        throw new HelmError(
          "INVALID_ARGS",
          `The user is asked before risky clicks, so ${a.key} is pressed once per call.`,
          "Leave out repeat, look at what the key did, and press it again if needed.",
        );
      const checked: Checked = pressing ? await guardRisky(ctx, aimed, "Press", { sends: true }) : aimed;
      const { frameId, t, here } = checked;
      const trusted = await wantsTrusted(ctx, a.trusted, frameId);
      if (trusted) {
        const on = t.ref || t.selector || t.label ? (await send(ctx.tabId, frameId, "focus", t)).target : undefined;
        if (pressing) await guardReal(ctx, checked, "Press", { sends: true });
        for (let i = 0; i < (a.repeat ?? 1); i++) await trustedKey(ctx.tabId, a.key);
        const r = await act(ctx, "idle", {}, { snapshot: a.snapshot, step: { role: "key", name: a.key }, on, until: a.until });
        return ok(`Pressed ${a.key}${(a.repeat ?? 1) > 1 ? ` ×${a.repeat}` : ""} (trusted).\n${r.text}`, `Pressed ${a.key}`);
      }
      const r = await act(
        ctx,
        "press",
        { key: a.key, ...t, repeat: a.repeat, allowed: checked.allowed },
        { frameId, here, snapshot: a.snapshot, step: { role: "key", name: a.key }, until: a.until },
      );
      return ok(r.text, r.data?.summary);
    },
  },

  browser_scroll: {
    describe: (a) => {
      const what = a.to ? `to ${a.to}` : targetName(a) && !a.direction ? `to ${targetName(a)}` : (a.direction ?? "down");
      return say(`Scrolling ${what}`, `Scrolled ${what}`);
    },
    scope: "tab",
    changes: false,
    async run(a, ctx) {
      const { frameId, t } = target(a);
      const c = a.container ? target(/^e\d+(@\d+)?$/.test(a.container) ? { ref: a.container } : { selector: a.container }) : null;
      const r = await act(
        ctx,
        "scroll",
        { direction: a.direction, amount: a.amount, to: a.to, ...t, container: c?.t },
        { frameId: c?.frameId ?? frameId, snapshot: a.snapshot },
      );
      return ok(r.text, r.data?.summary);
    },
  },

  browser_hover: {
    describe: (a) => say(`Hovering ${targetName(a)}`, `Hovered ${targetName(a)}`),
    scope: "tab",
    changes: false,
    async run(a, ctx) {
      const { frameId, t } = await aim(ctx, a);
      if (await wantsTrusted(ctx, a.trusted, frameId)) {
        const loc = await send(ctx.tabId, frameId, "locate", { ...t, fx: "Hover" });
        await trustedMove(ctx.tabId, loc.x, loc.y);
        const r = await act(ctx, "idle", {}, { snapshot: a.snapshot });
        return ok(`Hovered ${loc.role} "${truncate(loc.name, 50)}" (trusted).\n${r.text}`, `Hovered "${truncate(loc.name, 40)}"`);
      }
      const r = await act(ctx, "hover", t, { frameId, snapshot: a.snapshot });
      const note = `Note: synthetic hover runs mouse event handlers but cannot trigger CSS :hover${deepSupported() ? "; if a hover menu did not open, retry with trusted:true (deep mode)" : ""}.`;
      const [head, ...rest] = r.text.split("\n");
      return ok([head, note, ...rest].join("\n"), r.data?.summary);
    },
  },

  browser_select: {
    describe: (a) => say(`Selecting ${a.values.join(", ")}`, `Selected ${a.values.join(", ")}`),
    scope: "tab",
    async run(a, ctx) {
      const { frameId, t } = target(a);
      const r = await act(
        ctx,
        "select",
        { ...t, values: a.values, asks: store.settings.confirmRisky },
        { frameId, snapshot: a.snapshot, until: a.until },
      );
      return ok(r.text, r.data?.summary);
    },
  },

  browser_focus: {
    describe: (a) => say(`Focusing ${targetName(a)}`, `Focused ${targetName(a)}`),
    scope: "tab",
    changes: false,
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
        // let go on the thing it was pressed on, a drag is a click
        await trustedDrag(ctx.tabId, p1, p2, async () => void (await guardReal(ctx, from, "Drag", { x: p1.x, y: p1.y })));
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
    redact: (a) => ({ ...a, files: a.files?.map((f) => ({ name: f.name, bytes: base64Size(f.base64) })) }),
    scope: "tab",
    async run(a, ctx) {
      const files = a.files ?? [];
      const aimed = target(a);
      // the frame first: the user is told which site gets the files, and they go to no other
      const { frameId } = await whatIs(ctx, aimed.frameId, aimed.t);
      const { t, allowed } = await guardRisky(ctx, { ...aimed, frameId }, "Upload with");
      await mayUpload(files, frameId, ctx);
      const r = await act(ctx, "upload", { ...t, files, allowed }, { frameId, here: true, snapshot: a.snapshot, timeoutMs: 60_000 });
      if (r.data) return ok(r.text, r.data.summary?.split("\n")[0]);
      // the page left before it could answer: it did so with the files only if they were attached first
      const names = files.map((f) => f.name).join(", ");
      if (r.said) return ok(`Attached ${names}, and the page moved on.\n${r.text}`, `Uploaded ${truncate(names, 60)}`);
      return ok(`Nothing was attached: the click went to another page. Upload there.\n${r.text}`, "Went to another page, nothing attached");
    },
  },

  browser_clipboard: {
    describe: (a) =>
      a.action === "read" ? say("Reading the clipboard", "Read the clipboard") : say("Writing to the clipboard", "Wrote to the clipboard"),
    redact: (a) => (a.text === undefined ? a : { ...a, text: `${a.text.length} chars` }),
    scope: "none",
    async run(a) {
      if (a.action === "write") {
        if (a.text === undefined) throw new HelmError("INVALID_ARGS", "write needs text.");
        await writeClipboard(a.text);
        return ok(`Copied ${a.text.length} chars to the clipboard.`, "Wrote to the clipboard");
      }
      const text = await readClipboard();
      return ok(text ? `Clipboard (${text.length} chars):\n${text}` : "The clipboard is empty (or holds no text).", "Read the clipboard");
    },
  },

  browser_download: {
    describe: (a) =>
      byAction(a.action, {
        list: ["Listing downloads", "Listed downloads"],
        wait: ["Waiting for a download", "Waited for a download"],
        save: [`Saving ${shortUrl(a.url ?? "")}`, `Saved ${shortUrl(a.url ?? "")}`],
        cancel: ["Cancelling a download", "Cancelled a download"],
      }),
    scope: "none",
    async run(a, ctx) {
      if (a.action === "list") return ok(await listDownloads(ctx));
      if (a.action === "cancel") return ok(downloadLine(await cancelDownload(a.id as number, ctx)));
      const timeout = a.timeoutMs ?? 60_000;
      const id = a.action === "save" ? (await save(await fileUrl(a.url as string, ctx), a.filename, ctx, ctx.signal)).id : a.id;
      const d = await waitForDownload(id, timeout, ctx, ctx.signal, ctx.summary);
      return ok(outcome(d), `Downloaded ${truncate(d.name, 60)}`);
    },
  },
} satisfies ToolSpecs;

/** The address of a file: links in a snapshot are given without their host, so those belong to the current page. */
async function fileUrl(url: string, ctx: Ctx): Promise<string> {
  if (/^(data|blob):/i.test(url)) return url;
  if (!/^[/?.]/.test(url)) return normalizeUrl(url);
  const tab = currentTab(ctx);
  const t = tab === undefined ? undefined : await getTab(tab);
  // a tab that is still opening has only the address it is going to
  const base = [t?.url, t?.pendingUrl].find((u) => /^https?:/.test(u ?? ""));
  if (!base) throw new HelmError("INVALID_ARGS", `Give the whole address, not ${url}: no page is open to complete it from.`);
  return new URL(url, base).href;
}

/** The user's rule about files that leave this computer. The card names each file and where it goes. */
async function mayUpload(files: { name: string; base64: string }[], frameId: number, ctx: Ctx): Promise<void> {
  const rule = store.settings.uploads;
  if (rule === "allow") return;
  if (rule === "never")
    throw new HelmError(
      "DENIED",
      "The user does not allow the agent to upload files.",
      "Ask the user to attach the file themselves. Only they can change this, in the Helm panel under Settings.",
    );
  const where = async () => (await typingUrls(ctx.tabId, frameId)).map((u) => originOf(u)).filter((o) => o !== null);
  const before = await where();
  const list = files.map((f) => `${truncate(f.name, 60)} (${formatBytes(base64Size(f.base64))})`);
  ctx.summary("Waiting for you to allow an upload");
  const answer = await requestApproval("upload", ctx.tabId, {
    agent: ctx.agent,
    signal: ctx.signal,
    reason: `Send ${list.slice(0, 5).join(", ")}${list.length > 5 ? ` and ${list.length - 5} more` : ""} to ${shortUrl(before.at(-1) ?? "this page")}.`,
  });
  if (answer === "deny") throw new HelmError("DENIED", "The user did not allow this upload.");
  if ((await where()).join() !== before.join())
    throw new HelmError("DENIED", "The page went to another site while the user was deciding, so nothing was sent.");
}

/** The pages a typed value reaches: the tab, and the frame when the field is inside one. */
async function typingUrls(tabId: number, frameId: number): Promise<(string | undefined)[]> {
  const urls = [(await getTab(tabId)).url];
  if (frameId !== 0) urls.push((await chrome.webNavigation.getFrame({ tabId, frameId }).catch(() => null))?.url);
  return urls;
}

type FieldAt = OpResult<"field">;
type Field = ToolArgs<"browser_fill">["fields"][number];

async function fieldOf(ctx: Ctx, f: Field, want?: string): Promise<FieldAt> {
  const found = target(f);
  const { frameId } = found;
  const t = { ...found.t, ...(want === undefined ? {} : { want }) };
  try {
    return await send(ctx.tabId, frameId, "field", t, 5000);
  } catch (e) {
    if (!(e instanceof HelmError) || e.code !== "ELEMENT_NOT_FOUND" || f.ref) throw e;
    const frame = await frameWith(ctx.tabId, { label: f.label, near: f.near, selector: f.selector }, 0, ctx.signal);
    if (!frame) throw e;
    return send(ctx.tabId, frame, "field", t, 5000);
  }
}

/** Set one field the way its kind is set. Returns what to add to its line. */
async function fillOne(
  ctx: Ctx,
  t: Record<string, unknown>,
  at: FieldAt,
  value: Field["value"],
  secret: string | undefined,
): Promise<string> {
  if (secret !== undefined) {
    await ctx.run("browser_type", { ...t, secret });
    return ` = the secret "${secret}"`;
  }
  if (at.kind === "file") throw new HelmError("INVALID_ARGS", "This field takes a file.", "Use browser_upload for it.");
  if (at.kind === "toggle") {
    const want = typeof value === "boolean" ? value : /^(true|on|yes|1|checked)$/i.test(String(value));
    if (at.on === want) return ` already ${want ? "on" : "off"}`;
    if (!want && at.role === "radio")
      throw new HelmError("INVALID_ARGS", "A radio button cannot be turned off.", "Turn on another one of its group instead.");
    await ctx.run("browser_click", t);
    return want ? " turned on" : " turned off";
  }
  const values = Array.isArray(value) ? value : [String(value)];
  if (at.kind === "choice") {
    await ctx.run("browser_select", { ...t, values });
    return "";
  }
  if (typeof value === "boolean") throw new HelmError("INVALID_ARGS", `This is a ${at.role}, which takes text, not ${value}.`);
  await ctx.run("browser_type", { ...t, text: values.join(", ") });
  return at.role === "combobox" ? " (if it opened a list of suggestions, pick one)" : "";
}
