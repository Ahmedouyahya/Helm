// Builds the MV3 extension into dist/: esbuild for the worker/content/offscreen, Vite for the React panel.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { context, build as esbuild } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
/** HELM_E2E=1 builds a test copy into dist-e2e: it exposes the __helm hook and waits for the harness to set a port. */
const e2e = process.env.HELM_E2E === "1";
const dist = join(here, e2e ? "dist-e2e" : "dist");
const watch = process.argv.includes("--watch");
const pkg = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
const identity = readFileSync(join(here, "../shared/src/identity.ts"), "utf8");
const KEY = /EXTENSION_KEY =\s*"([^"]+)"/.exec(identity)?.[1];
const ID = /EXTENSION_ID = "([^"]+)"/.exec(identity)?.[1];
if (!KEY || !ID) throw new Error("run scripts/gen-key.mjs first");
const BUILD = `${pkg.version}-${Date.now().toString(36)}`;

function manifest() {
  return {
    manifest_version: 3,
    name: "Helm - agent browser control",
    short_name: "Helm",
    version: pkg.version,
    description: "Let your coding agent drive this browser: visible, fast and stoppable. Local only.",
    key: KEY,
    minimum_chrome_version: "121",
    icons: { 16: "icons/icon-16.png", 32: "icons/icon-32.png", 48: "icons/icon-48.png", 128: "icons/icon-128.png" },
    action: { default_title: "Helm", default_icon: { 16: "icons/icon-16.png", 32: "icons/icon-32.png" } },
    side_panel: { default_path: "panel.html" },
    background: { service_worker: "background.js", type: "module" },
    permissions: [
      "tabs",
      "tabGroups",
      "storage",
      "scripting",
      "sidePanel",
      "alarms",
      "webNavigation",
      "webRequest",
      "cookies",
      "downloads",
      "debugger",
      "offscreen",
      "clipboardRead",
      "clipboardWrite",
      "notifications",
      "sessions",
      "history",
      "bookmarks",
    ],
    host_permissions: ["<all_urls>"],
    commands: {
      "toggle-pause": { suggested_key: { default: "Alt+Shift+P" }, description: "Stop / resume the agent" },
      _execute_action: { suggested_key: { default: "Alt+Shift+H" }, description: "Open the Helm panel" },
    },
    content_security_policy: { extension_pages: "script-src 'self'; object-src 'self'" },
    web_accessible_resources: [],
  };
}

/** @type {import("esbuild").BuildOptions} */
const common = {
  bundle: true,
  target: "chrome121",
  sourcemap: watch ? "inline" : false,
  minify: !watch,
  legalComments: "none",
  define: {
    __HELM_BUILD__: JSON.stringify(BUILD),
    __HELM_E2E__: JSON.stringify(e2e),
    "process.env.NODE_ENV": JSON.stringify(watch ? "development" : "production"),
  },
  logLevel: "warning",
};
/** @type {import("esbuild").BuildOptions[]} */
const entries = [
  { entryPoints: [join(here, "src/background/index.ts")], outfile: join(dist, "background.js"), format: "esm" },
  { entryPoints: [join(here, "src/content/index.ts")], outfile: join(dist, "content.js"), format: "iife" },
  { entryPoints: [join(here, "src/offscreen/offscreen.ts")], outfile: join(dist, "offscreen.js"), format: "esm" },
];

function writeStatic() {
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, "manifest.json"), `${JSON.stringify(manifest(), null, 2)}\n`);
  cpSync(join(here, "src/offscreen/offscreen.html"), join(dist, "offscreen.html"));
  const icons = join(here, "public/icons");
  if (!existsSync(join(icons, "icon-128.png"))) throw new Error("icons missing: run npm run icons");
  cpSync(icons, join(dist, "icons"), { recursive: true });
}

async function buildPanel() {
  const { build } = await import("vite");
  await build({
    configFile: join(here, "vite.config.mjs"),
    logLevel: "warn",
    mode: watch ? "development" : "production",
    build: { outDir: dist, watch: watch ? {} : null },
  });
}

const t0 = Date.now();
if (!watch) rmSync(dist, { recursive: true, force: true });
writeStatic();
if (watch) {
  for (const e of entries) await (await context({ ...common, ...e })).watch();
  void buildPanel();
  console.error(`helm: watching → ${dist}`);
} else {
  await Promise.all(entries.map((e) => esbuild({ ...common, ...e })));
  await buildPanel();
  console.error(`extension → packages/extension/${e2e ? "dist-e2e" : "dist"} (id ${ID}) in ${Date.now() - t0} ms`);
}
