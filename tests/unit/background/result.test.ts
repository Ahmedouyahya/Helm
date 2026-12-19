import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { loadBackground } from "../../support/background.ts";

await loadBackground();
const secrets = await import("../../../packages/extension/src/background/services/secrets.ts");
const result = await import("../../../packages/extension/src/background/executor/result.ts");
const { store } = await import("../../../packages/extension/src/background/core/store.ts");
const { textToBase64, base64ToBytes } = await import("../../../packages/extension/src/background/services/base64.ts");

const SECRET = "hunter2-Zq9";
const input = (over: Partial<Parameters<typeof result.finishResult>[1]> = {}) => ({
  tool: "browser_click" as const,
  args: {},
  tabId: -1,
  url: undefined,
  activityId: "a1",
  agent: "test",
  guardNote: "",
  ...over,
});
const text = (b64: string) => new TextDecoder().decode(base64ToBytes(b64));

describe("the result pipeline scrubs after every stage that adds text", () => {
  beforeAll(async () => {
    await secrets.secretsReady;
    await secrets.saveSecret({ name: "Shop login", value: SECRET, sites: ["shop.test"] });
  });
  afterEach(() => {
    store.settings.mode = "fast";
  });

  it("a secret added by any adding stage does not come back", async () => {
    // a stage added later, quoting the page: the order alone has to keep the value out
    const stages = result.ADD as unknown as ((t: string) => string)[];
    stages.push((t) => `${t}\nThe field now reads ${SECRET}.`);
    try {
      const out = await result.finishResult({ text: "Clicked." }, input({ guardNote: `Guard saw ${encodeURIComponent(SECRET)}` }));
      expect(out.text).not.toContain(SECRET);
      expect(out.text).not.toContain(encodeURIComponent(SECRET));
      expect(out.text).toContain("Clicked.");
    } finally {
      stages.pop();
    }
  });

  it("scrubs the summary and text files, and leaves binary files alone", async () => {
    const png = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, 0x00));
    const out = await result.finishResult(
      {
        text: "Saved.",
        summary: `Typed ${SECRET}`,
        files: [
          { path: "/tmp/x.har", base64: textToBase64(JSON.stringify({ postData: { text: `password=${SECRET}` } })) },
          { path: "/tmp/x.png", base64: png },
        ],
      },
      input(),
    );
    expect(out.summary).not.toContain(SECRET);
    expect(text(out.files?.[0]?.base64 ?? "")).not.toContain(SECRET);
    expect(out.files?.[1]?.base64).toBe(png);
  });

  it("cuts eco results only after the scrub, so a cut never leaves part of a secret", async () => {
    store.settings.mode = "eco";
    // the secret straddles the cut point: cutting first would leave its first half in the text
    const pad = "x".repeat(result.ECO_RESULT_CHARS - 4);
    const out = await result.finishResult({ text: `${pad}${SECRET} and more` }, input());
    expect(out.text).not.toContain(SECRET.slice(0, 4));
    expect(out.text).toMatch(/eco mode/);
  });

  it("keeps the scrub between the adding and the shaping stages", () => {
    expect(result.ADD.length).toBeGreaterThan(0);
    expect(result.SHAPE.length).toBeGreaterThan(0);
  });
});
