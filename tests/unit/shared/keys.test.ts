import { HelmError, keyDef, modifierMask, parseChord } from "@helm/shared";
import { describe, expect, it } from "vitest";

describe("parseChord", () => {
  it("parses chords and aliases", () => {
    expect(parseChord("Control+Shift+k")).toMatchObject({ modifiers: ["Control", "Shift"], key: { code: "KeyK" } });
    expect(parseChord("ctrl+enter").key.key).toBe("Enter");
    expect(parseChord("cmd+ctrl+cmd+x").modifiers).toEqual(["Meta", "Control"]);
  });

  it("applies Shift to letters, digits and punctuation", () => {
    expect(parseChord("Shift+a").key.text).toBe("A");
    expect(parseChord("Shift+1").key).toMatchObject({ key: "!", text: "!", code: "Digit1" });
    expect(parseChord("Shift+/").key).toMatchObject({ key: "?", code: "Slash" });
  });

  it("drops text when Control, Meta or Alt is held", () => {
    expect(parseChord("Control+a").key.text).toBeUndefined();
  });

  it("reads a trailing plus as the plus key", () => {
    expect(parseChord("+").key.key).toBe("+");
    expect(parseChord("Control++").key.key).toBe("+");
    expect(parseChord("Control+")).toMatchObject({ modifiers: ["Control"], key: { key: "+", code: "Equal" } });
  });

  it("rejects bad chords with INVALID_ARGS", () => {
    for (const bad of ["", "   ", "Hyper+x"]) {
      expect(() => parseChord(bad)).toThrow(HelmError);
      try {
        parseChord(bad);
      } catch (e) {
        expect((e as HelmError).code).toBe("INVALID_ARGS");
      }
    }
  });
});

describe("keyDef", () => {
  it("maps keys", () => {
    expect(keyDef("F5")).toMatchObject({ code: "F5", keyCode: 116 });
    expect(keyDef("F24")).toMatchObject({ code: "F24", keyCode: 135 });
    expect(keyDef("7")).toMatchObject({ code: "Digit7", text: "7" });
    expect(keyDef("esc").key).toBe("Escape");
    expect(keyDef("+")).toMatchObject({ code: "Equal", text: "+" });
  });

  it("does not invent function keys", () => {
    expect(keyDef("F0").keyCode).toBe(0);
    expect(keyDef("F99").keyCode).toBe(0);
  });
});

describe("modifierMask", () => {
  it("builds the CDP bitmask", () => {
    expect(modifierMask(["Alt", "Control", "Meta", "Shift"])).toBe(15);
    expect(modifierMask(["Shift"])).toBe(8);
    expect(modifierMask([])).toBe(0);
  });
});
