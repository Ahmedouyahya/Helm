#!/usr/bin/env node
// Regenerates docs/TOOLS.md from the tool catalogue (packages/shared/src/tools/).
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const { TOOLS, toolJsonSchema, toolTimeout, UNTRUSTED_NOTE } = await import("../packages/shared/src/index.ts");

/** @type {[string, RegExp][]} */
const GROUPS = [
  ["Tabs & windows", /^browser_(tabs|tab_|window_|search_history)/],
  ["Navigate & read", /^browser_(navigate|history|snapshot|read|inspect|find|extract|diff|frames)$/],
  ["Act", /^browser_(click|type|fill|press|scroll|hover|select|focus|drag|clipboard|upload|download)$/],
  ["Wait & verify", /^browser_(wait_for|expect|batch)$/],
  ["Site memory and flows", /^browser_(memory|flow)$/],
  ["Secrets, watches, guard and updates", /^browser_(secrets|watch|guard|update)$/],
  ["Capture", /^browser_(screenshot|pdf)$/],
  ["Page state & scripting", /^browser_(eval|inject|console|cookies|storage|checkpoint|dialogs)$/],
  ["Network & emulation", /^browser_(network|intercept|throttle|emulate)$/],
  ["Deep mode", /^browser_(deep_mode|cdp)$/],
];

/**
 * @param {any} p
 * @returns {string}
 */
const typeOf = (p) => {
  if (!p) return "any";
  if (p.enum) return p.enum.map((/** @type {unknown} */ v) => `\`${JSON.stringify(v)}\``).join(" \\| ");
  if (p.anyOf) return p.anyOf.map(/** @param {any} x */ (x) => typeOf(x)).join(" \\| ");
  if (p.type === "array") return `${typeOf(p.items)}[]`;
  if (p.const !== undefined) return `\`${JSON.stringify(p.const)}\``;
  return p.type ?? "object";
};
/** @param {unknown} s */
const esc = (s) =>
  String(s ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\n/g, " ");

let md = `# Helm tool reference

Generated from \`packages/shared/src/tools/\` by \`node scripts/gen-tool-docs.mjs\`. ${TOOLS.length} tools.

**Targets.** Element tools take one of \`ref\` (from a snapshot: \`e12\`, or \`e3@7\` inside frame 7), \`selector\` (CSS, pierces shadow DOM) or \`label\` (accessible name or visible text).
**Tabs.** \`tabId\` defaults to the tab Helm used last. Agent-opened tabs need no approval; other tabs need \`browser_tab_claim\`.
**Results.** Refs are stable, so after an action the result lists only what changed on the page; a new page comes back as a whole snapshot. Pass \`snapshot: "full"\` for the whole snapshot, \`snapshot: false\` for none.
**Site memory.** The first result on a page Helm has seen before ends with the actions that worked there on earlier visits.

> ${UNTRUSTED_NOTE}

`;
const seen = new Set();
for (const [group, re] of GROUPS) {
  const tools = TOOLS.filter((t) => re.test(t.name));
  if (!tools.length) continue;
  md += `## ${group}\n\n`;
  for (const t of tools) {
    seen.add(t.name);
    const js = toolJsonSchema(t);
    const req = new Set(js.required ?? []);
    md += `### \`${t.name}\`${t.readOnly ? " · read-only" : ""}\n\n${t.description}\n\n`;
    const props = Object.entries(js.properties ?? {});
    if (props.length) {
      md += "| Param | Type | | Description |\n|---|---|---|---|\n";
      for (const [k, p] of /** @type {[string, any][]} */ (props))
        md += `| \`${k}\` | ${esc(typeOf(p))} | ${req.has(k) ? "required" : ""} | ${esc(p.description)} |\n`;
      md += "\n";
    }
    md += `Timeout: ${Math.round(toolTimeout(t.name) / 1000)} s\n\n`;
  }
}
const missing = TOOLS.filter((t) => !seen.has(t.name)).map((t) => t.name);
if (missing.length) throw new Error(`ungrouped tools: ${missing.join(", ")}`);
writeFileSync(fileURLToPath(new URL("../docs/TOOLS.md", import.meta.url)), md);
console.log(`docs/TOOLS.md · ${TOOLS.length} tools`);
