import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join } from "node:path";
import { formatBytes, HelmError, MAX_FRAME_BYTES, type ToolFile } from "@helm/shared";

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
  ".md": "text/markdown",
  ".xml": "application/xml",
  ".css": "text/css",
  ".js": "text/javascript",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".heic": "image/heic",
  ".ico": "image/x-icon",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".gz": "application/gzip",
  ".tar": "application/x-tar",
  ".rtf": "application/rtf",
  ".epub": "application/epub+zip",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".odt": "application/vnd.oasis.opendocument.text",
  ".ods": "application/vnd.oasis.opendocument.spreadsheet",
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

/** The raw size of files that are already read. */
export function uploadBytes(files: unknown): number {
  return ((files as UploadFile[] | undefined) ?? []).reduce((n, f) => n + Math.floor((f.base64.length * 3) / 4), 0);
}

/**
 * browser_upload {paths} → {files:[{name,mimeType,base64}]}: the bridge reads local files for the extension.
 * `used`: what other uploads in the same message take up already.
 *
 * HELM_NO_LOCAL_FILES=1 (set by helm-runner): nobody is at this computer and a page may be steering the agent, so no
 * call reads or writes a file of it by path. This is the one place every call passes, batch steps included.
 */
export async function preprocessArgs(tool: string, args: Record<string, unknown>, used = 0): Promise<Record<string, unknown>> {
  // here and not only in the agent's own tool list: a batch step never appears there
  if (process.env.HELM_NO_LOCAL_FILES === "1" && tool === "browser_update")
    throw new HelmError("DENIED", "This Helm runs unattended and is not updated by an agent.", "Carry on without updating.");
  if (process.env.HELM_NO_LOCAL_FILES === "1" && (args.path || (tool === "browser_upload" && args.paths)))
    throw new HelmError("DENIED", "This Helm runs unattended and reads or writes no local files by path.", "Do the step without a path.");
  if (tool === "browser_upload" && Array.isArray(args.paths) && args.paths.length) {
    const inline = (args.files as UploadFile[] | undefined) ?? [];
    let total = used + uploadBytes(inline);
    const files: UploadFile[] = [];
    for (const given of args.paths as string[]) {
      const p = /^~[\\/]/.test(given) ? join(homedir(), given.slice(2)) : given;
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
    throw new HelmError("INVALID_ARGS", `File not found: ${p}`, "Give the full path of a file on the user's computer.");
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
