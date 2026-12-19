import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { score } from "../../../packages/extension/src/panel/components/Palette.tsx";
import { match, t } from "../../../packages/extension/src/panel/i18n/index.ts";
import { CHAT_TOOLS, chatTools, reason } from "../../../packages/extension/src/panel/lib/assistant.ts";
import { completionsUrl } from "../../../packages/extension/src/panel/lib/assistant-openai.ts";

type Audit = (en: object, other: object) => { errors: string[]; warnings: string[]; missing: string[] };
const { audit } = (await import(new URL("../../../scripts/i18n.mjs", import.meta.url).href)) as { audit: Audit };

const DIR = "packages/extension/src/panel/i18n";
const read = (f: string) => JSON.parse(readFileSync(join(DIR, f), "utf8")) as Record<string, string>;
const en = read("en.json");

describe("panel languages", () => {
  it("every language file matches English: same keys, same placeholders, no em dashes", () => {
    for (const f of readdirSync(DIR).filter((x) => x.endsWith(".json") && x !== "en.json")) {
      const r = audit(en, read(f));
      expect(r.errors, f).toEqual([]);
      expect(r.missing, f).toEqual([]);
    }
  });

  it("catches a broken translation", () => {
    const bad = { ...en, _name: "Test", _dir: "sideways", "flows.steps": "{count} pasos", "nav.chat": "Chat \u2014 here", extra: "x" };
    const r = audit(en, bad);
    expect(r.errors.join("\n")).toMatch(/_dir/);
    expect(r.errors.join("\n")).toMatch(/flows\.steps: placeholders differ/);
    expect(r.errors.join("\n")).toMatch(/nav\.chat: uses an em dash/);
    expect(r.errors.join("\n")).toMatch(/keys English does not have: extra/);
  });

  it("picks the closest language the panel has", () => {
    expect(match(["fr-CA", "en"], ["en", "fr", "ar"])).toBe("fr");
    expect(match(["pt-BR"], ["en", "pt-BR"])).toBe("pt-BR");
    expect(match(["de"], ["en", "fr"])).toBe("en");
  });

  it("fills placeholders and falls back to the key's English text", () => {
    expect(t("flows.stepOf", { n: 2, of: 5 })).toBe("step 2 of 5");
    expect(t("flows.recordOn", {})).toBe("Record on {site}");
  });
});

describe("command palette search", () => {
  const cmd = (label: string, keys?: string, hidden?: boolean) => ({ label, keys, hidden });
  it("ranks a label start above a word start above other words", () => {
    expect(score(cmd("Stop agent"), "sto")).toBeGreaterThan(score(cmd("Export activity"), "sto") || 0);
    expect(score(cmd("Copy page as Markdown"), "mark")).toBeGreaterThan(score(cmd("Copy page as Markdown", "text"), "text"));
    expect(score(cmd("Copy page as Markdown"), "copy md")).toBe(0);
    expect(score(cmd("Copy page as Markdown", "md"), "copy md")).toBeGreaterThan(0);
  });
  it("keeps hidden commands out until asked for by name", () => {
    const egg = cmd("import antigravity", "137 float", true);
    expect(score(egg, "")).toBe(0);
    expect(score(egg, "anti")).toBeGreaterThan(0);
    expect(score(egg, "137")).toBeGreaterThan(0);
    expect(score(egg, "fl")).toBe(0);
  });
});

describe("built-in assistant", () => {
  it("offers only the tools it lists, each with a schema", () => {
    const tools = chatTools();
    expect(tools.map((x) => x.name)).toEqual([...CHAT_TOOLS]);
    for (const x of tools) expect(x.schema.type).toBe("object");
    expect(tools.some((x) => x.name === "browser_eval")).toBe(false);
  });
  it("builds the chat completions address from a base URL", () => {
    expect(completionsUrl("http://127.0.0.1:11434/v1/")).toBe("http://127.0.0.1:11434/v1/chat/completions");
    expect(completionsUrl("https://x.test/v1/chat/completions")).toBe("https://x.test/v1/chat/completions");
    expect(completionsUrl("")).toBe("http://127.0.0.1:11434/v1/chat/completions");
  });
  it("turns provider errors into plain reasons", () => {
    expect(reason(new Error("401 invalid x-api-key"))).toMatch(/key was refused/);
    expect(reason(new TypeError("Failed to fetch"))).toMatch(/Could not reach the model/);
  });
});
