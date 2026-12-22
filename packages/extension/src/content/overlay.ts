import { type ApprovalDecision, DEMO_SPEEDS, type OverlayState, type UiMessage } from "../common/types.ts";
import { abortCheck } from "./cancel.ts";
import { deepElementFromPoint, OVERLAY_TAG, targetOf } from "./dom.ts";
import { scrolling } from "./input.ts";
import { nextFrame, sleep } from "./wait.ts";

const isTop = window.top === window;
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

const CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.root { position: fixed; inset: 0; pointer-events: none; z-index: 2147483647; font: 500 12px/1.3 "Inter Variable", Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; color: #E6EDF3; -webkit-font-smoothing: antialiased; }
.root.hidden { display: none; }
.glow { position: fixed; inset: 0; border: 1.5px solid rgba(94,234,212,.55); opacity: 0; transition: opacity 200ms ease-out; }

.on .glow { opacity: .95; }
.paused .glow { border-color: rgba(251,191,36,.6); opacity: .9; }
.cursor { position: fixed; left: 0; top: 0; width: 22px; height: 22px; margin: -2px 0 0 -2px;
  opacity: 0; transform: translate(-40px, -40px); transition: opacity 180ms ease-out; will-change: transform;
  filter: drop-shadow(0 2px 3px rgba(0,0,0,.5)); }
.cursor svg { display: block; width: 22px; height: 22px; transform-origin: 3px 2px; transition: transform 90ms ease-out; }
.cursor.down svg { transform: scale(.8); }
.cursor.show { opacity: 1; }
.cursor .halo { position: absolute; left: -13px; top: -14px; width: 34px; height: 34px; border-radius: 50%;
  background: radial-gradient(circle, rgba(94,234,212,.35), rgba(94,234,212,0) 70%); opacity: 0; transition: opacity 200ms; }
.demo .cursor.show .halo { opacity: 1; }
.cursor .tag { position: absolute; left: 17px; top: 17px; padding: 2px 7px; border-radius: 4px 9px 9px 9px; white-space: nowrap;
  background: #5EEAD4; color: #04211F; font: 600 10.5px/1.35 inherit; font-family: inherit; opacity: 0; transition: opacity 200ms; }
.demo .cursor.show .tag { opacity: 1; }
/* demo: everything but the target steps back while the agent acts on it */
.ring.spot { box-shadow: 0 0 0 200vmax rgba(6,10,15,.34), 0 0 0 4px rgba(94,234,212,.22), 0 0 24px rgba(94,234,212,.35); border-width: 2px; }
.ring { transition: opacity 150ms ease-out, left 170ms cubic-bezier(.2,.8,.2,1), top 170ms cubic-bezier(.2,.8,.2,1), width 170ms, height 170ms, box-shadow 260ms ease-out; }
.demo .ring .chip { display: none; }
/* demo: what is happening, in words, where a viewer looks for subtitles */
.caption { position: fixed; left: 50%; bottom: 22px; transform: translate(-50%, 10px); min-width: min(320px, calc(100vw - 32px)); max-width: min(680px, calc(100vw - 32px));
  display: flex; flex-direction: column; align-items: stretch; gap: 0; padding: 0; border-radius: 16px; pointer-events: auto;
  background: rgba(11,15,20,.92); border: 1px solid rgba(255,255,255,.1); box-shadow: 0 18px 50px rgba(0,0,0,.45);
  backdrop-filter: blur(10px); opacity: 0; visibility: hidden; transition: opacity 220ms ease-out, transform 220ms ease-out, visibility 0s linear 220ms; }
.caption.show { opacity: 1; transform: translate(-50%, 0); visibility: visible; transition-delay: 0s; }
.caption .now { display: flex; align-items: center; gap: 10px; padding: 11px 12px 11px 14px; font-size: 14px; line-height: 1.35; color: #E6EDF3; }
.caption .n { flex: none; min-width: 22px; height: 22px; padding: 0 6px; border-radius: 999px; display: grid; place-items: center;
  background: rgba(94,234,212,.14); color: #5EEAD4; font: 700 11px/1 inherit; font-family: inherit; }
.caption .say { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
.caption .say b { color: #5EEAD4; font-weight: 600; }
.caption .say.in { animation: say 240ms ease-out; }
@keyframes say { from { opacity: 0; transform: translateY(5px); } }
.caption .speed { background: rgba(255,255,255,.07); color: #C9D4DE; padding: 6px 9px; font-variant-numeric: tabular-nums; }
.caption .speed:hover { background: rgba(255,255,255,.13); }
.caption .before { padding: 0 14px 9px 46px; margin-top: -4px; font-size: 11.5px; color: #7C8894; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.caption .before:empty { display: none; }
.caption .bar { height: 2px; background: rgba(255,255,255,.06); border-radius: 0 0 16px 16px; overflow: hidden; }
.caption .bar i { display: block; height: 100%; width: 0; background: #5EEAD4; }
.caption .bar i.run { animation: run var(--step, 900ms) linear forwards; }
@keyframes run { to { width: 100%; } }
/* in demo the caption carries the story; the corner pill shrinks to its Stop button */
.demo.on .pill .label small { display: none; }
.ripple { position: fixed; width: 36px; height: 36px; margin: -18px 0 0 -18px; border-radius: 50%; border: 2px solid #5EEAD4; opacity: 0; pointer-events: none; }
.ripple.go { animation: ripple 420ms ease-out forwards; }
@keyframes ripple { from { transform: scale(.4); opacity: .9; } to { transform: scale(1.6); opacity: 0; } }
.ring { position: fixed; border-radius: 6px; border: 1.5px solid #5EEAD4; background: rgba(94,234,212,.07);
  opacity: 0; transition: opacity 150ms ease-out, left 170ms cubic-bezier(.2,.8,.2,1), top 170ms cubic-bezier(.2,.8,.2,1), width 170ms, height 170ms; }
.ring.show { opacity: 1; }
.chip { position: absolute; left: -2px; bottom: calc(100% + 6px); white-space: nowrap; max-width: 320px; overflow: hidden; text-overflow: ellipsis;
  padding: 3px 8px; border-radius: 6px; background: #0B0F14; border: 1px solid #1E2630; color: #E6EDF3; font-size: 11px; box-shadow: 0 4px 14px rgba(0,0,0,.3); }
.chip b { color: #5EEAD4; font-weight: 600; }
.ring.below .chip { bottom: auto; top: calc(100% + 6px); }
.dock { position: fixed; left: 14px; bottom: 14px; display: flex; flex-direction: column; align-items: flex-start; gap: 8px; }
.pill { pointer-events: auto; display: flex; align-items: center; gap: 8px; height: 34px; padding: 0 5px 0 11px; border-radius: 999px;
  background: rgba(11,15,20,.94);
  border: 1px solid rgba(255,255,255,.09); box-shadow: 0 8px 28px rgba(0,0,0,.35); max-width: 360px; overflow: hidden;
  transition: max-width 200ms ease-out, padding 200ms ease-out, opacity 200ms; opacity: 0; transform: translateY(6px); }
.on .pill, .paused .pill, .claim .pill { opacity: 1; transform: none; }
.pill.mini { max-width: 34px; padding: 0 0 0 11px; }
.pill.mini .label, .pill.mini button { opacity: 0; }
.dot { width: 8px; height: 8px; flex: none; border-radius: 50%; background: #5EEAD4; }
.busy .dot { animation: pulse 1.2s ease-in-out infinite; }
@keyframes pulse { 50% { box-shadow: 0 0 0 6px rgba(94,234,212,.06); } }
.paused .dot { background: #FBBF24; box-shadow: 0 0 0 3px rgba(251,191,36,.2); animation: none; }
.rec .pill { opacity: 1; transform: none; }
.rec .pill:not(.mini) { padding-right: 13px; }
.rec .dot { background: #F87171; box-shadow: 0 0 0 3px rgba(248,113,113,.22); animation: none; }
.label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; color: #E6EDF3; letter-spacing: .01em; transition: opacity 150ms; }
.label small { color: #8B98A5; font-weight: 500; margin-left: 2px; }
.label small:empty { display: none; }
button { all: unset; cursor: pointer; font: 600 11.5px/1 inherit; font-family: inherit; padding: 7px 11px; border-radius: 999px; transition: background 150ms, opacity 150ms, transform 120ms; white-space: nowrap; }
button:active { transform: scale(.97); }
button:focus-visible { outline: 2px solid #5EEAD4; outline-offset: 2px; }
.stop { background: rgba(248,113,113,.14); color: #FCA5A5; }
.stop:hover { background: rgba(248,113,113,.26); }
.resume { background: rgba(251,191,36,.16); color: #FCD34D; }
.resume:hover { background: rgba(251,191,36,.28); }
.card { pointer-events: auto; width: 300px; padding: 14px; border-radius: 14px; background: #11161D; border: 1px solid #1E2630;
  box-shadow: 0 16px 48px rgba(0,0,0,.45); animation: rise 180ms ease-out; }
@keyframes rise { from { transform: translateY(8px); opacity: 0; } }
.card h4 { margin: 0 0 4px; font: 600 13px/1.35 inherit; font-family: inherit; color: #E6EDF3; }
.card p { margin: 0 0 12px; color: #8B98A5; font-size: 12px; line-height: 1.45; }
.card .row { display: flex; gap: 6px; flex-wrap: wrap; }
.primary { background: #5EEAD4; color: #04211F; }
.primary:hover { filter: brightness(1.06); }
.ghost { background: rgba(255,255,255,.06); color: #E6EDF3; }
.ghost:hover { background: rgba(255,255,255,.1); }
.deny { color: #FCA5A5; }
.badge { position: fixed; padding: 1px 4px; border-radius: 4px; font: 700 10px/1.2 ui-monospace, SFMono-Regular, Menlo, monospace; color: #04211F;
  background: #5EEAD4; box-shadow: 0 0 0 1px rgba(11,15,20,.8); white-space: nowrap; }
.badgebox { position: fixed; border: 1.5px solid rgba(94,234,212,.85); border-radius: 3px; }
.pick { position: fixed; border: 2px solid #5EEAD4; border-radius: 6px; background: rgba(94,234,212,.1); transition: all 60ms linear; }
.picktip { position: fixed; left: 50%; top: 14px; transform: translateX(-50%); pointer-events: none; padding: 8px 12px; border-radius: 999px; background: rgba(11,15,20,.88); border: 1px solid #1E2630; }
.noanim * { transition: none !important; animation: none !important; }
`;

const MARK_DOT = `<span class="dot"></span>`;

class Overlay {
  private host: HTMLElement | null = null;
  private root: HTMLElement | null = null;
  private els: Record<string, HTMLElement> = {};
  private state: OverlayState | null = null;
  private miniTimer: ReturnType<typeof setTimeout> | null = null;
  private busyTimer: ReturnType<typeof setTimeout> | null = null;
  private restTimer: ReturnType<typeof setTimeout> | null = null;
  /** where the drawn cursor is; off-screen until the first move */
  private last = { x: -40, y: -40 };
  /** each glide bows to the other side of the straight line than the one before */
  private bow = 1;
  private glideId = 0;

  private mount(): boolean {
    if (!isTop) return false;
    if (this.host?.isConnected) return true;
    for (const old of Array.from(document.querySelectorAll(OVERLAY_TAG))) old.remove();
    const host = document.createElement(OVERLAY_TAG);
    host.style.cssText =
      "position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important;display:block!important;contain:strict;";
    const sr = host.attachShadow({ mode: "closed" });
    sr.innerHTML = `<style>${CSS}</style><div class="root"><div class="glow"></div><div class="ring"><span class="chip"></span></div><div class="ripple"></div><div class="cursor"><span class="halo"></span><svg viewBox="0 0 22 22" aria-hidden="true"><path d="M3 1.5 L3 17 L7.2 12.8 L10.3 20 L13.1 18.8 L10 11.8 L16.2 11.8 Z" fill="#5EEAD4" stroke="#0B0F14" stroke-width="1.4" stroke-linejoin="round"/></svg><span class="tag"></span></div><div class="caption" role="status" aria-live="polite"><div class="now"><span class="n"></span><span class="say"></span><button class="speed" title="Change the demo pace"></button></div><div class="before"></div><div class="bar"><i></i></div></div><div class="layer"></div><div class="dock"><div class="cardslot"></div><div class="pill"></div></div></div>`;
    const q = (s: string) => sr.querySelector(s) as HTMLElement;
    this.root = q(".root");
    this.els = {
      glow: q(".glow"),
      ring: q(".ring"),
      chip: q(".chip"),
      ripple: q(".ripple"),
      cursor: q(".cursor"),
      tag: q(".tag"),
      caption: q(".caption"),
      capN: q(".caption .n"),
      capSay: q(".caption .say"),
      capBefore: q(".caption .before"),
      capBar: q(".caption .bar i"),
      capSpeed: q(".caption .speed"),
      layer: q(".layer"),
      pill: q(".pill"),
      cardslot: q(".cardslot"),
    };
    (document.documentElement ?? document.body).appendChild(host);
    this.host = host;
    if (reduced()) this.root.classList.add("noanim");
    return true;
  }

  /** The user is recording a flow on this tab from the panel: say so on the page, whatever the overlay setting. */
  private rec = false;

  recording(on: boolean): void {
    this.rec = on;
    this.setState(this.state ?? { enabled: true, mode: "fast", speed: 1, owned: false, paused: false, takeover: false, agent: "" });
  }

  setState(s: OverlayState): void {
    this.state = s;
    const rec = this.rec && !s.owned && !s.approval;
    const visible = rec || (s.enabled && (s.owned || Boolean(s.approval)));
    if (!visible) {
      if (this.root) this.root.className = "root hidden";
      return;
    }
    if (!this.mount() || !this.root) return;
    this.root.className = `root${rec ? " rec" : ""}${s.owned && !s.paused && !s.takeover ? " on" : ""}${s.paused || s.takeover ? " paused" : ""}${s.approval ? " claim" : ""}${s.mode === "demo" ? " demo" : ""}${reduced() ? " noanim" : ""}`;
    if (s.mode !== "demo" || s.paused || s.takeover) {
      this.els.cursor?.classList.remove("show");
      this.els.caption?.classList.remove("show");
      this.els.ring?.classList.remove("spot");
    }
    if (this.els.tag) this.els.tag.textContent = s.agent || "Agent";
    const speed = this.els.capSpeed;
    if (speed) {
      speed.textContent = `${s.speed}×`;
      speed.onclick = (e) => {
        if (!e.isTrusted) return;
        const next = DEMO_SPEEDS[(DEMO_SPEEDS.indexOf(s.speed) + 1) % DEMO_SPEEDS.length] ?? 1;
        this.send({ helmUi: 1, action: "speed", speed: next });
      };
    }
    this.renderPill();
    this.renderCard();
  }

  private renderPill(): void {
    const s = this.state;
    const pill = this.els.pill;
    if (!s || !pill) return;
    if (!s.owned && s.approval) {
      pill.style.display = "none";
      return;
    }
    pill.style.display = "";
    pill.innerHTML = "";
    pill.insertAdjacentHTML("beforeend", MARK_DOT);
    const label = document.createElement("span");
    label.className = "label";
    const btn = document.createElement("button");
    if (this.rec && !s.owned) {
      label.innerHTML = "Recording a flow <small>· Helm panel</small>";
      pill.append(label);
      pill.classList.remove("mini");
      this.scheduleMini();
      return;
    }
    if (s.takeover) {
      label.textContent = "You're in control";
      btn.className = "resume";
      btn.textContent = "Hand back";
      btn.title = "Let the agent continue";
      btn.onclick = (e) => e.isTrusted && this.send({ helmUi: 1, action: "resume" });
    } else if (s.paused) {
      label.innerHTML = "Paused <small>· agent stopped</small>";
      btn.className = "resume";
      btn.textContent = "Resume";
      btn.title = "Resume Helm";
      btn.onclick = (e) => e.isTrusted && this.send({ helmUi: 1, action: "resume" });
    } else {
      const step = document.createElement("small");
      label.append(`${s.agent || "Agent"} is driving`, step);
      this.els.step = step;
      btn.className = "stop";
      btn.textContent = "Stop";
      btn.title = "Stop the agent (Alt+Shift+P)";
      btn.onclick = (e) => e.isTrusted && this.send({ helmUi: 1, action: "stop" });
    }
    pill.append(label, btn);
    pill.classList.remove("mini");
    this.scheduleMini();
  }

  /** The approval the card currently shows; state updates for the same approval leave it alone. */
  private cardFor: string | null = null;
  private cardGuard: CardGuard | null = null;

  private renderCard(): void {
    const slot = this.els.cardslot;
    if (!slot) return;
    const a = this.state?.approval;
    if ((a?.id ?? null) === this.cardFor && slot.firstChild) return;
    this.cardGuard?.stop();
    this.cardGuard = null;
    slot.innerHTML = "";
    this.cardFor = a?.id ?? null;
    if (!a) return;
    const card = document.createElement("div");
    card.className = "card";
    const h = document.createElement("h4");
    const p = document.createElement("p");
    const who = a.agent ?? "The agent";
    if (a.kind === "claim") {
      h.textContent = `${who} wants to drive this tab`;
      p.textContent = a.reason ?? "It will be able to read the page, click, type and navigate here.";
    } else if (a.kind === "deep") {
      h.textContent = "Turn on deep mode?";
      p.textContent = "Trusted input, full screenshots, network bodies. The browser shows a debugging banner while it is on.";
    } else if (a.kind === "risky") {
      h.textContent = "Allow this action?";
      p.textContent = a.reason ?? "This looks like a purchase, transfer or deletion.";
    } else if (a.kind === "close") {
      h.textContent = `${who} wants to close this tab`;
      p.textContent = "You opened this tab. It can be reopened from the Helm panel.";
    } else if (a.kind === "download") {
      h.textContent = `${who} wants to save a file`;
      p.textContent = a.reason ?? "The file goes to your download folder.";
    } else if (a.kind === "upload") {
      h.textContent = `${who} wants to send files`;
      p.textContent = a.reason ?? "The files come from this computer.";
    } else {
      h.textContent = "Sensitive site";
      p.textContent = a.reason ?? "This site is on your sensitive list.";
    }
    const row = document.createElement("div");
    row.className = "row";
    const guard = new CardGuard(card);
    const mk = (cls: string, text: string, d: ApprovalDecision) => {
      const b = document.createElement("button");
      b.className = cls;
      b.textContent = text;
      b.onclick = (e) => {
        if (!e.isTrusted) return; // pages cannot approve themselves
        // a card that just appeared, or that the page covers, cannot be clicked into a yes
        if (d !== "deny" && !guard.armed) return;
        this.send({ helmUi: 1, action: "decide", id: a.id, decision: d });
      };
      return b;
    };
    row.append(mk("primary", a.kind === "claim" ? "Allow once" : "Allow", "once"));
    if (a.kind === "claim") row.append(mk("ghost", "This site for 1 hour", "hour"));
    if (a.kind === "claim" || a.kind === "deep") row.append(mk("ghost", "Always this site", "always"));
    row.append(mk("ghost deny", "Deny", "deny"));
    card.append(h, p, row);
    slot.append(card);
    this.cardGuard = guard;
    guard.start();
  }

  private send(m: UiMessage): void {
    try {
      void chrome.runtime.sendMessage(m).catch(() => {});
    } catch {
      /* extension reloaded */
    }
  }

  private scheduleMini(): void {
    if (this.miniTimer) clearTimeout(this.miniTimer);
    if (this.state?.paused || this.state?.takeover) return;
    this.miniTimer = setTimeout(() => this.els.pill?.classList.add("mini"), 4000);
  }

  private busy(): void {
    this.root?.classList.add("busy");
    this.els.pill?.classList.remove("mini");
    this.scheduleMini();
    if (this.busyTimer) clearTimeout(this.busyTimer);
    if (this.restTimer) clearTimeout(this.restTimer);
    this.busyTimer = setTimeout(() => {
      this.root?.classList.remove("busy");
      this.els.ring?.classList.remove("show", "spot");
      if (this.els.step) this.els.step.textContent = "";
    }, RING_LINGER_MS);
    // the cursor rests where it stopped between steps, as a person's would
    this.restTimer = setTimeout(() => {
      this.els.cursor?.classList.remove("show");
      this.els.caption?.classList.remove("show");
    }, CURSOR_LINGER_MS);
  }

  /** Demo pace: waits get shorter as the user turns the speed up. */
  pace(ms: number): number {
    return this.state?.mode === "demo" ? ms / (this.state.speed || 1) : ms;
  }

  private steps = 0;
  private saying = "";

  /** Demo caption: say the step in words, keep the one before it underneath. */
  private narrate(label: string, name: string, rect: DOMRect): void {
    const cap = this.els.caption;
    const say = this.els.capSay;
    if (!cap || !say || !this.demo) return;
    const [doing, done] = VERBS[label] ?? [label, label];
    if (this.els.capBefore) this.els.capBefore.textContent = this.saying ? `✓ ${this.saying}` : "";
    this.saying = `${done}${name ? ` ${name}` : ""}`;
    this.steps++;
    if (this.els.capN) this.els.capN.textContent = String(this.steps);
    say.innerHTML = "";
    const b = document.createElement("b");
    b.textContent = name;
    say.append(`${doing} `, b);
    say.classList.remove("in");
    void say.offsetWidth;
    say.classList.add("in");
    // keep out of the way of a target near the bottom of the page
    const low = rect.bottom > innerHeight - 130 && rect.top > 120;
    cap.style.bottom = low ? "auto" : "";
    cap.style.top = low ? "22px" : "";
    cap.classList.add("show");
    this.els.ring?.classList.add("spot");
  }

  /** The thin bar under the caption fills while the step is on its way. */
  private progress(ms: number): void {
    const bar = this.els.capBar;
    if (!bar) return;
    bar.classList.remove("run");
    bar.style.setProperty("--step", `${Math.round(ms)}ms`);
    void bar.offsetWidth;
    bar.classList.add("run");
  }

  private get active(): boolean {
    return Boolean(this.state?.enabled && isTop) && this.mount();
  }

  /** Demo mode on a page someone can actually watch: the only case where motion is worth waiting for. */
  get demo(): boolean {
    return this.state?.mode === "demo" && this.active && !document.hidden && !reduced();
  }

  /**
   * Show what the agent is about to use. Fast mode marks the target and returns at once; demo mode
   * also walks the cursor there and resolves when it has landed.
   */
  async point(el: Element, label: string): Promise<void> {
    // eco mode draws nothing per step: no layout reads, no paint, the page is left alone
    if (!this.active || this.state?.mode === "eco") return;
    const r = el.getBoundingClientRect();
    // the accessible name, so a field reads as its label and never as what was typed into it
    const name = targetOf(el).name.slice(0, 48);
    this.showRing(r, label, name);
    await this.moveCursor(r.left + r.width / 2, r.top + Math.min(r.height / 2, 20));
  }

  async pointAt(x: number, y: number, label: string): Promise<void> {
    if (!this.active || this.state?.mode === "eco") return;
    this.showRing(new DOMRect(x - 12, y - 12, 24, 24), label, `${Math.round(x)},${Math.round(y)}`);
    await this.moveCursor(x, y);
  }

  private showRing(r: DOMRect, label: string, name: string): void {
    const ring = this.els.ring;
    const chip = this.els.chip;
    if (!ring || !chip) return;
    const pad = 4;
    ring.style.left = `${r.left - pad}px`;
    ring.style.top = `${r.top - pad}px`;
    ring.style.width = `${r.width + pad * 2}px`;
    ring.style.height = `${r.height + pad * 2}px`;
    ring.classList.toggle("below", r.top < 40);
    chip.innerHTML = "";
    const b = document.createElement("b");
    b.textContent = label;
    chip.append(b, document.createTextNode(name ? ` · ${name}` : ""));
    ring.classList.add("show");
    if (this.els.step) this.els.step.textContent = ` · ${label}${name ? ` ${name}` : ""}`;
    this.busy();
    this.narrate(label, name, r);
  }

  private place(x: number, y: number): void {
    this.last = { x, y };
    if (this.els.cursor) this.els.cursor.style.transform = `translate(${x}px, ${y}px)`;
  }

  private async moveCursor(x: number, y: number): Promise<void> {
    const c = this.els.cursor;
    if (!c) return;
    if (!this.demo) {
      // fast mode never waits; remember the spot so the click ripple lands on it
      this.glideId++;
      this.place(x, y);
      return;
    }
    const check = abortCheck();
    // the first move starts beside the agent pill instead of flying in from outside the page
    if (this.last.x < 0 || this.last.y < 0 || this.last.x > innerWidth || this.last.y > innerHeight) this.place(48, innerHeight - 48);
    c.classList.add("show");
    await this.glide(x, y);
    check();
    await sleep(this.pace(DWELL_MS));
    check();
  }

  /**
   * Walk the cursor along a gently bowed path, easing in and out, for a time that grows with the
   * distance (short hops are quick, a trip across the page takes most of a second).
   */
  private glide(x: number, y: number): Promise<void> {
    const from = { ...this.last };
    const dist = Math.hypot(x - from.x, y - from.y);
    const id = ++this.glideId;
    if (dist < 4) {
      this.place(x, y);
      return Promise.resolve();
    }
    const ms = this.pace(Math.min(GLIDE_MAX_MS, GLIDE_MIN_MS + dist * 0.6));
    this.progress(ms + this.pace(DWELL_MS));
    this.bow = -this.bow;
    const lift = Math.min(70, dist * 0.16) * this.bow;
    const cx = (from.x + x) / 2 - ((y - from.y) / dist) * lift;
    const cy = (from.y + y) / 2 + ((x - from.x) / dist) * lift;
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(backstop);
        if (id === this.glideId) this.place(x, y);
        resolve();
      };
      // frames stop coming if the tab is hidden mid-move; never leave the action waiting on them
      const backstop = setTimeout(finish, ms + 200);
      const t0 = performance.now();
      const frame = (now: number) => {
        if (done) return;
        if (id !== this.glideId) return finish();
        const p = Math.min(1, (now - t0) / ms);
        const e = p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2;
        const u = 1 - e;
        this.place(u * u * from.x + 2 * u * e * cx + e * e * x, u * u * from.y + 2 * u * e * cy + e * e * y);
        if (p < 1) requestAnimationFrame(frame);
        else finish();
      };
      requestAnimationFrame(frame);
    });
  }

  /** The click itself: the cursor dips and a ring spreads from the point. */
  ripple(): void {
    if (!this.active || reduced()) return;
    const c = this.els.cursor;
    if (c && this.demo) {
      c.classList.add("down");
      setTimeout(() => c.classList.remove("down"), 140);
    }
    // the action has happened: let the page show through again
    if (this.demo) setTimeout(() => this.els.ring?.classList.remove("spot"), 260);
    const rp = this.els.ripple;
    if (!rp) return;
    rp.style.left = `${this.last.x}px`;
    rp.style.top = `${this.last.y}px`;
    rp.classList.remove("go");
    void rp.offsetWidth;
    rp.classList.add("go");
  }

  hide(h: boolean): void {
    if (this.host) this.host.style.visibility = h ? "hidden" : "visible";
  }

  /** Ref badges over visible interactive elements, for annotated screenshots. */
  async annotate(items: { ref: string; rect: DOMRect }[] | null): Promise<void> {
    if (!this.mount()) return;
    const layer = this.els.layer;
    if (!layer) return;
    layer.innerHTML = "";
    if (this.root) this.root.classList.remove("hidden");
    if (!items) {
      if (this.state) this.setState(this.state);
      else if (this.root) this.root.className = "root hidden";
      return;
    }
    // hide the chrome of the overlay itself, keep only badges
    for (const k of ["glow", "ring", "cursor", "caption", "pill", "cardslot"]) {
      const e = this.els[k];
      if (e) e.style.visibility = "hidden";
    }
    const frag = document.createDocumentFragment();
    for (const it of items) {
      const box = document.createElement("div");
      box.className = "badgebox";
      Object.assign(box.style, {
        left: `${it.rect.left}px`,
        top: `${it.rect.top}px`,
        width: `${it.rect.width}px`,
        height: `${it.rect.height}px`,
      });
      const b = document.createElement("div");
      b.className = "badge";
      b.textContent = it.ref;
      Object.assign(b.style, { left: `${Math.max(0, it.rect.left - 2)}px`, top: `${Math.max(0, it.rect.top - 14)}px` });
      frag.append(box, b);
    }
    layer.append(frag);
    await nextFrame();
    await nextFrame();
  }

  restoreChrome(): void {
    for (const k of ["glow", "ring", "cursor", "caption", "pill", "cardslot"]) {
      const e = this.els[k];
      if (e) e.style.visibility = "";
    }
    if (this.els.layer) this.els.layer.innerHTML = "";
    if (this.state) this.setState(this.state);
  }

  private cancelPick: (() => void) | null = null;

  /**
   * Element picker: hover highlights, click picks; the page sees none of the pointer events.
   * One pick at a time (a new one cancels the old), and it gives up after PICK_TIMEOUT_MS so its
   * listeners never outlive the panel's request.
   */
  pick(): Promise<Element | null> {
    this.cancelPick?.();
    if (!this.mount() || !this.root || !this.host) return Promise.resolve(null);
    const root = this.root;
    root.classList.remove("hidden");
    const box = document.createElement("div");
    box.className = "pick";
    const tip = document.createElement("div");
    tip.className = "picktip";
    tip.textContent = "Click an element to copy its ref · Esc to cancel";
    this.els.layer?.append(box, tip);
    return new Promise((resolve) => {
      let current: Element | null = null;
      const move = (e: MouseEvent) => {
        const el = deepElementFromPoint(e.clientX, e.clientY);
        if (!el || el === this.host) return;
        current = el;
        const r = el.getBoundingClientRect();
        Object.assign(box.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
      };
      const swallow = (e: Event) => {
        if (!e.isTrusted) return;
        e.preventDefault();
        e.stopImmediatePropagation();
      };
      const click = (e: MouseEvent) => {
        if (!e.isTrusted) return;
        swallow(e);
        done(current);
      };
      const key = (e: KeyboardEvent) => {
        if (e.key === "Escape") {
          swallow(e);
          done(null);
        }
      };
      const swallowed = ["pointerdown", "pointerup", "mousedown", "mouseup", "auxclick", "contextmenu"] as const;
      const timer = setTimeout(() => done(null), PICK_TIMEOUT_MS);
      const done = (el: Element | null) => {
        clearTimeout(timer);
        this.cancelPick = null;
        removeEventListener("mousemove", move, true);
        removeEventListener("click", click, true);
        removeEventListener("keydown", key, true);
        for (const t of swallowed) removeEventListener(t, swallow, true);
        box.remove();
        tip.remove();
        if (this.state) this.setState(this.state);
        resolve(el);
      };
      this.cancelPick = () => done(null);
      addEventListener("mousemove", move, true);
      addEventListener("click", click, true);
      addEventListener("keydown", key, true);
      for (const t of swallowed) addEventListener(t, swallow, true);
    });
  }
}

export const overlay = new Overlay();

/** How long the target ring and the step text stay after an action. */
const RING_LINGER_MS = 1600;
/** How long the cursor rests in place after the last action before it fades. */
const CURSOR_LINGER_MS = 6000;
/** Cursor travel time: at least MIN, growing with distance up to MAX. */
const GLIDE_MIN_MS = 220;
const GLIDE_MAX_MS = 820;
/** The pause between arriving at a target and acting on it: long enough to read the caption. */
const DWELL_MS = 260;

/** Caption wording for each kind of step: while it happens, and once it is the step before. */
const VERBS: Record<string, [string, string]> = {
  Click: ["Clicking", "Clicked"],
  Type: ["Typing into", "Typed into"],
  Select: ["Choosing in", "Chose in"],
  Hover: ["Pointing at", "Pointed at"],
  Focus: ["Focusing", "Focused"],
  Drag: ["Dragging", "Dragged"],
  Drop: ["Dropping on", "Dropped on"],
  Scroll: ["Scrolling to", "Scrolled to"],
  Upload: ["Uploading to", "Uploaded to"],
  Submit: ["Submitting", "Submitted"],
};

function inView(el: Element): boolean {
  const r = el.getBoundingClientRect();
  return r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth;
}

/**
 * Bring an element into view before acting on it: at once in fast mode, with a smooth scroll the
 * viewer can follow in demo mode.
 */
export async function reveal(el: Element): Promise<void> {
  if (inView(el)) return;
  if (!overlay.demo) {
    scrolling(el, () => el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" as ScrollBehavior }));
    return;
  }
  el.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
  await scrollSettled(() => el.getBoundingClientRect().top);
}

/** Resolve when a smooth scroll has stopped moving `read()` (or after `capMs`). */
export async function scrollSettled(read: () => number, capMs = 1200): Promise<void> {
  const check = abortCheck();
  const t0 = performance.now();
  let prev = read();
  let still = 0;
  while (performance.now() - t0 < capMs) {
    await sleep(40);
    check();
    const now = read();
    still = Math.abs(now - prev) < 0.5 ? still + 1 : 0;
    prev = now;
    // a smooth scroll takes a frame or two to start; do not mistake that for the end
    if (still >= 3 && performance.now() - t0 > 160) return;
  }
}

/** Give up an unanswered pick after this long (the panel stops waiting at 120 s). */
const PICK_TIMEOUT_MS = 115_000;
/** An approval card must have been fully visible this long before its Allow buttons work. */
const CARD_ARM_MS = 500;

/**
 * Clickjacking guard for approval cards. Allow works only after the card has been on screen and
 * unobscured for CARD_ARM_MS. Where the browser supports occlusion tracking (IntersectionObserver
 * trackVisibility), a page element covering the card, or a filter/opacity trick, disarms it again.
 */
export class CardGuard {
  private visibleSince = 0;
  private observer: IntersectionObserver | null = null;

  constructor(private readonly card: Element) {}

  get armed(): boolean {
    return this.visibleSince > 0 && Date.now() - this.visibleSince >= CARD_ARM_MS;
  }

  start(): void {
    const tracks = "IntersectionObserver" in globalThis;
    if (!tracks) {
      this.visibleSince = Date.now();
      return;
    }
    try {
      this.observer = new IntersectionObserver(
        (entries) => {
          const e = entries[entries.length - 1] as IntersectionObserverEntry & { isVisible?: boolean };
          const visible = e.isIntersecting && e.isVisible !== false;
          this.visibleSince = visible ? this.visibleSince || Date.now() : 0;
        },
        { threshold: 1, trackVisibility: true, delay: 100 } as IntersectionObserverInit,
      );
      this.observer.observe(this.card);
    } catch {
      this.visibleSince = Date.now();
    }
  }

  stop(): void {
    this.observer?.disconnect();
    this.observer = null;
  }
}
