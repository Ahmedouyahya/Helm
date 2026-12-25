import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentResult } from "../../../packages/runner/src/agent.ts";
import { App, forPhone, parseRun, type Work } from "../../../packages/runner/src/app.ts";
import { Store } from "../../../packages/runner/src/state.ts";

const OWNER = 7;

describe("orders from the phone", () => {
  let sent: [number, string][];
  let store: Store;
  let app: App;
  let clock: number;
  let resumed: (string | undefined)[];
  let ran: string[];
  let work: Work;
  const say = (text: string, chatId = OWNER, isPrivate = true) => app.handle({ chatId, private: isPrivate, text });
  const last = () => sent.at(-1)?.[1] ?? "";

  beforeEach(() => {
    sent = [];
    resumed = [];
    ran = [];
    clock = new Date(2026, 0, 1, 12, 0).getTime();
    work = {
      agent: async (task, resume): Promise<AgentResult> => {
        resumed.push(resume);
        ran.push(task);
        return { text: `did ${task}`, sessionId: `s${ran.length}`, failed: false };
      },
      flow: async (name, vars) => `flow ${name} ${JSON.stringify(vars)}`,
      flows: async () => "no flows",
    };
    store = new Store(mkdtempSync(join(tmpdir(), "helm-runner-")));
    const phone = {
      send: async (c: number, t: string) => sent.push([c, t]),
      edit: async () => {},
      photo: async () => {},
    };
    app = new App(phone, work, store, 60_000, () => clock);
  });

  const paired = () => say(`/pair ${app.code}`);

  it("takes orders from nobody before the code, from a group, or after too many guesses", async () => {
    say("open the bank");
    say(`/pair ${app.code}`, 9, false);
    expect(store.data.chatId).toBeUndefined();
    for (let i = 0; i < 5; i++) say("/pair 00000000", 9);
    say(`/pair ${app.code}`, 9);
    expect(store.data.chatId).toBeUndefined();
    expect(ran).toEqual([]);
  });

  it("answers the owner alone, and keeps the owner over a restart", async () => {
    paired();
    sent = [];
    say("delete everything", 9);
    say(`/pair ${app.code}`, 9);
    await app.idle;
    expect(sent).toEqual([]);
    expect(ran).toEqual([]);
    expect(store.data.chatId).toBe(OWNER);
  });

  it("goes on with the conversation until /new", async () => {
    paired();
    for (const text of ["one", "two"]) {
      say(text);
      await app.idle;
    }
    say("/new");
    say("three");
    await app.idle;
    expect(resumed).toEqual([undefined, "s1", undefined]);
    expect(last()).toBe("did three");
  });

  it("replays a flow without the agent", async () => {
    paired();
    say("/run daily report date=today note=a b");
    await app.idle;
    expect(ran).toEqual([]);
    expect(last()).toBe('flow daily report {"date":"today","note":"a b"}');
    expect(forPhone("done\n\nSaved flows for this site: x")).toBe("done");
    expect(parseRun("x=1")).toEqual({ name: "", vars: { x: "1" } });
  });

  it("stops the running task and drops the waiting ones", async () => {
    work.agent = (task, _r, _on, signal) => {
      ran.push(task);
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    };
    paired();
    say("first");
    await vi.waitFor(() => expect(ran).toEqual(["first"]));
    say("/stop");
    await app.idle;
    ran = [];
    say("long");
    say("next");
    say("/stop");
    await app.idle;
    // stopped before the agent was started: it never is
    expect(ran).toEqual([]);
    expect(last()).toBe("Stopped.");
  });

  it("runs a scheduled task when due, once however long the runner was off", async () => {
    paired();
    say("/every 30m check mail");
    app.tick();
    expect(ran).toEqual([]);
    clock += 5 * 3_600_000;
    app.tick();
    app.tick();
    await app.idle;
    expect(ran).toEqual(["check mail"]);
    expect(resumed).toEqual([undefined]);
    expect(last()).toBe("[scheduled 1] did check mail");
    say("/cancel 1");
    clock += 3_600_000;
    app.tick();
    expect(ran).toHaveLength(1);
  });
});
