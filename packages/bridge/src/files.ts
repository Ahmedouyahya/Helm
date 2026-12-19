import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute } from "node:path";
import { HelmError, MAX_FRAME_BYTES, type ToolFile } from "@helm/shared";

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".csv": "text/csv",
  ".json": "application/json",
  ".html": "text/html",
  ".zip": "application/zip",
};

/**
 * Uploads travel inside one WebSocket frame as base64 (4/3 of the raw size), possibly relayed
 * through a primary bridge. Keep the raw total well under what that frame can carry.
 */
export const MAX_UPLOAD_BYTES = Math.floor((MAX_FRAME_BYTES * 3) / 4) - 2 * 1024 * 1024;

export interface UploadFile {
  name: string;
  mimeType?: string;
  base64: string;
}

/** browser_upload {paths} → {files:[{name,mimeType,base64}]}: the bridge reads local files for the extension. */
export async function preprocessArgs(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (tool === "browser_upload" && Array.isArray(args.paths) && args.paths.length) {
    const inline = (args.files as UploadFile[] | undefined) ?? [];
    let total = inline.reduce((n, f) => n + Math.floor((f.base64.length * 3) / 4), 0);
    const files: UploadFile[] = [];
    for (const p of args.paths as string[]) {
      const size = await uploadSize(p);
      total += size;
      if (total > MAX_UPLOAD_BYTES)
        throw new HelmError("INVALID_ARGS", `Uploads too large: ${formatBytes(total)} in one call (max ${formatBytes(MAX_UPLOAD_BYTES)}).`);
      files.push({
        name: basename(p),
        mimeType: MIME[extname(p).toLowerCase()] ?? "application/octet-stream",
        base64: (await readFile(p)).toString("base64"),
      });
    }
    const { paths: _paths, ...rest } = args;
    return { ...rest, files: [...inline, ...files] };
  }
  const path = args.path;
  if (typeof path === "string" && path && !isAbsolute(path)) throw new HelmError("INVALID_ARGS", `path must be absolute: ${path}`);
  return args;
}

async function uploadSize(p: string): Promise<number> {
  if (!isAbsolute(p)) throw new HelmError("INVALID_ARGS", `Upload path must be absolute: ${p}`);
  let s: Awaited<ReturnType<typeof stat>>;
  try {
    s = await stat(p);
  } catch {
    throw new HelmError("INVALID_ARGS", `File not found: ${p}`);
  }
  if (!s.isFile()) throw new HelmError("INVALID_ARGS", `Not a regular file: ${p}`);
  return s.size;
}

/**
 * Write files the extension asked us to save, but only paths the call requested.
 * Never throws: the browser action already happened, so each file reports its own outcome.
 */
export async function writeFiles(files: ToolFile[] | undefined, allowed: ReadonlySet<string>): Promise<string[]> {
  const out: string[] = [];
  for (const f of files ?? []) {
    if (!allowed.has(f.path) || !isAbsolute(f.path)) {
      out.push(`Refused to write ${f.path}: the call did not request that path.`);
      continue;
    }
    try {
      const buf = Buffer.from(f.base64, "base64");
      await mkdir(dirname(f.path), { recursive: true });
      await writeFile(f.path, buf);
      out.push(`Saved ${f.path} (${formatBytes(buf.length)})`);
    } catch (e) {
      out.push(`Could not save ${f.path}: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`);
    }
  }
  return out;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
