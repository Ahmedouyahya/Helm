import type { DialogPolicy } from "../../common/types.ts";

/**
 * What Helm adds to the page's own world: console capture, the dialog policy, a count of pending work,
 * and a way round the browser refusing pop-ups, copies and file choosers because Helm's clicks are not the user's.
 */

/** Runs in the page's MAIN world. Must be self-contained. */
export function installHooks(cfg: { policy: DialogPolicy; promptText?: string }): void {
  const K = Symbol.for("helm.hooks");
  type HookState = {
    cfg: { policy: string; promptText?: string };
    /** when the content script last started an agent action on this page */
    agentAt: number;
    logs: { level: string; text: string; at: number; stack?: string; url?: string }[];
    dialogs: { type: string; message: string; at: number; handled: string }[];
  };
  const w = window as unknown as Record<symbol, HookState> & Window & typeof globalThis;
  if (w[K]) {
    w[K].cfg = cfg;
    return;
  }
  const state: HookState = { cfg, agentAt: 0, logs: [], dialogs: [] };
  // Dialogs are answered for the agent only while it is acting (see content/dialogs.ts markAgentActive);
  // a dialog the user triggers while browsing a granted site stays the user's.
  const AGENT_WINDOW_MS = 10_000;
  document.addEventListener("__helm_agent", (e) => {
    state.agentAt = Number((e as CustomEvent).detail) || Date.now();
  });
  const acting = () => Date.now() - state.agentAt < AGENT_WINDOW_MS;
  const policy = () => (acting() ? state.cfg.policy : "ask");
  Object.defineProperty(w, K, { value: state, configurable: false, enumerable: false, writable: false });
  const fmt = (v: unknown): string => {
    if (typeof v === "string") return v;
    if (v instanceof Error) return `${v.name}: ${v.message}`;
    if (v instanceof Node) return `<${(v as Element).tagName?.toLowerCase() ?? v.nodeName}>`;
    try {
      return JSON.stringify(v)?.slice(0, 500) ?? String(v);
    } catch {
      return String(v);
    }
  };
  const push = (level: string, args: unknown[], stack?: string, url?: string) => {
    state.logs.push({ level, text: args.map(fmt).join(" ").slice(0, 2000), at: Date.now(), stack, url });
    if (state.logs.length > 500) state.logs.splice(0, state.logs.length - 500);
  };
  const c = console as unknown as Record<string, (...a: unknown[]) => void>;
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    const orig = c[level];
    if (typeof orig !== "function") continue;
    c[level] = function (this: unknown, ...a: unknown[]) {
      try {
        push(level, a, level === "error" ? new Error().stack?.split("\n").slice(2, 7).join("\n") : undefined);
      } catch {
        /* never break the page */
      }
      return orig.apply(this, a);
    };
  }
  w.addEventListener(
    "error",
    (e: ErrorEvent) => push("error", [e.message], e.error?.stack ?? `${e.filename}:${e.lineno}:${e.colno}`, e.filename),
    true,
  );
  w.addEventListener("unhandledrejection", (e: PromiseRejectionEvent) =>
    push("error", [`Unhandled rejection: ${fmt(e.reason)}`], (e.reason as Error)?.stack),
  );
  const tell = (type: string, message: string) => {
    const handled = policy();
    state.dialogs.push({ type, message: String(message ?? "").slice(0, 500), at: Date.now(), handled });
    if (state.dialogs.length > 100) state.dialogs.shift();
    document.dispatchEvent(
      new CustomEvent("__helm_dialog", { detail: JSON.stringify({ type, message: String(message ?? "").slice(0, 300), handled }) }),
    );
  };
  const oa = w.alert.bind(w);
  const oc = w.confirm.bind(w);
  const op = w.prompt.bind(w);
  w.alert = (m?: unknown) => {
    tell("alert", String(m ?? ""));
    if (policy() === "ask") oa(m as string);
  };
  w.confirm = (m?: string) => {
    tell("confirm", String(m ?? ""));
    const p = policy();
    if (p === "ask") return oc(m);
    return p === "accept";
  };
  w.prompt = (m?: string, d?: string) => {
    tell("prompt", String(m ?? ""));
    const p = policy();
    if (p === "ask") return op(m, d);
    if (p === "dismiss") return null;
    return state.cfg.promptText ?? d ?? "";
  };
  w.addEventListener(
    "beforeunload",
    (e) => {
      if (policy() !== "ask") e.stopImmediatePropagation();
    },
    true,
  );

  // ── pending work, so actions can wait exactly as long as the page needs (content/wait.ts) ──
  // The counts miss nothing when no script of the page can have run before this point.
  const complete = document.readyState === "loading" && !document.scripts.length;
  // Here while the page was still being parsed: before its bundles kept their own setTimeout or fetch.
  const early = document.readyState === "loading";
  // Work that may still change the page but is not counted below: a message to a socket or a worker, or a
  // short timer of a polling loop. For this long after one, "nothing pending" is not a promise.
  const ASKED_MS = 200;
  let askedAt = 0;
  // Counted: short one-shot timers (browsers hold them back up to a second in hidden tabs) and
  // requests in flight. Not counted: intervals, long timers, timer chains more than two deep
  // (polling and animation loops) and requests older than a few seconds (long polls, streams).
  const TIMER_MAX_MS = 400;
  const CHAIN_MAX = 2;
  const REQUEST_MAX_AGE_MS = 2500;
  // a counted timer is forgotten once it is overdue by more than a throttled tick, however it ended
  const TIMER_GRACE_MS = 1500;
  const nativeTimeout = w.setTimeout;

  // Agent tabs are background tabs, where browsers stop animation frames and run timers once a second.
  // Many sites need both to draw what a click asked for, so for a few seconds after an agent action Helm's
  // worker keeps the time for a hidden page (content/wait.ts keepPageLive): frames at a calm pace, and
  // timers when they are due. The rest of the time the page is as quiet as the browser wants it.
  const LIVE_MS = 3000;
  const LATE_MAX_MS = 1000;
  const FRAME_MS = 32;
  let liveAt = 0;
  // While the page is watched for news (content/watch.ts) its slower timers and its intervals are kept on
  // time too: that is what a page polls its server with, and browsers run them once a minute in the background.
  const WATCH_MS = 30_000;
  const WATCH_LATE_MAX_MS = 60_000;
  const WATCH_TICK_MS = 5000;
  /** how late the browser may be before Helm's clock steps in */
  const INTERVAL_GRACE_MS = 250;
  let watchedAt = 0;
  const watched = () => document.hidden && Date.now() - watchedAt < WATCH_MS;
  const intervals = new Map<unknown, { every: number; ranAt: number; run: () => void }>();
  const live = () => document.hidden && (Date.now() - liveAt < LIVE_MS || watched());
  /** what the hidden page waits for, by timer or frame id, and when it is due */
  const late = new Map<unknown, { due: number; run: () => void }>();
  let asked = false;
  const askTick = () => {
    const w = watched();
    if (asked || !live() || !(late.size || (w && intervals.size))) return;
    asked = true;
    let next = w ? WATCH_TICK_MS : LATE_MAX_MS;
    const now = Date.now();
    if (w) for (const i of intervals.values()) next = Math.min(next, i.ranAt + i.every + INTERVAL_GRACE_MS - now);
    for (const l of late.values()) next = Math.min(next, l.due - now);
    document.dispatchEvent(new CustomEvent("__helm_tick?", { detail: Math.max(1, next) }));
  };
  document.addEventListener("__helm_live", (e) => {
    if ((e as CustomEvent).detail === "watch") watchedAt = Date.now();
    else liveAt = Date.now();
    askTick();
  });
  document.addEventListener("__helm_tick", () => {
    asked = false;
    // the page is on screen again: the browser runs everything by itself, on time
    if (!document.hidden) return late.clear();
    const now = Date.now();
    const due: [unknown, { due: number; run: () => void }][] = [...late]
      .filter(([, l]) => l.due <= now)
      .sort((a, b) => a[1].due - b[1].due);
    if (watched())
      for (const [id, i] of intervals) if (i.ranAt + i.every + INTERVAL_GRACE_MS <= now) due.push([id, { due: now, run: i.run }]);
    for (const [id, l] of due) {
      // one that ran before it may have cancelled it
      if (!late.delete(id) && !intervals.has(id)) continue;
      try {
        l.run();
      } catch (err) {
        // as if the browser had run it: reported, and the others still run
        nativeTimeout.call(w, () => {
          throw err;
        });
      }
    }
    askTick();
  });
  const holdLate = (id: unknown, wait: number, run: () => void) => {
    if (!document.hidden || wait > (watched() ? WATCH_LATE_MAX_MS : LATE_MAX_MS)) return;
    late.set(id, { due: Date.now() + wait, run });
    askTick();
  };
  const timers = new Map<unknown, { at: number; until: number }>();
  const requests = new Set<{ at: number }>();
  /** sockets in their first exchange, and what to call when one sends */
  const boots = new Set<{ at: number }>();
  const asking = new Map<WebSocket, () => void>();
  const SOCKET_QUIET_MS = 250;
  let chain = 0;
  try {
    const st = w.setTimeout;
    const ct = w.clearTimeout;
    const ci = w.clearInterval;
    w.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
      if (typeof handler !== "function") return st.call(w, handler as unknown as () => void, delay, ...args);
      const level = chain + 1;
      const counted = (Number(delay) || 0) <= TIMER_MAX_MS && level <= CHAIN_MAX;
      const run = () => {
        timers.delete(id);
        late.delete(id);
        const outer = chain;
        chain = level;
        try {
          return (handler as (...a: unknown[]) => unknown).apply(w, args);
        } finally {
          chain = outer;
        }
      };
      const id: unknown = st.call(w, run, delay);
      holdLate(id, Number(delay) || 0, () => {
        ct.call(w, id as number);
        run();
      });
      if (counted) timers.set(id, { at: Date.now(), until: Date.now() + (Number(delay) || 0) + TIMER_GRACE_MS });
      else if ((Number(delay) || 0) <= ASKED_MS) askedAt = Date.now();
      return id;
    }) as typeof w.setTimeout;
    const si = w.setInterval;
    w.setInterval = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
      if (typeof handler !== "function") return si.call(w, handler as unknown as () => void, delay, ...args);
      const every = Math.max(4, Number(delay) || 0);
      const rec = {
        every,
        ranAt: Date.now(),
        run: () => {
          rec.ranAt = Date.now();
          (handler as (...a: unknown[]) => unknown).apply(w, args);
        },
      };
      const id: unknown = si.call(
        w,
        () => {
          // Helm's clock ran it moments ago; the browser's late turn would be a second one
          if (watched() && Date.now() - rec.ranAt < every * 0.8) return;
          rec.run();
        },
        delay,
      );
      if (every <= WATCH_LATE_MAX_MS) {
        intervals.set(id, rec);
        askTick();
      }
      return id;
    }) as typeof w.setInterval;
    w.clearTimeout = ((id?: number) => {
      timers.delete(id);
      late.delete(id);
      intervals.delete(id);
      return ct.call(w, id);
    }) as typeof w.clearTimeout;
    // timeouts and intervals share one id pool, and pages do cancel a timeout with clearInterval
    w.clearInterval = ((id?: number) => {
      timers.delete(id);
      late.delete(id);
      intervals.delete(id);
      return ci.call(w, id);
    }) as typeof w.clearInterval;
    // frames and idle moments have ids of their own; the letter keeps them apart from timers
    const later = <A>(kind: string, ask: (cb: (a: A) => void) => number, cancel: (id: number) => void, wait: number, arg: () => A) => ({
      ask: (cb: (a: A) => void): number => {
        const level = chain + 1;
        const run = (a: A) => {
          timers.delete(key);
          late.delete(key);
          const outer = chain;
          chain = level;
          try {
            cb.call(w, a);
          } finally {
            chain = outer;
          }
        };
        const id = ask(run);
        const key = kind + id;
        if (document.hidden && level <= CHAIN_MAX) timers.set(key, { at: Date.now(), until: Date.now() + TIMER_GRACE_MS });
        holdLate(key, wait, () => {
          cancel(id);
          run(arg());
        });
        return id;
      },
      cancel: (id: number): void => {
        timers.delete(kind + id);
        late.delete(kind + id);
        cancel(id);
      },
    });
    const raf = w.requestAnimationFrame;
    const caf = w.cancelAnimationFrame;
    const frames = later<number>(
      "f",
      (cb) => raf.call(w, cb),
      (id) => caf.call(w, id),
      FRAME_MS,
      () => performance.now(),
    );
    w.requestAnimationFrame = (cb) => (typeof cb === "function" ? frames.ask(cb) : raf.call(w, cb));
    w.cancelAnimationFrame = (id) => frames.cancel(id);
    const ric = w.requestIdleCallback;
    const cic = w.cancelIdleCallback;
    if (typeof ric === "function" && typeof cic === "function") {
      let options: IdleRequestOptions | undefined;
      const idles = later<IdleDeadline>(
        "i",
        (cb) => ric.call(w, cb, options),
        (id) => cic.call(w, id),
        FRAME_MS,
        () => ({ didTimeout: false, timeRemaining: () => 10 }),
      );
      w.requestIdleCallback = (cb, o) => {
        if (typeof cb !== "function") return ric.call(w, cb, o);
        options = o;
        return idles.ask(cb);
      };
      w.cancelIdleCallback = (id) => idles.cancel(id);
    }
    const track = () => {
      const rec = { at: Date.now() };
      requests.add(rec);
      return () => void requests.delete(rec);
    };
    const nativeFetch = w.fetch;
    if (typeof nativeFetch === "function")
      w.fetch = function (this: unknown, ...a: Parameters<typeof fetch>) {
        const done = track();
        // the page gets a promise that rejects exactly as before, so an unhandled failure is still reported
        return nativeFetch.apply(this === undefined ? w : this, a).then(
          (res) => {
            done();
            return res;
          },
          (err) => {
            done();
            throw err;
          },
        );
      } as typeof fetch;
    // Apps like chats get their content over a socket, not by requests. Until its first exchange is over (the last
    // answer was a moment ago), a new socket counts as work under way. After that it is news, not loading.
    const NativeSocket = w.WebSocket;
    if (typeof NativeSocket === "function") {
      const boot = (s: WebSocket) => {
        const rec = { at: Date.now() };
        boots.add(rec);
        let over: ReturnType<typeof setTimeout> | undefined;
        const end = () => {
          boots.delete(rec);
          s.removeEventListener("message", heard);
          asking.delete(s);
        };
        const heard = () => {
          clearTimeout.call(w, over);
          over = nativeTimeout.call(w, end, SOCKET_QUIET_MS) as unknown as typeof over;
        };
        asking.set(s, () => {
          // it asked for something: the answer is still to come
          clearTimeout.call(w, over);
          rec.at = Date.now();
        });
        s.addEventListener("message", heard);
        s.addEventListener("close", end, { once: true });
      };
      w.WebSocket = new Proxy(NativeSocket, {
        construct(of, args, by) {
          const s = Reflect.construct(of, args, by) as WebSocket;
          try {
            boot(s);
          } catch {
            /* the page gets its socket all the same */
          }
          return s;
        },
      });
    }
    for (const [proto, method] of [
      [w.WebSocket?.prototype, "send"],
      [w.Worker?.prototype, "postMessage"],
      [w.MessagePort?.prototype, "postMessage"],
    ] as const) {
      const native = (proto as unknown as Record<string, (...a: unknown[]) => unknown> | undefined)?.[method];
      if (typeof native !== "function") continue;
      (proto as unknown as Record<string, unknown>)[method] = function (this: unknown, ...a: unknown[]) {
        askedAt = Date.now();
        asking.get(this as WebSocket)?.();
        return native.apply(this, a);
      };
    }
    const send = w.XMLHttpRequest?.prototype.send;
    if (send)
      w.XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, ...a: Parameters<XMLHttpRequest["send"]>) {
        const done = track();
        this.addEventListener("loadend", done, { once: true });
        try {
          return send.apply(this, a);
        } catch (e) {
          done();
          throw e;
        }
      };
  } catch {
    /* a page that froze these globals just gets the plain quiet-DOM wait */
  }
  document.addEventListener("__helm_busy?", (e) => {
    const now = Date.now();
    // an action waits for what it set off, not for what the page was doing anyway
    const since = (e as CustomEvent).detail === "own" ? state.agentAt : 0;
    let t = 0;
    for (const [id, timer] of timers) {
      if (now > timer.until) timers.delete(id);
      else if (timer.at >= since) t++;
    }
    let n = 0;
    for (const r of requests) if (r.at >= since && now - r.at < REQUEST_MAX_AGE_MS) n++;
    let b = 0;
    for (const r of boots) if (r.at >= since && now - r.at < REQUEST_MAX_AGE_MS) b++;
    const sure = now - askedAt < ASKED_MS ? 0 : early ? 2 : 1;
    // "timers requests complete sure sockets": a string, because objects do not cross from the page's world
    document.dispatchEvent(new CustomEvent("__helm_busy", { detail: `${t} ${n} ${complete ? 1 : 0} ${sure} ${b}` }));
  });

  // ── pop-ups and copies during an agent action (content/effects.ts passes them on) ──
  // Browsers allow both only right after a real click, and Helm's clicks are not one, so a "Copy" button
  // or window.open would fail without a word. The browser is always asked first; only what it refused
  // while the agent acts goes to Helm, which checks again that a call is running on this tab.
  const tellHelm = (type: string, detail: string) => document.dispatchEvent(new CustomEvent(type, { detail }));
  const webUrl = (u: unknown): string | null => {
    try {
      const url = new URL(String(u), document.baseURI);
      return /^https?:$/.test(url.protocol) ? url.href : null;
    } catch {
      return null;
    }
  };
  try {
    const open = w.open;
    w.open = function (this: unknown, url?: string | URL, target?: string, features?: string) {
      // after a real click the browser opens it (and returns null all the same for noopener)
      const real = navigator.userActivation?.isActive;
      const win = open.call(w, url, target, features);
      if (!win && !real && acting()) tellHelm("__helm_open", (url && webUrl(url)) || "");
      return win;
    } as typeof w.open;
    // a link made by a script and clicked without ever being on the page: no listener could see it
    const click = HTMLElement.prototype.click;
    w.HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      const href = webUrl(this.href);
      if (acting() && href && !this.isConnected && !this.hasAttribute("download") && /^_blank$/i.test(this.target)) {
        tellHelm("__helm_open", href);
        return;
      }
      click.call(this);
    };

    // a file field made by a script and never put on the page: its click reaches no listener, so it is on the
    // page for just that click, and content/chooser.ts sees it like any other
    w.HTMLInputElement.prototype.click = function (this: HTMLInputElement) {
      if (this.type !== "file" || this.isConnected || !acting()) return void click.call(this);
      const shown = this.style.display;
      this.style.display = "none";
      document.documentElement.append(this);
      try {
        click.call(this);
      } finally {
        this.remove();
        this.style.display = shown;
      }
    };
    const showPicker = w.HTMLInputElement.prototype.showPicker;
    if (showPicker)
      w.HTMLInputElement.prototype.showPicker = function (this: HTMLInputElement) {
        if (this.type === "file" && acting()) this.click();
        else showPicker.call(this);
      };

    // files dropped by browser_upload in Firefox (content/actions/upload.ts says why it goes this way)
    document.addEventListener(
      "__helm_drop",
      (e) => {
        const el = e.composedPath()[0];
        const files = document.querySelector<HTMLInputElement>("input[data-helm-files]")?.files;
        if (!acting() || !(el instanceof Element) || !files?.length) return;
        e.stopImmediatePropagation();
        const [clientX = 0, clientY = 0] = String((e as CustomEvent).detail)
          .split(" ")
          .map(Number);
        const drag = (type: string) => {
          const dataTransfer = new DataTransfer();
          for (const f of Array.from(files)) dataTransfer.items.add(f);
          return el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, clientX, clientY, dataTransfer }));
        };
        drag("dragenter");
        const willing = !drag("dragover");
        drag(willing ? "drop" : "dragleave");
        document.dispatchEvent(new CustomEvent("__helm_dropped", { detail: willing ? "1" : "0" }));
      },
      true,
    );

    let copies = 0;
    const waiting = new Map<string, (ok: boolean) => void>();
    document.addEventListener("__helm_copied", (e) => {
      const [id = "", ok] = String((e as CustomEvent).detail).split(" ");
      waiting.get(id)?.(ok === "1");
      waiting.delete(id);
    });
    const copy = (text: string): Promise<boolean> =>
      new Promise((resolve) => {
        const id = String(++copies);
        waiting.set(id, resolve);
        nativeTimeout.call(w, () => waiting.delete(id) && resolve(false), 3000);
        tellHelm("__helm_copy", JSON.stringify({ id, text }));
      });
    const clip = w.Clipboard?.prototype;
    if (clip) {
      const writeText = clip.writeText;
      clip.writeText = function (this: Clipboard, text: string) {
        return writeText.call(this, text).catch(async (e) => {
          if (!acting() || !(await copy(String(text)))) throw e;
        });
      };
      const write = clip.write;
      if (write)
        clip.write = function (this: Clipboard, items: ClipboardItem[]) {
          return write.call(this, items).catch(async (e) => {
            const item = acting() ? Array.from(items).find((i) => i.types.includes("text/plain")) : undefined;
            if (!item || !(await copy(await (await item.getType("text/plain")).text()))) throw e;
          });
        };
    }
    const exec = Document.prototype.execCommand;
    Document.prototype.execCommand = function (this: Document, command: string, ui?: boolean, value?: string) {
      const done = exec.call(this, command, ui, value);
      if (done || !acting() || !/^copy$/i.test(command)) return done;
      // as the browser would: the page's copy listeners may supply the text, else it is the selection
      const field = this.activeElement as HTMLInputElement | null;
      const data = new DataTransfer();
      const ev = new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true, composed: true });
      const supplied = !(field ?? this).dispatchEvent(ev);
      const selected =
        field && typeof field.selectionStart === "number"
          ? field.value.slice(field.selectionStart, field.selectionEnd ?? undefined)
          : String(this.getSelection() ?? "");
      const text = supplied ? data.getData("text/plain") : selected;
      if (!text) return false;
      void copy(text);
      return true;
    };
  } catch {
    /* a page that froze these globals keeps the browser's own behaviour */
  }
}
