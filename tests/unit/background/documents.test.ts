import { describe, expect, it } from "vitest";
import { loadBackground } from "../../support/background.ts";

await loadBackground();
const docs = await import("../../../packages/extension/src/background/core/documents.ts");

let next = 9000;
const tab = () => next++;

describe("page state follows the document, not the tab", () => {
  it("a new page in the tab starts clean", () => {
    const t = tab();
    docs.onTopCommit(t, { documentId: "a", url: "https://shop.test/login" });
    docs.markSecret(t, "https://shop.test/login");
    expect(docs.holdsSecret(t)).toBe(true);
    docs.onTopCommit(t, { documentId: "b", url: "https://shop.test/account" });
    expect(docs.holdsSecret(t)).toBe(false);
  });

  it("a page restored from the back/forward cache keeps its state, because it is the same document", () => {
    const t = tab();
    docs.onTopCommit(t, { documentId: "c", url: "https://shop.test/login" });
    docs.markSecret(t, "https://shop.test/login");
    docs.onTopCommit(t, { documentId: "d", url: "https://shop.test/account" });
    docs.onTopCommit(t, { documentId: "c", url: "https://shop.test/login", backForward: true });
    expect(docs.holdsSecret(t)).toBe(true);
  });

  it("a fresh load reached by back/forward at a secret page's address may get its form values back", () => {
    const t = tab();
    docs.onTopCommit(t, { documentId: "e", url: "https://shop.test/login" });
    docs.markSecret(t, "https://shop.test/login");
    docs.onTopCommit(t, { documentId: "f", url: "https://shop.test/account" });
    docs.onTopCommit(t, { documentId: "g", url: "https://shop.test/login#top", backForward: true });
    expect(docs.holdsSecret(t)).toBe(true);
    // the same address by a normal link is a new, empty form
    docs.onTopCommit(t, { documentId: "h", url: "https://shop.test/login" });
    expect(docs.holdsSecret(t)).toBe(false);
  });

  it("a duplicated tab inherits a secret page, whether or not its page committed yet", () => {
    const from = tab();
    docs.onTopCommit(from, { documentId: "i", url: "https://shop.test/login" });
    docs.markSecret(from, "https://shop.test/login");
    const early = tab();
    docs.inheritDocs(from, early);
    docs.onTopCommit(early, { documentId: "j", url: "https://shop.test/login" });
    expect(docs.holdsSecret(early)).toBe(true);
    const late = tab();
    docs.onTopCommit(late, { documentId: "k", url: "https://shop.test/login" });
    docs.inheritDocs(from, late);
    expect(docs.holdsSecret(late)).toBe(true);
  });

  it("works without document ids, and forgets a closed tab", () => {
    const t = tab();
    docs.onTopCommit(t, { url: "https://shop.test/login" });
    docs.markSecret(t, "https://shop.test/login");
    expect(docs.holdsSecret(t)).toBe(true);
    docs.onTopCommit(t, { url: "https://shop.test/next" });
    expect(docs.holdsSecret(t)).toBe(false);
    docs.markSecret(t, "https://shop.test/next");
    docs.forgetTabDocs(t);
    expect(docs.holdsSecret(t)).toBe(false);
  });
});
