// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

const { storageDump, storageLoad } = await import("../../../packages/extension/src/content/storage.ts");

describe("storageLoad", () => {
  it("replaces storage with the saved state", () => {
    localStorage.setItem("stale", "1");
    storageLoad({ local: { a: "1" }, session: { b: "2" } });
    expect(storageDump()).toEqual({ local: { a: "1" }, session: { b: "2" } });
  });

  it("puts the previous contents back when a write fails", () => {
    storageLoad({ local: { keep: "me" }, session: {} });
    const orig = Storage.prototype.setItem;
    let calls = 0;
    Storage.prototype.setItem = function (this: Storage, k: string, v: string) {
      if (++calls === 2) throw new DOMException("quota", "QuotaExceededError");
      orig.call(this, k, v);
    };
    try {
      expect(() => storageLoad({ local: { x: "1", y: "2" }, session: {} })).toThrow(/previous contents were kept/);
    } finally {
      Storage.prototype.setItem = orig;
    }
    expect(storageDump().local).toEqual({ keep: "me" });
  });
});
