import { VERSION } from "@helm/shared";
import type { NetEntry } from "../../common/types.ts";
import { store } from "../core/store.ts";
import { cdp, enableDomain, isAttached, onDetached, onEvent } from "./cdp.ts";
import { redactBody } from "./privacy.ts";
import { compileUrlPattern } from "./url-pattern.ts";

/** Network log per tab, fed by CDP (deep mode, full detail) or webRequest (metadata). */
const logs = new Map<number, Map<string, NetEntry>>();
/** Requests kept per tab; the oldest are dropped first. */
const CAP = 1000;
/** Requests open longer than this (long-polling, SSE, WebSockets) do not keep a page from being idle. */
const LONG_LIVED_MS = 10_000;
/** in-flight request ids per tab with their start time, tracked for every tab (cheap) to answer "network idle" */
const inflight = new Map<number, Map<string, number>>();
const lastActivity = new Map<number, number>();
const cdpUnsub = new Map<number, () => void>();

function logFor(tabId: number): Map<string, NetEntry> {
  let m = logs.get(tabId);
  if (!m) logs.set(tabId, (m = new Map()));
  return m;
}

function upsert(tabId: number, id: string, patch: Partial<NetEntry> & { url?: string }): void {
  const log = logFor(tabId);
  let e = log.get(id);
  if (!e) {
    if (!patch.url) return;
    e = { id, tabId, url: patch.url, method: "GET", type: "other", started: Date.now(), source: "webRequest", ...patch } as NetEntry;
    log.set(id, e);
    if (log.size > CAP) {
      const first = log.keys().next().value;
      if (first !== undefined) log.delete(first);
    }
  } else Object.assign(e, patch);
  if (store.panels.size) store.emit({ type: "net", tabId, entry: e });
}

export function isCapturing(tabId: number): boolean {
  return Boolean(store.peek(tabId)?.netCapture);
}

export function entries(tabId: number): NetEntry[] {
  return [...(logs.get(tabId)?.values() ?? [])];
}

export function clearLog(tabId: number): void {
  logs.delete(tabId);
}

export async function startCapture(tabId: number): Promise<void> {
  store.meta(tabId).netCapture = true;
  if (isAttached(tabId)) await attachCdpNetwork(tabId);
  updateHeaderListeners();
  store.changed();
}

export function stopCapture(tabId: number): void {
  const m = store.peek(tabId);
  if (m) m.netCapture = false;
  cdpUnsub.get(tabId)?.();
  cdpUnsub.delete(tabId);
  updateHeaderListeners();
  store.changed();
}

// ───────── idle tracking ─────────

/** Scripts and styles on their way to each tab's page, and when the last one arrived. */
const code = new Map<number, { pending: Map<string, number>; at: number }>();

/**
 * Is no script or stylesheet on its way to the page, and has none arrived for `quietMs`? A page that pulls
 * its parts in by import() is still building itself, though its document names no missing file.
 */
export function codeArrived(tabId: number, quietMs = 100, now = Date.now()): boolean {
  const c = code.get(tabId);
  if (!c) return true;
  for (const started of c.pending.values()) if (now - started < LONG_LIVED_MS) return false;
  return now - c.at >= quietMs;
}

function begin(tabId: number, id: string, type?: string): void {
  if (type === "script" || type === "stylesheet") {
    const c = code.get(tabId) ?? { pending: new Map<string, number>(), at: 0 };
    c.pending.set(id, Date.now());
    code.set(tabId, c);
  }
  let s = inflight.get(tabId);
  if (!s) inflight.set(tabId, (s = new Map()));
  s.set(id, Date.now());
  lastActivity.set(tabId, Date.now());
}
function end(tabId: number, id: string): void {
  const c = code.get(tabId);
  if (c?.pending.delete(id)) c.at = Date.now();
  inflight.get(tabId)?.delete(id);
  lastActivity.set(tabId, Date.now());
}

/** idle = nothing in flight except long-lived requests (open > LONG_LIVED_MS), and no activity for quietMs */
export function isNetworkIdle(tabId: number, quietMs = 500, now = Date.now()): boolean {
  for (const started of inflight.get(tabId)?.values() ?? []) if (now - started < LONG_LIVED_MS) return false;
  return now - (lastActivity.get(tabId) ?? 0) >= quietMs;
}

export function forgetTab(tabId: number): void {
  inflight.delete(tabId);
  lastActivity.delete(tabId);
  code.delete(tabId);
  logs.delete(tabId);
  cdpUnsub.get(tabId)?.();
  cdpUnsub.delete(tabId);
}

// ───────── webRequest (always on, records only for capturing tabs not in deep mode) ─────────

/**
 * Credentials never enter the network log. A granted page sends cookies and tokens to other sites
 * too; recording them would hand the agent cookies outside the per-site scope browser_cookies
 * enforces. The header names stay, so the agent can still see that credentials were sent.
 */
const CREDENTIAL_HEADER = /^(cookie|set-cookie|authorization|proxy-authorization)$/i;
export const REDACTED = "(redacted by Helm)";

export function redactHeaders(h: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!h) return undefined;
  const o: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) o[k] = CREDENTIAL_HEADER.test(k) ? REDACTED : v;
  return o;
}

function headersToObj(h?: chrome.webRequest.HttpHeader[]): Record<string, string> | undefined {
  if (!h) return undefined;
  const o: Record<string, string> = {};
  for (const x of h) o[x.name] = x.value ?? "";
  return redactHeaders(o);
}

const recordWr = (tabId: number) => tabId >= 0 && isCapturing(tabId) && !isAttached(tabId);

const filter = { urls: ["<all_urls>"] };

/** Header capture (extraHeaders is costly for every request) runs only while some tab is recording. */
let headerListeners = false;

function onSendHeaders(d: chrome.webRequest.OnSendHeadersDetails): void {
  if (recordWr(d.tabId)) upsert(d.tabId, `wr-${d.requestId}`, { requestHeaders: headersToObj(d.requestHeaders) });
}

function onHeadersReceived(d: chrome.webRequest.OnHeadersReceivedDetails): undefined {
  if (recordWr(d.tabId)) {
    const headers = headersToObj(d.responseHeaders);
    upsert(d.tabId, `wr-${d.requestId}`, {
      status: d.statusCode,
      statusText: d.statusLine?.replace(/^HTTP\/[\d.]+ \d+ ?/, ""),
      responseHeaders: headers,
      mimeType: headers?.["content-type"] ?? headers?.["Content-Type"],
    });
  }
  return undefined;
}

export function updateHeaderListeners(): void {
  if (!chrome.webRequest) return;
  const want = [...store.tabs.values()].some((m) => m.netCapture);
  if (want === headerListeners) return;
  headerListeners = want;
  if (want) {
    // Chromium hides some headers unless asked for extraHeaders; Firefox shows them all and refuses the word
    const extra = "EXTRA_HEADERS" in (chrome.webRequest.OnSendHeadersOptions ?? {}) ? (["extraHeaders"] as const) : [];
    chrome.webRequest.onSendHeaders.addListener(onSendHeaders, filter, ["requestHeaders", ...extra]);
    chrome.webRequest.onHeadersReceived.addListener(onHeadersReceived, filter, ["responseHeaders", ...extra]);
  } else {
    chrome.webRequest.onSendHeaders.removeListener(onSendHeaders);
    chrome.webRequest.onHeadersReceived.removeListener(onHeadersReceived);
  }
}

export function initWebRequest(): void {
  // a capture listener belongs to a debugger session; when the session ends, so does the listener
  onDetached((tabId) => cdpUnsub.delete(tabId));
  if (!chrome.webRequest) return;
  chrome.webRequest.onBeforeRequest.addListener(
    (d) => {
      if (d.tabId < 0) return;
      begin(d.tabId, d.requestId, d.type);
      if (recordWr(d.tabId)) {
        let postData: string | undefined;
        const raw = d.requestBody?.raw?.[0]?.bytes;
        if (raw) postData = redactBody(new TextDecoder().decode(raw).slice(0, 4000));
        else if (d.requestBody?.formData)
          postData = redactBody(
            new URLSearchParams(Object.entries(d.requestBody.formData).flatMap(([k, vs]) => vs.map((v) => [k, String(v)])))
              .toString()
              .slice(0, 4000),
          );
        upsert(d.tabId, `wr-${d.requestId}`, {
          url: d.url,
          method: d.method,
          type: wrType(d.type),
          started: d.timeStamp,
          postData,
          source: "webRequest",
        });
      }
      return undefined;
    },
    filter,
    ["requestBody"],
  );
  chrome.webRequest.onCompleted.addListener(
    (d) => {
      if (d.tabId < 0) return;
      end(d.tabId, d.requestId);
      if (recordWr(d.tabId)) {
        const len = d.responseHeaders?.find((h) => h.name.toLowerCase() === "content-length")?.value;
        upsert(d.tabId, `wr-${d.requestId}`, {
          ended: d.timeStamp,
          status: d.statusCode,
          fromCache: d.fromCache,
          size: len ? Number(len) : undefined,
        });
      }
    },
    filter,
    ["responseHeaders"],
  );
  chrome.webRequest.onErrorOccurred.addListener((d) => {
    if (d.tabId < 0) return;
    end(d.tabId, d.requestId);
    if (recordWr(d.tabId)) upsert(d.tabId, `wr-${d.requestId}`, { ended: d.timeStamp, failed: d.error });
  }, filter);
}

function wrType(t: string): string {
  return t === "main_frame" ? "document" : t === "sub_frame" ? "subdocument" : t === "xmlhttprequest" ? "xhr" : t;
}

// ───────── CDP (deep mode) ─────────

export async function attachCdpNetwork(tabId: number): Promise<void> {
  if (cdpUnsub.has(tabId)) return;
  await enableDomain(tabId, "Network", { maxTotalBufferSize: 20_000_000, maxResourceBufferSize: 5_000_000 });
  const unsub = onEvent(tabId, (method, p) => {
    if (!isCapturing(tabId)) return;
    const id = `cdp-${p.requestId as string}`;
    switch (method) {
      case "Network.requestWillBeSent": {
        const req = p.request as { url: string; method: string; headers: Record<string, string>; postData?: string };
        upsert(tabId, id, {
          url: req.url,
          method: req.method,
          type: String(p.type ?? "other").toLowerCase(),
          started: Date.now(),
          requestHeaders: redactHeaders(req.headers),
          postData: redactBody(req.postData?.slice(0, 4000)),
          source: "cdp",
        });
        break;
      }
      case "Network.responseReceived": {
        const r = p.response as {
          status: number;
          statusText: string;
          mimeType: string;
          headers: Record<string, string>;
          fromDiskCache?: boolean;
        };
        upsert(tabId, id, {
          status: r.status,
          statusText: r.statusText,
          mimeType: r.mimeType,
          responseHeaders: redactHeaders(r.headers),
          fromCache: r.fromDiskCache,
        });
        break;
      }
      case "Network.loadingFinished":
        upsert(tabId, id, { ended: Date.now(), size: Math.round(Number(p.encodedDataLength ?? 0)) });
        break;
      case "Network.loadingFailed":
        upsert(tabId, id, { ended: Date.now(), failed: String(p.errorText ?? "failed") });
        break;
    }
  });
  cdpUnsub.set(tabId, unsub);
}

export async function fillBodies(tabId: number, list: NetEntry[], cap = 10_000): Promise<void> {
  if (!isAttached(tabId)) return;
  await Promise.all(
    list
      .filter((e) => e.source === "cdp" && e.ended && !e.failed && e.body === undefined)
      .slice(0, 50)
      .map(async (e) => {
        try {
          const r = await cdp<{ body: string; base64Encoded: boolean }>(tabId, "Network.getResponseBody", {
            requestId: e.id.replace(/^cdp-/, ""),
          });
          e.bodyBase64 = r.base64Encoded;
          e.body = r.base64Encoded ? `(${Math.round((r.body.length * 3) / 4)} bytes binary)` : r.body.slice(0, cap);
        } catch {
          e.body = "(body unavailable)";
        }
      }),
  );
}

export function markMocked(tabId: number, url: string, how: string): void {
  upsert(tabId, `mock-${crypto.randomUUID()}`, {
    url,
    method: "GET",
    type: "mocked",
    started: Date.now(),
    ended: Date.now(),
    mocked: how,
    source: "cdp",
  });
}

// ───────── filters & HAR ─────────

export interface NetFilter {
  type?: string;
  url?: string;
  status?: string;
  method?: string;
}

export function matchStatus(status: number | undefined, f: string): boolean {
  if (status === undefined) return false;
  const s = f.trim();
  const m = /^(>=|<=|>|<)\s*(\d+)$/.exec(s);
  if (m) {
    const n = Number(m[2]);
    return m[1] === ">=" ? status >= n : m[1] === "<=" ? status <= n : m[1] === ">" ? status > n : status < n;
  }
  if (/^\dxx$/i.test(s)) return Math.floor(status / 100) === Number(s[0]);
  return String(status) === s;
}

export function filterEntries(list: NetEntry[], f: NetFilter): NetEntry[] {
  const url = f.url ? compileUrlPattern(f.url) : null;
  return list.filter(
    (e) =>
      (!f.type || e.type.toLowerCase() === f.type.toLowerCase() || (f.type === "xhr" && e.type === "fetch")) &&
      (!url || url(e.url)) &&
      (!f.status || matchStatus(e.status, f.status)) &&
      (!f.method || e.method.toUpperCase() === f.method.toUpperCase()),
  );
}

export function toHar(list: NetEntry[], pageTitle: string): unknown {
  const hdrs = (h?: Record<string, string>) => Object.entries(h ?? {}).map(([name, value]) => ({ name, value }));
  return {
    log: {
      version: "1.2",
      creator: { name: "Helm", version: VERSION },
      pages: [{ startedDateTime: new Date(list[0]?.started ?? Date.now()).toISOString(), id: "page_1", title: pageTitle, pageTimings: {} }],
      entries: list.map((e) => ({
        pageref: "page_1",
        startedDateTime: new Date(e.started).toISOString(),
        time: e.ended ? Math.max(0, e.ended - e.started) : 0,
        request: {
          method: e.method,
          url: e.url,
          httpVersion: "HTTP/1.1",
          headers: hdrs(e.requestHeaders),
          queryString: (() => {
            try {
              return [...new URL(e.url).searchParams].map(([name, value]) => ({ name, value }));
            } catch {
              return [];
            }
          })(),
          cookies: [],
          headersSize: -1,
          bodySize: e.postData ? e.postData.length : 0,
          ...(e.postData ? { postData: { mimeType: e.requestHeaders?.["Content-Type"] ?? "", text: e.postData } } : {}),
        },
        response: {
          status: e.status ?? 0,
          statusText: e.statusText ?? e.failed ?? "",
          httpVersion: "HTTP/1.1",
          headers: hdrs(e.responseHeaders),
          cookies: [],
          content: { size: e.size ?? 0, mimeType: e.mimeType ?? "", ...(e.body && !e.bodyBase64 ? { text: e.body } : {}) },
          redirectURL: "",
          headersSize: -1,
          bodySize: e.size ?? -1,
        },
        cache: {},
        timings: { send: 0, wait: e.ended ? Math.max(0, e.ended - e.started) : 0, receive: 0 },
      })),
    },
  };
}
