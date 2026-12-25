import { describe, expect, it } from "vitest";
import { emptySiteMap, formatKnown, formatMap, recordStep, recordVisit } from "../../../packages/shared/src/sitemap.ts";

const url = "https://mail.test/inbox";

describe("site memory", () => {
  it("never suggests a step that cannot be undone, also one saved by an older Helm", () => {
    const map = emptySiteMap("https://mail.test", 0);
    recordVisit(map, url, "Inbox", 1);
    for (const name of ["Send", "Pay now", "Delete", "Submit order", "Envoyer", "إرسال"])
      expect(recordStep(map, url, { act: "click", role: "button", name }, url, 1)).toBe(false);
    expect(recordStep(map, url, { act: "click", role: "button", name: "Compose" }, url, 1)).toBe(true);
    map.pages["/inbox"]?.steps.push({ act: "click", role: "button", name: "Send", n: 9, at: 1 });
    for (const text of [formatKnown(map, url), formatMap(map)]) {
      expect(text).toContain("Compose");
      expect(text).not.toContain("Send");
    }
  });
});
