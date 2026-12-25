/** What a message means, and the one queue all work goes through: there is one browser. */
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { AgentEvents, AgentResult } from "./agent.ts";
import { describeWhen, nextRun, parseWhen, takeDue } from "./schedule.ts";
import type { Store } from "./state.ts";
import type { Message } from "./telegram.ts";

export interface Phone {
  send(chatId: number, text: string): Promise<number>;
  edit(chatId: number, messageId: number, text: string): Promise<void>;
  photo(chatId: number, data: string, mimeType: string): Promise<void>;
}

export interface Work {
  agent(task: string, resume: string | undefined, on: AgentEvents, signal: AbortSignal): Promise<AgentResult>;
  /** a saved flow, replayed without a model */
  flow(name: string, vars: Record<string, string>, signal: AbortSignal): Promise<string>;
  flows(signal: AbortSignal): Promise<string>;
}

interface Task {
  text: string;
  /** set for a scheduled run: it starts a conversation of its own */
  job?: number;
}

const HELP = `Send what you want done, in your own words.
/run <flow> [name=value …]  replay a saved flow, no AI, fastest
/flows  list saved flows
/every 30m <task or /run …>  repeat (m or h)
/daily 08:00 <task or /run …>
/jobs  scheduled tasks
/cancel <number>  remove one
/stop  stop the running task and clear the queue
/status  what is going on
/new  start a new conversation`;

/** A tool's result ends with advice for an agent (site memory, saved flows); a person on a phone has no use for it. */
export const forPhone = (result: string) => result.replace(/\n\n(Saved flows for this site|Site memory for)[\s\S]*$/, "");

const PROGRESS_MS = 3000;
const MAX_QUEUE = 20;
const MAX_TRIES = 5;

/** "/run name with spaces key=value key2=a b" */
export function parseRun(rest: string): { name: string; vars: Record<string, string> } {
  const parts = rest.split(/\s+(?=[\w.-]+=)/);
  const name = /^[\w.-]+=/.test(parts[0] ?? "") ? "" : (parts.shift() ?? "").trim();
  return { name, vars: Object.fromEntries(parts.map((p) => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)])) };
}

export class App {
  private queue: Task[] = [];
  private current: { task: Task; ctrl: AbortController; started: number; step: string } | null = null;
  private tries = 0;
  /** counts /new, so that a task still running does not bring the old conversation back */
  private conversation = 0;
  /** the code that pairs a phone, while none is paired */
  readonly code = randomBytes(4).toString("hex");
  /** resolves when nothing runs (tests) */
  idle: Promise<void> = Promise.resolve();

  constructor(
    private readonly phone: Phone,
    private readonly work: Work,
    private readonly store: Store,
    private readonly timeoutMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** something runs or waits: no moment to restart */
  get busy(): boolean {
    return this.current !== null || this.queue.length > 0;
  }

  /** To the owner, when there is one. */
  say(text: string): void {
    const chat = this.store.data.chatId;
    if (chat !== undefined) void this.phone.send(chat, text).catch((e) => console.error(String(e.message ?? e)));
  }

  handle(m: Message): void {
    const { data } = this.store;
    if (data.chatId === undefined) return this.pair(m);
    // anybody can find a bot: everyone but the owner gets silence
    if (m.chatId !== data.chatId) return;
    const text = m.text.trim();
    const [cmd = "", ...words] = text.split(/\s+/);
    const rest = text.slice(cmd.length).trim();
    switch (cmd) {
      case "/start":
      case "/help":
        return this.say(HELP);
      case "/stop":
        return this.stop();
      case "/status":
        return this.say(this.status());
      case "/new":
        data.sessionId = undefined;
        this.conversation++;
        this.store.save();
        return this.say("New conversation.");
      case "/jobs":
        return this.say(data.jobs.map((j) => `${j.id}. ${describeWhen(j.when)}: ${j.text}`).join("\n") || "No scheduled tasks. See /help.");
      case "/cancel": {
        const id = Number(words[0]);
        const left = data.jobs.filter((j) => j.id !== id);
        if (left.length === data.jobs.length) return this.say(`No scheduled task ${words[0] ?? ""}. See /jobs.`);
        data.jobs = left;
        this.queue = this.queue.filter((t) => t.job !== id);
        this.store.save();
        return this.say(`Removed ${id}.`);
      }
      case "/every":
      case "/daily": {
        const when = parseWhen(cmd === "/every" ? "every" : "daily", words[0] ?? "");
        const task = rest.slice((words[0] ?? "").length).trim();
        // of the commands, only /run and /flows are work
        if (!when || !task || (task.startsWith("/") && !/^\/(run|flows)(\s|$)/.test(task)))
          return this.say("Like this: /every 30m check my inbox, or /daily 08:00 /run report");
        const job = { id: data.nextJob++, when, text: task, next: nextRun(when, this.now()) };
        data.jobs.push(job);
        this.store.save();
        return this.say(`Scheduled ${job.id}: ${describeWhen(when)}. First run ${new Date(job.next).toLocaleString()}.`);
      }
      default:
        if (cmd.startsWith("/") && cmd !== "/run" && cmd !== "/flows") return this.say(`Unknown command ${cmd}. See /help.`);
        this.add({ text });
    }
  }

  private pair(m: Message): void {
    const [cmd, code = ""] = m.text.trim().split(/\s+/);
    if (!m.private || cmd !== "/pair" || this.tries >= MAX_TRIES) return;
    const a = Buffer.from(code);
    const b = Buffer.from(this.code);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      this.tries++;
      return;
    }
    this.store.data.chatId = m.chatId;
    this.store.save();
    this.say(`Paired. Only this chat can give orders now.\n\n${HELP}`);
  }

  /** Call every few seconds: queues the scheduled tasks that are due. */
  tick(): void {
    if (this.store.data.chatId === undefined) return;
    const due = takeDue(this.store.data.jobs, this.now());
    if (!due.length) return;
    this.store.save();
    // a run that is slower than its schedule does not pile up
    for (const j of due)
      if (this.current?.task.job !== j.id && !this.queue.some((t) => t.job === j.id)) this.add({ text: j.text, job: j.id });
  }

  stop(say = true): void {
    const n = this.queue.length;
    this.queue = [];
    this.current?.ctrl.abort(new Error("Stopped."));
    if (say) this.say(this.current ? `Stopping.${n ? ` Dropped ${n} waiting.` : ""}` : "Nothing is running.");
  }

  private status(): string {
    const c = this.current;
    if (!c) return `Idle. ${this.store.data.jobs.length} scheduled.`;
    const s = Math.round((this.now() - c.started) / 1000);
    return `Running for ${s}s: ${c.task.text}\nNow: ${c.step}\nWaiting: ${this.queue.length}`;
  }

  private add(task: Task): void {
    if (this.queue.length >= MAX_QUEUE) return this.say("Too many tasks are waiting. /stop clears them.");
    this.queue.push(task);
    if (this.current) {
      if (task.job === undefined) this.say(`Queued (${this.queue.length} waiting).`);
      return;
    }
    this.idle = this.drain();
  }

  private async drain(): Promise<void> {
    for (let task = this.queue.shift(); task; task = this.queue.shift()) await this.run(task);
  }

  private async run(task: Task): Promise<void> {
    const chat = this.store.data.chatId!;
    const ctrl = new AbortController();
    const current = { task, ctrl, started: this.now(), step: "starting" };
    this.current = current;
    const timer = setTimeout(() => ctrl.abort(new Error("Stopped: it took too long.")), this.timeoutMs);
    const label = task.job === undefined ? "" : `[scheduled ${task.job}] `;
    let progress: number | undefined;
    let shown = 0;
    const step = (what: string) => {
      current.step = what;
      if (progress === undefined || this.now() - shown < PROGRESS_MS) return;
      shown = this.now();
      void this.phone.edit(chat, progress, `${label}Working: ${what}`).catch(() => {});
    };
    try {
      progress = await this.phone.send(chat, `${label}Working…`).catch(() => undefined);
      // /stop may have come while the phone was being told
      ctrl.signal.throwIfAborted();
      const [cmd = ""] = task.text.split(/\s+/);
      let out: string;
      if (cmd === "/flows") out = await this.work.flows(ctrl.signal);
      else if (cmd === "/run") {
        const { name, vars } = parseRun(task.text.slice(cmd.length).trim());
        out = name ? forPhone(await this.work.flow(name, vars, ctrl.signal)) : "Like this: /run report date=today. /flows lists them.";
      } else {
        const resume = task.job === undefined ? this.store.data.sessionId : undefined;
        const conversation = this.conversation;
        const on = { step, image: (d: string, t: string) => void this.phone.photo(chat, d, t).catch(() => {}) };
        const r = await this.work.agent(task.text, resume, on, ctrl.signal);
        // a failed resume (the transcript is gone) must not break every message after it
        if (task.job === undefined && conversation === this.conversation) {
          this.store.data.sessionId = r.failed ? undefined : r.sessionId;
          this.store.save();
        }
        out = r.failed ? `Failed: ${r.text}` : r.text;
      }
      await this.phone.send(chat, label + out);
    } catch (e) {
      const why = ctrl.signal.aborted ? (ctrl.signal.reason as Error).message : `Failed: ${(e as Error).message ?? e}`;
      await this.phone.send(chat, label + why).catch(() => {});
    } finally {
      clearTimeout(timer);
      this.current = null;
    }
  }
}
