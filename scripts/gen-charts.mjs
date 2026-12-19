#!/usr/bin/env node
// Draws the README charts as static SVG, in a light and a dark version, from measured numbers.
//   node scripts/gen-charts.mjs           uses docs/assets/metrics.json (committed)
//   node scripts/gen-charts.mjs --fresh   first copies .e2e/metrics.json from the last full `npm run e2e`
// Colors were checked with the dataviz palette validator against GitHub's light and dark surfaces.
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const assets = join(root, "docs/assets");
const saved = join(assets, "metrics.json");
if (process.argv.includes("--fresh")) {
  const fresh = join(root, ".e2e/metrics.json");
  if (!existsSync(fresh)) throw new Error("No .e2e/metrics.json yet: run a full `npm run e2e` first.");
  copyFileSync(fresh, saved);
}
const m = JSON.parse(readFileSync(saved, "utf8"));

const THEMES = {
  light: { surface: "#ffffff", line: "#d1d9e0", text: "#1f2328", muted: "#59636e", accent: "#0d9488", base: "#afb8c1" },
  dark: { surface: "#0d1117", line: "#30363d", text: "#e6edf3", muted: "#9198a1", accent: "#14a090", base: "#4b535d" },
};
const FONT = `font-family="ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"`;
const W = 760;
const n = (x) => Number(x).toLocaleString("en-US");
/** @param {string} s */
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

/** A horizontal bar with a 4 px rounded data end, anchored square at the baseline. */
function bar(x, y, w, h, fill) {
  const r = Math.min(4, w / 2, h / 2);
  if (w <= 0) return "";
  return `<path d="M${x} ${y}h${w - r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 -${r} ${r}h-${w - r}z" fill="${fill}"/>`;
}

function frame(t, h, title, sub, body, label) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${h}" viewBox="0 0 ${W} ${h}" role="img" aria-label="${esc(label)}" ${FONT}>
<rect width="${W}" height="${h}" rx="12" fill="${t.surface}" stroke="${t.line}"/>
<text x="28" y="40" font-size="17" font-weight="600" fill="${t.text}">${esc(title)}</text>
<text x="28" y="62" font-size="12.5" fill="${t.muted}">${esc(sub)}</text>
${body}
</svg>
`;
}

// ── 1. what one repeated task costs the agent ──
function taskChart(t) {
  const k = m.task;
  const rows = [
    { name: "A full page snapshot after every step", v: k.full, calls: k.steps, fill: t.base },
    { name: "Helm: only what changed", v: k.changes, calls: k.steps, fill: t.accent },
    { name: "Helm: the same steps saved as a flow", v: k.flow, calls: 1, fill: t.accent },
  ];
  const x0 = 28;
  const span = W - x0 - 210;
  const max = Math.max(...rows.map((r) => r.v));
  let y = 96;
  let body = "";
  for (const r of rows) {
    const w = Math.max(3, (r.v / max) * span);
    body += `<text x="${x0}" y="${y}" font-size="13" fill="${t.text}">${esc(r.name)}</text>`;
    body += bar(x0, y + 9, w, 16, r.fill);
    body += `<text x="${x0 + w + 10}" y="${y + 22}" font-size="13" fill="${t.text}"><tspan font-weight="600">${n(r.v)}</tspan> characters · ${r.calls} call${r.calls === 1 ? "" : "s"}</text>`;
    y += 58;
  }
  body += `<line x1="${x0}" y1="${96 + 5}" x2="${x0}" y2="${y - 22}" stroke="${t.line}"/>`;
  const times = Math.round(k.full / k.flow);
  body += `<text x="${x0}" y="${y + 6}" font-size="12.5" fill="${t.text}">${n(times)}× less text than full snapshots, and one model round trip instead of ${k.steps}.</text>`;
  body += `<text x="${x0}" y="${y + 26}" font-size="12" fill="${t.muted}">Eco mode returns the same text here: it trims results over 2,500 characters and drops pictures, which this task has neither of.</text>`;
  return frame(
    t,
    y + 50,
    `One ${k.steps}-step task on a 60-row orders page, three ways`,
    `Text returned to the agent, measured by the E2E suite on ${m.browser || "Chromium"}, ${m.measured}`,
    body,
    `Full snapshots: ${k.full} characters in ${k.steps} calls. Change-only: ${k.changes} characters in ${k.steps} calls. Saved flow: ${k.flow} characters in 1 call.`,
  );
}

// ── 2. measured speed, as stat tiles ──
function speedTiles(t) {
  const tiles = [
    { v: m.snapshotMs, unit: "ms", what: "snapshot round trip", how: "median" },
    { v: m.stopMs, unit: "ms", what: "Stop to result", how: "mid-call" },
    { v: m.backgroundClickMs, unit: "ms", what: "background-tab click", how: "with the page's changes" },
    { v: m.reconnectMs, unit: "ms", what: "reconnect", how: "after a bridge restart" },
    { v: m.task.flowMs, unit: "ms", what: `${m.task.steps}-step flow replay`, how: "no model in the loop" },
  ];
  const gap = 10;
  const tw = (W - 56 - gap * (tiles.length - 1)) / tiles.length;
  let body = "";
  tiles.forEach((s, i) => {
    const x = 28 + i * (tw + gap);
    body += `<rect x="${x}" y="84" width="${tw}" height="104" rx="9" fill="none" stroke="${t.line}"/>`;
    body += `<text x="${x + 14}" y="128" font-size="30" font-weight="650" fill="${t.text}">${n(s.v)}<tspan font-size="14" font-weight="500" fill="${t.muted}" dx="4">${s.unit}</tspan></text>`;
    body += `<text x="${x + 14}" y="154" font-size="12.5" fill="${t.text}">${esc(s.what)}</text>`;
    body += `<text x="${x + 14}" y="172" font-size="11.5" fill="${t.muted}">${esc(s.how)}</text>`;
  });
  return frame(
    t,
    212,
    "Measured, not estimated",
    `From the last full E2E run (${m.checks} checks) on ${m.browser || "Chromium"}, Node ${m.node}, ${m.measured}`,
    body,
    tiles.map((s) => `${s.what}: ${s.v} ${s.unit}`).join(". "),
  );
}

// ── 3. the tool catalogue by group, from docs/TOOLS.md ──
function toolsChart(t) {
  const groups = [];
  for (const line of readFileSync(join(root, "docs/TOOLS.md"), "utf8").split("\n")) {
    if (line.startsWith("## ")) groups.push({ name: line.slice(3).trim(), v: 0 });
    else if (line.startsWith("### `browser_") && groups.length) groups[groups.length - 1].v++;
  }
  const rows = groups.filter((g) => g.v > 0).sort((a, b) => b.v - a.v);
  const total = rows.reduce((s, r) => s + r.v, 0);
  const x0 = 250;
  const span = W - x0 - 60;
  const max = Math.max(...rows.map((r) => r.v));
  let y = 92;
  let body = "";
  for (const r of rows) {
    const w = (r.v / max) * span;
    body += `<text x="${x0 - 12}" y="${y + 12}" font-size="12.5" text-anchor="end" fill="${t.text}">${esc(r.name)}</text>`;
    body += bar(x0, y, w, 14, t.accent);
    body += `<text x="${x0 + w + 8}" y="${y + 12}" font-size="12.5" font-weight="600" fill="${t.text}">${r.v}</text>`;
    y += 24;
  }
  body += `<line x1="${x0}" y1="88" x2="${x0}" y2="${y - 6}" stroke="${t.line}"/>`;
  return frame(
    t,
    y + 18,
    `${total} tools, by group`,
    "Counted from docs/TOOLS.md, which is generated from the tool schemas",
    body,
    rows.map((r) => `${r.name}: ${r.v}`).join(". "),
  );
}

for (const [mode, t] of Object.entries(THEMES)) {
  writeFileSync(join(assets, `chart-task-${mode}.svg`), taskChart(t));
  writeFileSync(join(assets, `chart-speed-${mode}.svg`), speedTiles(t));
  writeFileSync(join(assets, `chart-tools-${mode}.svg`), toolsChart(t));
}
console.log(`charts written to docs/assets (measured ${m.measured})`);
