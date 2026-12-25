import type { SnapshotMode } from "@helm/shared/snapshot";
import type { OverlayState } from "../common/types.ts";
import * as actions from "./actions/index.ts";
import { appear, awaitChange, locateTarget } from "./await.ts";
import { abortPageWork } from "./cancel.ts";
import { withDialogs } from "./dialogs.ts";
import { accName, clean, controls, cssPath, isCandidate, isSensitiveField, isVisible, refFor, roleOf } from "./dom.ts";
import { pageOutline } from "./outline.ts";
import { overlay } from "./overlay.ts";
import * as reading from "./read.ts";
import { recordStart, recordStop } from "./record.ts";
import { buildSnapshot, httpError } from "./snapshot.ts";
import * as storage from "./storage.ts";
import { codeLoaded, keepPageLive, nextFrame, timersFlushed, waitIdle } from "./wait.ts";
import { watchStart, watchStop } from "./watch.ts";

/**
 * Every operation the service worker can ask of a page, by name. The worker's page.send() is typed
 * from this object (ContentOps), so an op name, its arguments and its result cannot drift apart.
 */
export const ops = {
  /** stop paced page work in this document (sent when the call driving the tab is cancelled) */
  abort: () => {
    abortPageWork();
    return true;
  },
  ping: () => ({ build: __HELM_BUILD__, url: location.href, top: window.top === window }),
  snapshot: (a: { mode?: SnapshotMode; ref?: string }) => buildSnapshot(a.mode ?? "interactive", a.ref),
  overlay: (s: OverlayState) => {
    overlay.setState(s);
    return true;
  },
  overlayHide: async (a: { hide: boolean }) => {
    overlay.hide(a.hide);
    await nextFrame();
    await nextFrame();
    return true;
  },
  codeLoaded: () => {
    keepPageLive();
    return codeLoaded();
  },
  viewport: () => ({
    dpr: devicePixelRatio,
    width: innerWidth,
    height: innerHeight,
    /** the whole page, for full-page screenshots without a debugger */
    page: { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight },
  }),
  watch: watchStart,
  unwatch: watchStop,
  record: (a: { on: boolean }) => (a.on ? recordStart() : recordStop()),
  click: withDialogs(actions.click),
  clickAt: withDialogs(actions.clickAt),
  type: withDialogs(actions.type),
  press: withDialogs(actions.press),
  scroll: withDialogs(actions.scroll),
  hover: withDialogs(actions.hover),
  select: withDialogs(actions.select),
  focus: withDialogs(actions.focus),
  drag: withDialogs(actions.drag),
  upload: withDialogs(actions.upload),
  locate: actions.locate,
  typeFocus: actions.typeFocus,
  fx: async (a: { x: number; y: number; label: string }) => {
    await overlay.pointAt(a.x, a.y, a.label);
    overlay.ripple();
    return true;
  },
  idle: withDialogs(async (a: { quietMs?: number; capMs?: number; afterLoad?: boolean }) => {
    if (a.afterLoad) await timersFlushed();
    else overlay.ripple();
    await waitIdle(a.quietMs, a.capMs, false);
    return { status: a.afterLoad ? httpError() : undefined };
  }),
  describe: actions.whatIs,
  /** what sort of field something is, and how it is set now: browser_fill picks the action from it */
  /** `want`: what was filled in; `holds` then says what the field has instead, when it is something else */
  field: async (t: { ref?: string; selector?: string; label?: string; near?: string; want?: string }) => {
    const { el } = await locateTarget(t, true);
    const role = roleOf(el);
    const type = el.localName === "input" ? (el as HTMLInputElement).type : "";
    const toggle = ["checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio"].includes(role);
    const kind = toggle
      ? ("toggle" as const)
      : type === "file"
        ? ("file" as const)
        : el.localName === "select" || role === "listbox"
          ? ("choice" as const)
          : ("text" as const);
    // masks add punctuation and spaces: only letters and digits that went missing or changed count
    const bare = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
    const value = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.value : undefined;
    const holds = t.want !== undefined && value !== undefined && !bare(value).includes(bare(t.want)) ? value : undefined;
    return {
      ...(holds === undefined ? {} : { holds: isSensitiveField(el) ? "•••" : clean(holds, 60) }),
      kind,
      role,
      name: accName(el),
      on: type === "checkbox" || type === "radio" ? (el as HTMLInputElement).checked : el.getAttribute("aria-checked") === "true",
    };
  },
  outline: pageOutline,
  read: reading.read,
  find: reading.find,
  extract: reading.extract,
  inspect: reading.inspect,
  appear,
  awaitChange,
  expect: (a: { assertions: reading.Assertion[] }) => reading.expect(a.assertions),
  storage: storage.storage,
  storageDump: storage.storageDump,
  storageLoad: storage.storageLoad,
  annotate: async (a: { on: boolean }) => {
    if (!a.on) {
      await overlay.annotate(null);
      overlay.restoreChrome();
      return { count: 0 };
    }
    const items: { ref: string; rect: DOMRect }[] = [];
    for (const el of controls()) {
      if (!isCandidate(el) || !isVisible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth || r.width < 2 || r.height < 2) continue;
      items.push({ ref: refFor(el, roleOf(el), accName(el)), rect: r });
      if (items.length >= 300) break;
    }
    await overlay.annotate(items);
    return { count: items.length };
  },
  injectCss: (a: { css: string; remove: boolean }) => {
    if (a.remove) {
      for (const s of Array.from(document.querySelectorAll("style[data-helm-inject]"))) s.remove();
      return true;
    }
    const s = document.createElement("style");
    s.setAttribute("data-helm-inject", "");
    s.textContent = a.css;
    (document.head ?? document.documentElement).append(s);
    return true;
  },
  pick: async () => {
    const el = await overlay.pick();
    if (!el) return null;
    const role = isCandidate(el) ? roleOf(el) : el.localName;
    const name = accName(el);
    return {
      ref: refFor(el, role, name),
      selector: cssPath(el),
      role,
      name: clean(name, 80),
      text: clean((el as HTMLElement).innerText ?? el.textContent, 300),
      tag: el.localName,
    };
  },
} satisfies Record<string, (args: never) => unknown>;

export type ContentOps = typeof ops;
export type ContentOp = keyof ContentOps;
/** Arguments of an op; ops that take none accept an empty object. */
export type OpArgs<K extends ContentOp> =
  Parameters<ContentOps[K]> extends [] ? Record<string, never> | undefined : Parameters<ContentOps[K]>[0];
export type OpResult<K extends ContentOp> = Awaited<ReturnType<ContentOps[K]>>;
