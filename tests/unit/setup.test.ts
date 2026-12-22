import { execFile, execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { opencodeEntry } from "@helm/shared";
import { parse } from "jsonc-parser";
import { describe, expect, it } from "vitest";

const script = join(import.meta.dirname, "../../scripts/setup.mjs");
/**
 * The scripts find agents through HOME, XDG_CONFIG_HOME, APPDATA and PATH. Every run gets a fresh
 * empty home and a PATH with only node on it, so no test can ever reach the real agent configs or
 * the real `claude` CLI, whatever flags it passes.
 */
const sealed = () => {
  const home = mkdtempSync(join(tmpdir(), "helm-home-"));
  return {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    APPDATA: join(home, "AppData"),
    CODEX_HOME: join(home, ".codex"),
    OPENCODE_CONFIG: "",
    PATH: dirname(process.execPath),
  };
};
const run = (file: string, ...args: string[]) => {
  try {
    return {
      code: 0,
      out: execFileSync(process.execPath, [script, "--config", file, ...args], { encoding: "utf8", stdio: "pipe", env: sealed() }),
    };
  } catch (e) {
    const err = e as { status: number; stdout: string; stderr: string };
    return { code: err.status, out: err.stdout + err.stderr };
  }
};
const tmp = () => mkdtempSync(join(tmpdir(), "helm-setup-"));

const SAMPLE = `{
  // my precious comment
  "$schema": "https://opencode.ai/config.json",
  "providers": { "x": { "settings": { "apiKey": "{file:~/.secret}" } } }, // trailing
  "mcp": {
    "servers": {
      "other": { "type": "remote", "url": "https://example.invalid/mcp" },
    },
  },
}
`;

describe("setup script", () => {
  it("adds mcp.servers.helm, keeps comments, backs up, and is idempotent", () => {
    const dir = tmp();
    const file = join(dir, "opencode.jsonc");
    writeFileSync(file, SAMPLE, { mode: 0o600 });
    const r1 = run(file);
    expect(r1.code).toBe(0);
    const text = readFileSync(file, "utf8");
    expect(text).toContain("// my precious comment");
    expect(text).toContain("// trailing");
    const cfg = parse(text);
    expect(cfg.mcp.servers.other.url).toBe("https://example.invalid/mcp");
    expect(cfg.mcp.servers.helm).toMatchObject({ type: "local", enabled: true, timeout: 180000 });
    expect(cfg.mcp.servers.helm.command[1]).toMatch(/packages\/bridge\/dist\/index\.js$/);
    expect(cfg.providers.x.settings.apiKey).toBe("{file:~/.secret}");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const backups = readdirSync(dir).filter((f) => f.includes(".bak-helm-"));
    expect(backups).toHaveLength(1);
    expect(readFileSync(join(dir, backups[0] as string), "utf8")).toBe(SAMPLE);
    expect(r1.out).not.toContain("apiKey");

    const r2 = run(file);
    expect(r2.out).toContain("nothing to change");
    expect(readFileSync(file, "utf8")).toBe(text);
    expect(readdirSync(dir).filter((f) => f.includes(".bak-helm-"))).toHaveLength(1);
  });

  it("updates the port and removes cleanly", () => {
    const dir = tmp();
    const file = join(dir, "opencode.jsonc");
    writeFileSync(file, SAMPLE);
    run(file);
    run(file, "--port", "8790");
    expect(parse(readFileSync(file, "utf8")).mcp.servers.helm.environment).toEqual({ HELM_PORT: "8790" });
    run(file, "--remove");
    const cfg = parse(readFileSync(file, "utf8"));
    expect(cfg.mcp.servers.helm).toBeUndefined();
    expect(cfg.mcp.servers.other).toBeDefined();
    expect(readFileSync(file, "utf8")).toContain("// my precious comment");
  });

  it("--firefox tells the bridge to accept Firefox and explains how to load it", () => {
    const bridge = join(import.meta.dirname, "../../packages/bridge/dist/index.js");
    const file = join(tmp(), "opencode.jsonc");
    const r = run(file, "--firefox");
    expect(parse(readFileSync(file, "utf8")).mcp.servers.helm).toEqual(opencodeEntry(bridge, 8777, true));
    expect(r.out).toContain("about:debugging#/runtime/this-firefox");
    expect(r.out).toMatch(/dist-firefox\/manifest\.json/);
    // set up again without it: back to Chromium only
    run(file);
    expect(parse(readFileSync(file, "utf8")).mcp.servers.helm).toEqual(opencodeEntry(bridge, 8777));
    const claude = run(file, "--client", "claude-code", "--firefox", "--port", "8790", "--dry-run").out;
    expect(claude).toContain("-e HELM_PORT=8790 -e HELM_FIREFOX=1");
  });

  it("quickstart --browser firefox sets up Firefox; an unknown browser is refused", () => {
    const quick = join(import.meta.dirname, "../../scripts/quickstart.mjs");
    const file = join(tmp(), "opencode.jsonc");
    const go = (browser: string) =>
      execFileSync(
        process.execPath,
        [quick, "--client", "opencode", "--config", file, "--no-build", "--no-open", "--no-wait", "--browser", browser],
        { encoding: "utf8", stdio: "pipe", env: sealed() },
      );
    const out = go("firefox");
    expect(parse(readFileSync(file, "utf8")).mcp.servers.helm.environment).toEqual({ HELM_FIREFOX: "1" });
    expect(out).toContain("Load Temporary Add-on");
    expect(out).not.toContain("Load unpacked");
    expect(() => go("netscape")).toThrow(/unknown browser/);
  });

  it("quickstart explains the browser that was asked for even when it is not installed", () => {
    const quick = join(import.meta.dirname, "../../scripts/quickstart.mjs");
    const env = { ...sealed(), PATH: mkdtempSync(join(tmpdir(), "helm-empty-path-")) };
    const out = execFileSync(process.execPath, [quick, "--client", "print", "--dry-run", "--browser", "firefox"], {
      encoding: "utf8",
      env,
    });
    expect(out).toContain("Load Temporary Add-on");
    expect(out).toContain('"HELM_FIREFOX": "1"');
  });

  // each case starts programs of its own, so each has its own time limit
  const brave = { extension: true, browser: "Brave", firefox: true };
  const fox = { extension: true, browser: "Firefox", firefox: true };
  it.each([
    { what: "a bridge from before Firefox support", health: { extension: true }, browser: "firefox", loaded: false, refuses: true },
    { what: "Brave", health: brave, browser: "firefox", loaded: false, refuses: false },
    { what: "Brave", health: brave, browser: "brave", loaded: true, refuses: false },
    { what: "Firefox", health: fox, browser: "firefox", loaded: true, refuses: false },
    { what: "Firefox", health: fox, browser: "brave", loaded: false, refuses: false },
  ])("quickstart for $browser, with the connection held by $what", async ({ health, browser, loaded, refuses }) => {
    const quick = join(import.meta.dirname, "../../scripts/quickstart.mjs");
    const server = createServer((_q, r) => r.end(JSON.stringify(health)));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const port = String((server.address() as AddressInfo).port);
      const args = ["--client", "print", "--no-build", "--no-open", "--no-wait", "--browser", browser, "--port", port];
      const { stdout } = await promisify(execFile)(process.execPath, [quick, ...args], { env: sealed() });
      expect(stdout.includes("already loaded")).toBe(loaded);
      expect(stdout.includes("does not accept Firefox")).toBe(refuses);
    } finally {
      server.close();
    }
  });

  it("dry run writes nothing", () => {
    const dir = tmp();
    const file = join(dir, "opencode.jsonc");
    writeFileSync(file, SAMPLE);
    const r = run(file, "--dry-run");
    expect(r.out).toContain("Would change");
    expect(readFileSync(file, "utf8")).toBe(SAMPLE);
  });

  it("creates a config when there is none", () => {
    const file = join(tmp(), "sub", "opencode.jsonc");
    expect(run(file).code).toBe(0);
    const cfg = parse(readFileSync(file, "utf8"));
    expect(cfg.$schema).toBe("https://opencode.ai/config.json");
    expect(cfg.mcp.servers.helm.type).toBe("local");
  });

  it("uses the legacy mcp.<name> shape when the config does", () => {
    const file = join(tmp(), "opencode.json");
    writeFileSync(file, JSON.stringify({ mcp: { fs: { type: "local", command: ["x"] } } }, null, 2));
    run(file);
    const cfg = parse(readFileSync(file, "utf8"));
    expect(cfg.mcp.helm.type).toBe("local");
    expect(cfg.mcp.servers).toBeUndefined();
  });

  it("refuses to touch an invalid config", () => {
    const dir = tmp();
    const file = join(dir, "opencode.jsonc");
    writeFileSync(file, '{ "mcp": { oops ');
    const r = run(file);
    expect(r.code).toBe(1);
    expect(r.out).toContain("not valid JSONC");
    expect(readFileSync(file, "utf8")).toBe('{ "mcp": { oops ');
    expect(existsSync(join(dir, "opencode.jsonc.bak"))).toBe(false);
  });

  it("writes exactly the entry the shared package describes", () => {
    const bridge = join(import.meta.dirname, "../../packages/bridge/dist/index.js");
    for (const port of [8777, 8790]) {
      const file = join(tmp(), "opencode.jsonc");
      run(file, "--port", String(port));
      expect(parse(readFileSync(file, "utf8")).mcp.servers.helm).toEqual(opencodeEntry(bridge, port));
    }
  });

  it("prints a generic MCP entry for other clients and touches no file", () => {
    const file = join(tmp(), "opencode.jsonc");
    const r = run(file, "--client", "print", "--port", "8790");
    expect(r.code).toBe(0);
    const printed = JSON.parse(r.out.slice(0, r.out.lastIndexOf("}") + 1));
    expect(printed.mcpServers.helm).toMatchObject({ command: "node", env: { HELM_PORT: "8790" } });
    expect(printed.mcpServers.helm.args[0]).toMatch(/packages\/bridge\/dist\/index\.js$/);
    expect(existsSync(file)).toBe(false);
  });

  it("shows the Claude Code command on a dry run and rejects unknown clients", () => {
    const file = join(tmp(), "opencode.jsonc");
    const r = run(file, "--client", "claude-code", "--dry-run");
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/Would run: claude mcp add --scope user helm -- node .*packages\/bridge\/dist\/index\.js/);
    expect(run(file, "--client", "claude-code", "--dry-run", "--remove").out).toContain("claude mcp remove --scope user helm");
    expect(run(file, "--client", "netscape").code).toBe(1);
    expect(existsSync(file)).toBe(false);
  });

  it("quickstart sets up the named agent and explains how to load the extension", () => {
    const file = join(tmp(), "opencode.jsonc");
    const quick = join(import.meta.dirname, "../../scripts/quickstart.mjs");
    const args = [quick, "--client", "opencode", "--config", file, "--no-build", "--no-open", "--no-wait", "--port", "8791"];
    const out = execFileSync(process.execPath, args, { encoding: "utf8", stdio: "pipe", env: sealed() });
    expect(parse(readFileSync(file, "utf8")).mcp.servers.helm.environment).toEqual({ HELM_PORT: "8791" });
    expect(out).toContain("Load unpacked");
    expect(out).toMatch(/packages\/extension\/dist/);
    expect(out).toContain("Restart your agent");
    // the dry run changes nothing
    const other = join(tmp(), "opencode.jsonc");
    execFileSync(process.execPath, [quick, "--client", "opencode", "--config", other, "--dry-run"], {
      encoding: "utf8",
      stdio: "pipe",
      env: sealed(),
    });
    expect(existsSync(other)).toBe(false);
  });

  it("auto sets up every client it finds, in its own format, and nothing else", () => {
    const env = sealed();
    const home = env.HOME;
    mkdirSync(join(home, ".cursor"));
    mkdirSync(join(home, ".codex"));
    mkdirSync(join(home, ".config", "zed"), { recursive: true });
    writeFileSync(join(home, ".codex", "config.toml"), 'model = "x"\n\n[mcp_servers.other]\ncommand = "y"\n');
    writeFileSync(join(home, ".config", "zed", "settings.json"), '{\n  // mine\n  "theme": "dark"\n}\n');
    const go = (...a: string[]) => execFileSync(process.execPath, [script, "--quiet", ...a], { encoding: "utf8", stdio: "pipe", env });
    go("--client", "auto");
    expect(parse(readFileSync(join(home, ".cursor", "mcp.json"), "utf8")).mcpServers.helm).toMatchObject({ command: "node" });
    const zed = readFileSync(join(home, ".config", "zed", "settings.json"), "utf8");
    expect(zed).toContain("// mine");
    expect(parse(zed).context_servers.helm).toMatchObject({ command: "node", source: "custom" });
    const toml = readFileSync(join(home, ".codex", "config.toml"), "utf8");
    expect(toml).toContain('[mcp_servers.other]\ncommand = "y"');
    expect(toml).toMatch(/\[mcp_servers\.helm\]\ncommand = "node"\nargs = \[".*index\.js"\]\ntool_timeout_sec = 180/);
    // clients that are not installed are left alone
    expect(existsSync(join(home, ".gemini"))).toBe(false);
    expect(existsSync(join(home, ".config", "Code"))).toBe(false);
    // again: nothing changes; then remove only Helm
    expect(go("--client", "auto")).not.toMatch(/Changing/);
    go("--client", "codex,zed,cursor", "--remove");
    expect(readFileSync(join(home, ".codex", "config.toml"), "utf8")).toBe('model = "x"\n\n[mcp_servers.other]\ncommand = "y"\n');
    expect(parse(readFileSync(join(home, ".config", "zed", "settings.json"), "utf8"))).toEqual({ theme: "dark" });
  });

  it("prints the entry when no client is installed", () => {
    const out = execFileSync(process.execPath, [script], { encoding: "utf8", stdio: "pipe", env: sealed() });
    expect(out).toContain("No known MCP client found");
    expect(JSON.parse(out.slice(out.indexOf("{"))).mcpServers.helm.command).toBe("node");
  });

  it("rejects a bad port without writing", () => {
    const file = join(tmp(), "opencode.jsonc");
    for (const bad of ["0", "70000", "abc"]) {
      const r = run(file, "--port", bad);
      expect(r.code).toBe(1);
      expect(r.out).toContain("bad port");
    }
    expect(existsSync(file)).toBe(false);
  });

  it("keeps a symlinked config a symlink", () => {
    const dir = tmp();
    const real = join(dir, "dotfiles-opencode.jsonc");
    const link = join(dir, "opencode.jsonc");
    writeFileSync(real, SAMPLE);
    symlinkSync(real, link);
    expect(run(link).code).toBe(0);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(parse(readFileSync(real, "utf8")).mcp.servers.helm.type).toBe("local");
  });

  it("says so when there is nothing to remove", () => {
    const file = join(tmp(), "opencode.jsonc");
    writeFileSync(file, SAMPLE);
    const r = run(file, "--remove");
    expect(r.code).toBe(0);
    expect(r.out).toContain("nothing to remove");
    expect(readFileSync(file, "utf8")).toBe(SAMPLE);
  });

  it("refuses a config that is not an object", () => {
    const file = join(tmp(), "opencode.json");
    writeFileSync(file, "[1, 2]");
    const r = run(file);
    expect(r.code).toBe(1);
    expect(readFileSync(file, "utf8")).toBe("[1, 2]");
  });
});
