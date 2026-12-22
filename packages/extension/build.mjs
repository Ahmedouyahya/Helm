// Builds the MV3 extension: esbuild for the worker/content/offscreen, Vite for the React panel.
// One bundle serves both browser families; only the manifest differs. dist/ is for Chromium, dist-firefox/ for Firefox.
// Watch mode writes one of them: --watch for Chromium, --watch --firefox for Firefox.
import { createHash, randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { context, build as esbuild } from "esbuild";
import { userToken, writePair } from "../../scripts/pair.mjs";

const here = dirname(fileURLToPath(import.meta.url));
/** HELM_E2E=1 builds a test copy into dist-e2e: it exposes the __helm hook and waits for the harness to set a port. */
const e2e = process.env.HELM_E2E === "1";
const watch = process.argv.includes("--watch");
const watchFirefox = watch && process.argv.includes("--firefox");
const chromiumDist = join(here, e2e ? "dist-e2e" : "dist");
const firefoxDist = join(here, e2e ? "dist-firefox-e2e" : "dist-firefox");
/**
 * A build is made next to the folder it replaces and swapped in when it is complete: the browser may load
 * the folder at any moment, and a build that fails must leave the last good one.
 */
const dist = watch ? (watchFirefox ? firefoxDist : chromiumDist) : `${chromiumDist}.new`;
const firefoxOut = `${firefoxDist}.new`;
const pkg = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
const identity = readFileSync(join(here, "../shared/src/identity.ts"), "utf8");
const KEY = /EXTENSION_KEY =\s*"([^"]+)"/.exec(identity)?.[1];
const ID = /EXTENSION_ID = "([^"]+)"/.exec(identity)?.[1];
const constants = readFileSync(join(here, "../shared/src/constants.ts"), "utf8");
const GECKO_ID = /FIREFOX_ADDON_ID = "([^"]+)"/.exec(constants)?.[1];
if (!KEY || !ID) throw new Error("run scripts/gen-key.mjs first");
if (!GECKO_ID) throw new Error("FIREFOX_ADDON_ID is missing from packages/shared/src/constants.ts");
/** Tab groups arrived in 139 and page-world scripts in 128; 140 is the first long-term release with both. */
const FIREFOX_MIN = 140;
/** Named after what goes into it: building the same code again is not a newer build. */
const BUILD = `${pkg.version}-${hashOf([join(here, "src"), join(here, "public"), join(here, "../shared/src"), join(here, "build.mjs"), join(here, "vite.config.mjs"), join(here, "../../package-lock.json")])}`;

/** @param {string[]} paths */
function hashOf(paths) {
  const h = createHash("sha256");
  const add = (/** @type {string} */ p) => {
    if (!existsSync(p)) return;
    if (statSync(p).isDirectory()) for (const f of readdirSync(p).sort()) add(join(p, f));
    else h.update(`${relative(here, p)}\n`).update(readFileSync(p));
  };
  for (const p of paths) add(p);
  return h.digest("hex").slice(0, 10);
}

/** What both browser families read the same way. */
function baseManifest() {
  return {
    manifest_version: 3,
    name: "Helm - agent browser control",
    short_name: "Helm",
    version: pkg.version,
    description: "Let your coding agent drive this browser: visible, fast and stoppable. Local only.",
    icons: { 16: "icons/icon-16.png", 32: "icons/icon-32.png", 48: "icons/icon-48.png", 128: "icons/icon-128.png" },
    action: { default_title: "Helm", default_icon: { 16: "icons/icon-16.png", 32: "icons/icon-32.png" } },
    permissions: [
      "tabs",
      "tabGroups",
      "storage",
      "scripting",
      "alarms",
      "webNavigation",
      "webRequest",
      "cookies",
      "downloads",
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
    // spelled out for Firefox too: its default policy upgrades ws:// to wss://, which would cut off the local bridge
    content_security_policy: { extension_pages: "script-src 'self'; object-src 'self'" },
    web_accessible_resources: [],
  };
}

function chromiumManifest() {
  const base = baseManifest();
  return {
    ...base,
    key: KEY,
    minimum_chrome_version: "121",
    side_panel: { default_path: "panel.html" },
    background: { service_worker: "background.js", type: "module" },
    permissions: [...base.permissions, "sidePanel", "debugger", "offscreen", "contentSettings"],
  };
}

/** Firefox has no service workers, side panel, offscreen documents or debugger API for extensions. */
function firefoxManifest() {
  return {
    ...baseManifest(),
    browser_specific_settings: {
      gecko: {
        id: GECKO_ID,
        strict_min_version: `${FIREFOX_MIN}.0`,
        data_collection_permissions: { required: ["none"] },
      },
    },
    sidebar_action: {
      default_title: "Helm",
      default_panel: "panel.html",
      default_icon: { 16: "icons/icon-16.png", 32: "icons/icon-32.png" },
      open_at_install: false,
    },
    // runs the agent's scripts on pages whose security policy forbids eval; asked for in Settings, never at install
    optional_permissions: ["userScripts"],
    background: { scripts: ["background.js"], type: "module" },
  };
}

/** @type {import("esbuild").BuildOptions} */
const common = {
  bundle: true,
  target: ["chrome121", `firefox${FIREFOX_MIN}`],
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

/** @param {string} dir @param {object} manifest */
function writeManifest(dir, manifest) {
  writeFileSync(join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
}

/** The Firefox folder is the Chromium one with its own manifest and without the offscreen page. */
function writeFirefox() {
  rmSync(firefoxOut, { recursive: true, force: true });
  cpSync(dist, firefoxOut, { recursive: true });
  for (const f of ["offscreen.html", "offscreen.js"]) rmSync(join(firefoxOut, f), { force: true });
  writeManifest(firefoxOut, firefoxManifest());
  writePair(firefoxOut, token);
}

/** @param {string} from @param {string} to */
function swap(from, to) {
  rmSync(to, { recursive: true, force: true });
  renameSync(from, to);
}

function writeStatic() {
  mkdirSync(dist, { recursive: true });
  writeManifest(dist, watchFirefox ? firefoxManifest() : chromiumManifest());
  cpSync(join(here, "src/offscreen/offscreen.html"), join(dist, "offscreen.html"));
  const icons = join(here, "public/icons");
  writePair(dist, token);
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

// a test build gets a secret of its own (scripts/e2e.mjs hands it to its bridges), never the user's
const token = e2e && !process.env.HELM_CONFIG_DIR ? randomBytes(32).toString("hex") : userToken();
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
  // the running extension compares this with its own build to notice a newer one (services/update.ts)
  writeFileSync(join(dist, "build.json"), `${JSON.stringify({ build: BUILD, version: pkg.version })}\n`);
  writeFirefox();
  swap(dist, chromiumDist);
  swap(firefoxOut, firefoxDist);
  console.error(
    `extension → packages/extension/${basename(chromiumDist)} (id ${ID}) and ${basename(firefoxDist)} in ${Date.now() - t0} ms`,
  );
}
