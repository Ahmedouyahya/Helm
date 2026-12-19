import { compareVersions, REPO, VERSION } from "@helm/shared";
import type { UpdateInfo } from "../../common/types.ts";

const CHECK_TIMEOUT_MS = 8000;

async function getJson(url: string): Promise<{ status: number; body: unknown }> {
  const r = await fetch(url, { signal: AbortSignal.timeout(CHECK_TIMEOUT_MS), cache: "no-store", credentials: "omit" });
  return { status: r.status, body: r.ok ? await r.json() : null };
}

/**
 * Is a newer Helm published? The only request Helm ever makes off this machine, and only when
 * the user or the agent asks: the latest release of the project, or, before the first release,
 * the version on the main branch. Nothing about this browser is sent.
 */
export async function checkUpdate(): Promise<UpdateInfo> {
  const page = `https://github.com/${REPO}/releases`;
  try {
    const rel = await getJson(`https://api.github.com/repos/${REPO}/releases/latest`);
    let latest = (rel.body as { tag_name?: string } | null)?.tag_name;
    let url = (rel.body as { html_url?: string } | null)?.html_url ?? page;
    if (!latest) {
      const pkg = await getJson(`https://raw.githubusercontent.com/${REPO}/main/package.json`);
      latest = (pkg.body as { version?: string } | null)?.version;
      url = `https://github.com/${REPO}`;
      if (!latest)
        return { current: VERSION, newer: false, error: `No published version found (GitHub answered ${pkg.status}).`, url: page };
    }
    latest = latest.replace(/^v/i, "");
    return { current: VERSION, latest, newer: compareVersions(latest, VERSION) > 0, url };
  } catch (e) {
    return { current: VERSION, newer: false, error: `Could not reach GitHub: ${String((e as Error).message ?? e)}`, url: page };
  }
}

export function updateText(u: UpdateInfo): string {
  if (u.error) return `Helm ${u.current}. ${u.error}`;
  if (!u.newer) return `Helm ${u.current} is the newest version.`;
  return `Helm ${u.latest} is available (this is ${u.current}). ${u.url}
To update a cloned copy: run \`npm run update\` in the Helm folder (it pulls, installs and rebuilds), then call browser_update {action:"reload"} to load the new extension, and restart the agent so it starts the new bridge.
To update a release download: get the new extension zip and bridge file from the link, replace the old ones, and reload the extension.`;
}

/** Reload the extension shortly, so the answer to the call that asked for it still gets out. */
export function reloadSoon(): void {
  setTimeout(() => chrome.runtime.reload(), 400);
}
