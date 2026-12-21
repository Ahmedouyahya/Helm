import { chmodSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_UPLOAD_BYTES, preprocessArgs, writeFiles } from "../../../packages/bridge/src/files.ts";

const dir = () => mkdtempSync(join(tmpdir(), "helm-files-"));
const b64 = (s: string) => Buffer.from(s).toString("base64");

describe("preprocessArgs", () => {
  it("knows ~/ and the type of office and media files", async () => {
    await expect(preprocessArgs("browser_upload", { paths: ["~/helm-no-such-file.docx"] })).rejects.toMatchObject({
      message: expect.not.stringContaining("~"),
    });
    const p = join(dir(), "cv.docx");
    writeFileSync(p, "x");
    const out = await preprocessArgs("browser_upload", { paths: [p] });
    expect(out.files).toEqual([expect.objectContaining({ name: "cv.docx", mimeType: expect.stringContaining("wordprocessingml") })]);
  });

  it("reads upload paths into inline files and keeps inline ones", async () => {
    const d = dir();
    const p = join(d, "a.PNG");
    writeFileSync(p, "png");
    const out = await preprocessArgs("browser_upload", { ref: "e1", paths: [p], files: [{ name: "x.txt", base64: b64("x") }] });
    expect(out.paths).toBeUndefined();
    expect(out.files).toEqual([
      { name: "x.txt", base64: b64("x") },
      { name: "a.PNG", mimeType: "image/png", base64: b64("png") },
    ]);
  });

  it("uses a generic MIME type for unknown extensions", async () => {
    const p = join(dir(), "blob.bin");
    writeFileSync(p, "x");
    const out = await preprocessArgs("browser_upload", { paths: [p] });
    expect((out.files as { mimeType: string }[])[0]?.mimeType).toBe("application/octet-stream");
  });

  it.each([
    ["relative paths", "rel/a.txt", "absolute"],
    ["missing files", "/definitely/not/here.txt", "not found"],
  ])("rejects %s", async (_what, path, msg) => {
    await expect(preprocessArgs("browser_upload", { paths: [path] })).rejects.toMatchObject({
      code: "INVALID_ARGS",
      message: expect.stringContaining(msg),
    });
  });

  it("rejects directories", async () => {
    const d = dir();
    mkdirSync(join(d, "sub"));
    await expect(preprocessArgs("browser_upload", { paths: [join(d, "sub")] })).rejects.toMatchObject({
      message: expect.stringContaining("regular file"),
    });
  });

  it("enforces a total size budget that fits one frame", async () => {
    const huge = "A".repeat(Math.ceil((MAX_UPLOAD_BYTES * 4) / 3) + 8);
    const p = join(dir(), "small.txt");
    writeFileSync(p, "x");
    await expect(preprocessArgs("browser_upload", { paths: [p], files: [{ name: "big", base64: huge }] })).rejects.toMatchObject({
      message: expect.stringContaining("too large"),
    });
  });

  it("requires absolute output paths for other tools", async () => {
    await expect(preprocessArgs("browser_pdf", { path: "out.pdf" })).rejects.toMatchObject({ code: "INVALID_ARGS" });
    expect(await preprocessArgs("browser_pdf", { path: "/tmp/out.pdf" })).toEqual({ path: "/tmp/out.pdf" });
  });
});

describe("writeFiles", () => {
  it("writes only paths the call requested", async () => {
    const d = dir();
    const ok = join(d, "deep", "a.png");
    const evil = join(d, "evil.sh");
    const lines = await writeFiles(
      [
        { path: ok, base64: b64("png") },
        { path: evil, base64: b64("rm -rf") },
      ],
      new Set([ok]),
    );
    expect(lines[0]).toMatch(/^Saved .*a\.png \(3 B\)/);
    expect(readFileSync(ok, "utf8")).toBe("png");
    expect(lines[1]).toMatch(/^Refused/);
    expect(() => statSync(evil)).toThrow();
  });

  it("reports a write failure instead of throwing", async () => {
    const d = dir();
    const locked = join(d, "locked");
    mkdirSync(locked);
    chmodSync(locked, 0o500);
    const target = join(locked, "a.png");
    const lines = await writeFiles([{ path: target, base64: b64("x") }], new Set([target]));
    chmodSync(locked, 0o700);
    expect(lines[0]).toMatch(/^Could not save .*a\.png: EACCES/);
  });
});
