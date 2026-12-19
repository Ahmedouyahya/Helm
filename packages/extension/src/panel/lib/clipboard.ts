import { useStore } from "../store.ts";

/** Copy text and say so in a toast. */
export async function copy(text: string, what = "Copied"): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    useStore.getState().toast(what);
  } catch {
    useStore.getState().toast("Clipboard is unavailable", "error");
  }
}
