import { HelmError } from "@helm/shared";
import { cdp, isAttached } from "../cdp.ts";

/** Full page size in CSS pixels (deep mode), for full-page screenshots. */
export async function deepLayout(tabId: number): Promise<{ width: number; height: number }> {
  if (!isAttached(tabId)) throw new HelmError("DEEP_MODE_REQUIRED", "Needs deep mode.");
  const m = await cdp<{ cssContentSize: { width: number; height: number } }>(tabId, "Page.getLayoutMetrics");
  return { width: Math.ceil(m.cssContentSize.width), height: Math.ceil(m.cssContentSize.height) };
}
