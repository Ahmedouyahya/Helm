import { HelmError, WATCH_WAIT_MAX_S } from "@helm/shared";
import { raceSignal, sleep } from "../core/cancellation.ts";
import { originOf, store } from "../core/store.ts";
import { currentTab } from "../services/agent-tabs.ts";
import {
  deleteFlow,
  flowsReady,
  listFlows,
  lostSteps,
  pausedRun,
  type RunCtx,
  resumeFlow,
  runEach,
  runFlow,
  saveLast,
  showFlow,
  startRecording,
  stopRecording,
} from "../services/flows.ts";
import { checkText } from "../services/guard.ts";
import { listSecrets } from "../services/secrets.ts";
import { checkUpdate, installUpdate, reloadSoon, updateText } from "../services/update.ts";
import { listWatches, noWatch, startWatch, stopWatches, waitForWatch } from "../services/watch.ts";
import { ok } from "./common.ts";
import { byAction, type ToolSpecs } from "./types.ts";

const WATCH_WAIT_DEFAULT_S = 60;

/** Secrets, long-running watches and Helm's own updates. */
/** An install that takes longer goes on by itself; the agent is told to look again. */
const INSTALL_WAIT_MS = 160_000;

export const extraTools = {
  browser_secrets: {
    describe: () => ({ doing: "Listing saved secrets", done: "Listed saved secrets" }),
    scope: "none",
    async run() {
      const all = listSecrets();
      if (!all.length)
        return ok(
          "No secrets are saved. The user can add one in the Helm panel under Settings (name, value, and the sites it may be typed on).",
        );
      const lines = all.map((s) => `- "${s.name}"${s.note ? `: ${s.note}` : ""} (allowed on ${s.sites.join(", ")})`);
      return ok(
        `Saved secrets (names only; the values are never shown to you):\n${lines.join("\n")}\nUse one with browser_type {secret: "<name>", ...} on an allowed site.`,
      );
    },
  },

  browser_watch: {
    describe: (a) =>
      byAction(a.action, {
        start: ["Starting to watch the page", "Started watching the page"],
        wait: ["Waiting for something new on a watched page", "Waited on watched pages"],
        list: ["Listing watches", "Listed watches"],
        stop: ["Stopping a watch", "Stopped watching"],
      }),
    // starting a watch reads a tab, so it needs the tab's grant and its turn; waiting must not hold the tab
    scope: (a) => (a.action === "start" ? "tab" : "none"),
    changes: false,
    async run(a, ctx) {
      if (a.action === "start") return ok(await startWatch(ctx.tabId, ctx, a));
      if (a.action === "list") return ok(await listWatches(ctx));
      if (a.action === "stop") {
        const n = await stopWatches(a.id, ctx);
        if (!n && a.id) throw new HelmError("INVALID_ARGS", noWatch(a.id));
        return ok(n ? `Stopped ${n} watch${n === 1 ? "" : "es"}.` : "Nothing was being watched.");
      }
      // a batch holds its tab's turn for as long as it runs: a long wait inside one would freeze the tab
      if (ctx.batch) throw new HelmError("INVALID_ARGS", "browser_watch wait cannot run inside browser_batch.", "Call it on its own.");
      const seconds = Math.min(a.timeoutSec ?? WATCH_WAIT_DEFAULT_S, WATCH_WAIT_MAX_S);
      ctx.summary("Waiting for something new on a watched page");
      const text = await waitForWatch(a.id, seconds * 1000, ctx.signal, ctx);
      return ok(text, text.startsWith("Nothing new") ? "Nothing new on watched pages" : "Read changes from watched pages");
    },
  },

  browser_update: {
    describe: (a) =>
      byAction(a.action, {
        check: ["Checking for a newer Helm", "Checked for a newer Helm"],
        install: ["Updating Helm", "Updated Helm"],
        reload: ["Reloading the Helm extension", "Reloaded the Helm extension"],
      }),
    scope: "none",
    async run(a, ctx) {
      if (a.action === "check") return ok(updateText(await checkUpdate()));
      if (a.action === "install") {
        const work = installUpdate();
        const r = await raceSignal(Promise.race([work, sleep(INSTALL_WAIT_MS).then(() => null)]), ctx.signal);
        if (!r) {
          void work.catch(() => {});
          return ok('The update is still being built. Call browser_update {action:"check"} in a minute.');
        }
        if (!r.ready) return ok(r.text);
        reloadSoon();
        return ok(
          `${r.text}\nThe extension reloads now and the connection comes back by itself in a few seconds. The running bridge switches to the new version by itself when it is idle (on Windows, with the next agent session). Nothing else to do.`,
        );
      }
      reloadSoon();
      return ok(
        "Reloading the extension now. The connection drops for a few seconds and comes back by itself; then call browser_tabs to carry on. Your tabs, watches and saved flows are kept.",
      );
    },
  },

  browser_flow: {
    describe: (a) =>
      byAction(a.action, {
        list: ["Listing saved flows", "Listed saved flows"],
        run: [`Running flow "${a.name ?? ""}"`, `Ran flow "${a.name ?? ""}"`],
        resume: ["Resuming a flow", "Resumed a flow"],
        record: [`Recording flow "${a.name ?? ""}"`, `Started recording "${a.name ?? ""}"`],
        stop: ["Saving the recording", "Saved the recording"],
        save: [`Saving flow "${a.name ?? ""}"`, `Saved flow "${a.name ?? ""}"`],
        show: [`Reading flow "${a.name ?? ""}"`, `Read flow "${a.name ?? ""}"`],
        delete: [`Deleting flow "${a.name ?? ""}"`, `Deleted flow "${a.name ?? ""}"`],
      }),
    // values may be passwords: Activity shows which were given, not what they are
    redact: (a) => ({
      ...a,
      ...(a.vars ? { vars: hideValues(a.vars) } : {}),
      ...(a.each ? { each: a.each.map(hideValues) } : {}),
      ...(a.replace && "text" in a.replace.args ? { replace: { ...a.replace, args: { ...a.replace.args, text: "•••" } } } : {}),
    }),
    scope: (a) => (["run", "resume", "record", "save"].includes(a.action) ? "tab" : "none"),
    changes: false,
    tabOf: (a) => {
      if (a.action !== "resume") return undefined;
      try {
        return pausedRun(a.run).tabId;
      } catch {
        return undefined;
      }
    },
    async run(a, ctx) {
      await flowsReady;
      const owner = ctx.session?.id ?? "agent";
      // a flow's steps run inside this call, which holds the tab's turn; each step is its own Activity row
      const rc: RunCtx = {
        tabId: ctx.tabId,
        url: ctx.url,
        activityId: ctx.activityId,
        signal: ctx.signal,
        owner,
        run: ctx.run,
        summary: ctx.summary,
      };
      switch (a.action) {
        case "list": {
          // the flows of the page the agent is on come first
          const tab = currentTab(ctx);
          const here = tab === undefined ? null : originOf((await chrome.tabs.get(tab).catch(() => null))?.url);
          const all = [...listFlows()].sort((x, y) => Number(y.site === here) - Number(x.site === here));
          if (!all.length)
            return ok(
              'No saved flows yet. Record one with browser_flow {action:"record", name}, or save steps you just did with browser_flow {action:"save", name, last}.',
            );
          return ok(
            all
              .slice(0, 40)
              .map(
                (f) =>
                  `"${f.name}" on ${f.site}: ${f.steps.length} steps${f.vars.length ? `, vars ${f.vars.join(", ")}` : ""}${f.description ? ` - ${f.description}` : ""}`,
              )
              .join("\n"),
          );
        }
        case "show":
          return ok(showFlow(a.name ?? ""));
        case "delete":
          return ok((await deleteFlow(a.name ?? "")) ? `Deleted "${a.name}".` : `There is no flow named "${a.name}".`);
        case "record": {
          if (!a.name) throw new HelmError("INVALID_ARGS", 'Name the flow: browser_flow {action:"record", name}.');
          const site = await startRecording(ctx.tabId, "agent", owner, a.name, a.description);
          return ok(
            `Recording "${a.name}" on ${site}. Your next steps on this tab are saved; call browser_flow {action:"stop"} when done.`,
          );
        }
        case "stop": {
          const lost = lostSteps(owner);
          const f = await stopRecording(owner, a.name, a.description);
          return ok(
            f
              ? `Saved "${f.name}": ${f.steps.length} steps.${f.vars.length ? ` It needs vars ${f.vars.join(", ")} to run.` : ""}${lost}`
              : `Nothing was recorded.${lost}`,
          );
        }
        case "save": {
          if (!a.name) throw new HelmError("INVALID_ARGS", "Name the flow.");
          const f = await saveLast(ctx.tabId, ctx.url, a.name, a.last ?? 10, a.hand, a.description);
          return ok(`Saved "${f.name}" (${f.steps.length} steps):\n${showFlow(f.name).split("\n").slice(2).join("\n")}`);
        }
        case "run": {
          if (a.each) {
            const sets = a.each.map((e) => ({ ...a.vars, ...e }));
            return ok((await runEach(a.name ?? "", rc, { sets, done: 0, total: sets.length })).text);
          }
          return ok((await runFlow(a.name ?? "", rc, a.vars ?? {})).text);
        }
        case "resume": {
          const p = pausedRun(a.run);
          if (p.tabId !== ctx.tabId)
            throw new HelmError("INVALID_ARGS", `Run ${p.run} is paused on tab ${p.tabId}.`, `Pass tabId ${p.tabId}.`);
          return ok((await resumeFlow(p, rc, { skip: a.skip, replace: a.replace })).text);
        }
      }
    },
  },

  browser_guard: {
    describe: (a) =>
      byAction(a.action, {
        status: ["Reading Helm guard settings", "Read Helm guard settings"],
        check: ["Checking text for injection", "Checked text for injection"],
      }),
    scope: "none",
    async run(a) {
      const s = store.settings;
      if (a.action === "status") {
        const model =
          s.reviewerUrl && s.reviewerModel ? ` A reviewer model (${s.reviewerModel}) gives a second opinion on what the rules flag.` : "";
        return ok(
          s.guard === "off"
            ? "Helm guard is off. The user can turn it on in the Helm panel under Settings. You can still use browser_guard check on text."
            : s.guard === "strict"
              ? `Helm guard is strict: page text aimed at agents is removed from results, and the user is asked before any flagged call.${model}`
              : `Helm guard is on: page text aimed at agents is marked, and the user is asked before high-risk calls.${model}`,
        );
      }
      if (!a.text) throw new HelmError("INVALID_ARGS", 'browser_guard check needs "text".');
      return ok(await checkText(a.text));
    },
  },
} satisfies ToolSpecs;

const hideValues = (v: Record<string, string>) => Object.fromEntries(Object.keys(v).map((k) => [k, "•••"]));
