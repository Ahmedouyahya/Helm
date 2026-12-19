import { HelmError } from "@helm/shared";
import { textToBase64 } from "../base64.ts";
import { cdp } from "../cdp.ts";
import { markMocked } from "../network.ts";
import { compileUrlPattern } from "../url-pattern.ts";

export interface InterceptRule {
  id: string;
  url: string;
  do: "block" | "mock" | "redirect";
  status?: number;
  body?: string;
  contentType?: string;
  headers?: Record<string, string>;
  redirectUrl?: string;
  hits: number;
}

interface Compiled {
  rule: InterceptRule;
  matches: (url: string) => boolean;
}

/**
 * Per-tab request interception over the CDP Fetch domain. Fetch is enabled only while a tab has
 * rules; when the debugger session ends the rules go with it (forget), so a re-attached session
 * starts clean instead of believing Fetch is still on.
 */
export class InterceptRules {
  private readonly byTab = new Map<number, Compiled[]>();
  private readonly fetchOn = new Set<number>();

  list(tabId: number): InterceptRule[] {
    return (this.byTab.get(tabId) ?? []).map((c) => c.rule);
  }

  async add(tabId: number, spec: Omit<InterceptRule, "id" | "hits">): Promise<InterceptRule> {
    if (spec.do === "redirect" && !spec.redirectUrl) throw new HelmError("INVALID_ARGS", "redirect needs redirectUrl.");
    const rule: InterceptRule = { ...spec, id: `r${crypto.randomUUID().slice(0, 5)}`, hits: 0 };
    const list = this.byTab.get(tabId) ?? [];
    list.push({ rule, matches: compileUrlPattern(rule.url) });
    this.byTab.set(tabId, list);
    await this.sync(tabId);
    return rule;
  }

  async remove(tabId: number, id: string): Promise<boolean> {
    const list = this.byTab.get(tabId) ?? [];
    const i = list.findIndex((c) => c.rule.id === id);
    if (i < 0) return false;
    list.splice(i, 1);
    await this.sync(tabId);
    return true;
  }

  async clear(tabId: number): Promise<void> {
    this.byTab.delete(tabId);
    await this.sync(tabId);
  }

  /** The debugger session ended: rules and the Fetch flag are gone with it. */
  forget(tabId: number): void {
    this.byTab.delete(tabId);
    this.fetchOn.delete(tabId);
  }

  match(tabId: number, url: string): InterceptRule | undefined {
    return this.byTab.get(tabId)?.find((c) => c.matches(url))?.rule;
  }

  private async sync(tabId: number): Promise<void> {
    const any = Boolean(this.byTab.get(tabId)?.length);
    if (any && !this.fetchOn.has(tabId)) {
      await cdp(tabId, "Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] });
      this.fetchOn.add(tabId);
    } else if (!any && this.fetchOn.has(tabId)) {
      this.fetchOn.delete(tabId);
      await cdp(tabId, "Fetch.disable").catch(() => {});
    }
  }

  /** Fetch.requestPaused: apply the first matching rule, else let the request through. Never leaves a request paused. */
  async onPaused(tabId: number, p: Record<string, unknown>): Promise<void> {
    const requestId = String(p.requestId ?? "");
    const url = String((p.request as { url?: unknown } | undefined)?.url ?? "");
    const rule = this.match(tabId, url);
    try {
      if (!rule) {
        await cdp(tabId, "Fetch.continueRequest", { requestId });
        return;
      }
      rule.hits++;
      if (rule.do === "block") {
        await cdp(tabId, "Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
        markMocked(tabId, url, "blocked");
      } else if (rule.do === "redirect" && rule.redirectUrl) {
        await cdp(tabId, "Fetch.continueRequest", { requestId, url: rule.redirectUrl });
        markMocked(tabId, url, `redirected → ${rule.redirectUrl}`);
      } else {
        const headers = {
          "content-type": rule.contentType ?? "application/json",
          "access-control-allow-origin": "*",
          ...(rule.headers ?? {}),
        };
        await cdp(tabId, "Fetch.fulfillRequest", {
          requestId,
          responseCode: rule.status ?? 200,
          responseHeaders: Object.entries(headers).map(([name, value]) => ({ name, value })),
          body: textToBase64(rule.body ?? ""),
        });
        markMocked(tabId, url, `mocked ${rule.status ?? 200}`);
      }
    } catch {
      await cdp(tabId, "Fetch.continueRequest", { requestId }).catch(() => {});
    }
  }
}

export const interceptRules = new InterceptRules();
