import { HelmError } from "@helm/shared/errors";
import { truncate } from "@helm/shared/snapshot";

interface StorageArgs {
  area: "local" | "session" | "indexeddb" | "cache";
  action?: "list" | "get" | "set" | "remove" | "clear";
  key?: string;
  value?: string;
  db?: string;
  store?: string;
  cache?: string;
  limit?: number;
}

function webStorage(s: Storage, name: string, a: StorageArgs): string {
  const action = a.action ?? (a.key ? "get" : "list");
  switch (action) {
    case "list": {
      if (!s.length) return `${name} is empty.`;
      const lines: string[] = [];
      for (let i = 0; i < s.length && i < (a.limit ?? 200); i++) {
        const k = s.key(i) ?? "";
        const v = s.getItem(k) ?? "";
        lines.push(`${k} = ${truncate(v, 200)}${v.length > 200 ? ` (${v.length} chars)` : ""}`);
      }
      return `${name} · ${s.length} key(s)\n${lines.join("\n")}`;
    }
    case "get": {
      if (!a.key) throw new HelmError("INVALID_ARGS", "get needs key.");
      const v = s.getItem(a.key);
      return v === null ? `${name}["${a.key}"] is not set.` : v;
    }
    case "set":
      if (!a.key) throw new HelmError("INVALID_ARGS", "set needs key and value.");
      s.setItem(a.key, a.value ?? "");
      return `Set ${name}["${a.key}"] (${(a.value ?? "").length} chars).`;
    case "remove":
      if (!a.key) throw new HelmError("INVALID_ARGS", "remove needs key.");
      s.removeItem(a.key);
      return `Removed ${name}["${a.key}"].`;
    case "clear": {
      const n = s.length;
      s.clear();
      return `Cleared ${n} key(s) from ${name}.`;
    }
  }
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((res, rej) => {
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function openDb(name: string): Promise<IDBDatabase> {
  const known = (await indexedDB.databases()).map((d) => d.name);
  if (!known.includes(name))
    throw new HelmError("INVALID_ARGS", `No IndexedDB database "${name}". Databases: ${known.join(", ") || "(none)"}`);
  return req(indexedDB.open(name));
}

function show(v: unknown): string {
  try {
    return truncate(typeof v === "string" ? v : JSON.stringify(v), 500);
  } catch {
    return String(v);
  }
}

async function idb(a: StorageArgs): Promise<string> {
  if (!a.db) {
    const dbs = await indexedDB.databases();
    if (!dbs.length) return "No IndexedDB databases for this origin.";
    const lines: string[] = [];
    for (const d of dbs) {
      if (!d.name) continue;
      try {
        const db = await req(indexedDB.open(d.name));
        try {
          const stores = Array.from(db.objectStoreNames);
          const counts = await Promise.all(
            stores.map(async (s) => `${s} (${await req(db.transaction(s, "readonly").objectStore(s).count())})`),
          );
          lines.push(`${d.name} v${d.version}: ${counts.join(", ") || "(no stores)"}`);
        } finally {
          // an open connection would block the page's own version upgrades
          db.close();
        }
      } catch (e) {
        lines.push(`${d.name}: ${String(e)}`);
      }
    }
    return lines.join("\n");
  }
  const db = await openDb(a.db);
  try {
    if (!a.store) return `${a.db}: ${Array.from(db.objectStoreNames).join(", ") || "(no stores)"}`;
    if (!db.objectStoreNames.contains(a.store)) throw new HelmError("INVALID_ARGS", `No store "${a.store}" in ${a.db}.`);
    const store = db.transaction(a.store, "readonly").objectStore(a.store);
    if (a.key !== undefined) return show(await req(store.get(a.key)));
    const limit = a.limit ?? 50;
    const out: string[] = [];
    await new Promise<void>((res, rej) => {
      const cur = store.openCursor();
      cur.onerror = () => rej(cur.error);
      cur.onsuccess = () => {
        const c = cur.result;
        if (!c || out.length >= limit) return res();
        out.push(`${show(c.key)} → ${show(c.value)}`);
        c.continue();
      };
    });
    return out.length ? `${a.db}/${a.store} (first ${out.length}):\n${out.join("\n")}` : `${a.db}/${a.store} is empty.`;
  } finally {
    db.close();
  }
}

async function cacheStorage(a: StorageArgs): Promise<string> {
  if (typeof caches === "undefined") return "Cache Storage is unavailable here (needs a secure context).";
  if (!a.cache) {
    const names = await caches.keys();
    if (!names.length) return "No caches.";
    const lines = await Promise.all(names.map(async (n) => `${n} (${(await (await caches.open(n)).keys()).length} entries)`));
    return lines.join("\n");
  }
  // caches.open would create the cache as a side effect of reading it
  if (!(await caches.has(a.cache)))
    throw new HelmError("INVALID_ARGS", `No cache "${a.cache}". Caches: ${(await caches.keys()).join(", ") || "(none)"}`);
  const c = await caches.open(a.cache);
  if (a.key) {
    const r = await c.match(a.key);
    if (!r) return `No entry for ${a.key}.`;
    const body = await r.clone().text();
    return `${r.status} ${r.headers.get("content-type") ?? ""}\n${truncate(body, 2000)}`;
  }
  const keys = await c.keys();
  return (
    keys
      .slice(0, a.limit ?? 100)
      .map((k) => `${k.method} ${k.url}`)
      .join("\n") || "Empty cache."
  );
}

export async function storage(a: StorageArgs): Promise<{ text: string }> {
  try {
    if (a.area === "local") return { text: webStorage(localStorage, "localStorage", a) };
    if (a.area === "session") return { text: webStorage(sessionStorage, "sessionStorage", a) };
    if (a.area === "indexeddb") return { text: await idb(a) };
    return { text: await cacheStorage(a) };
  } catch (e) {
    if (e instanceof HelmError) throw e;
    throw new HelmError(
      "UNSUPPORTED",
      `Storage access failed: ${String((e as Error).message ?? e)}`,
      "Some pages (sandboxed, opaque origins) block storage.",
    );
  }
}

function dumpOf(s: Storage): Record<string, string> {
  const o: Record<string, string> = {};
  for (let i = 0; i < s.length; i++) {
    const k = s.key(i);
    if (k !== null) o[k] = s.getItem(k) ?? "";
  }
  return o;
}

export function storageDump(): { local: Record<string, string>; session: Record<string, string> } {
  try {
    return { local: dumpOf(localStorage), session: dumpOf(sessionStorage) };
  } catch {
    return { local: {}, session: {} };
  }
}

/**
 * Replace local and session storage with a saved state. If writing fails part way (quota), the
 * previous contents are put back, so a failed restore never leaves the user's storage wiped.
 */
export function storageLoad(a: { local: Record<string, string>; session: Record<string, string> }): { ok: true } {
  const before = { local: dumpOf(localStorage), session: dumpOf(sessionStorage) };
  const write = (s: Storage, data: Record<string, string>) => {
    s.clear();
    for (const [k, v] of Object.entries(data)) s.setItem(k, v);
  };
  try {
    write(localStorage, a.local ?? {});
    write(sessionStorage, a.session ?? {});
  } catch (e) {
    try {
      write(localStorage, before.local);
      write(sessionStorage, before.session);
    } catch {
      /* best effort */
    }
    throw new HelmError("UNSUPPORTED", `Could not restore storage: ${String((e as Error).message ?? e)}. The previous contents were kept.`);
  }
  return { ok: true };
}
