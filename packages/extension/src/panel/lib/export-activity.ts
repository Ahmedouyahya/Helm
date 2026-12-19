import { req } from "./rpc.ts";

/** Download the activity log as JSON or Markdown. */
export async function exportActivity(fmt: "json" | "md"): Promise<void> {
  const list = await req({ cmd: "activityExport" });
  const body =
    fmt === "json"
      ? JSON.stringify(list, null, 2)
      : `# Helm activity - ${new Date().toLocaleString()}\n\n${list
          .map(
            (a) =>
              `- **${new Date(a.started).toLocaleTimeString()}** ${a.status === "ok" ? "✓" : a.status === "error" ? "✗" : "·"} ${a.summary} \`${a.tool}\`${a.duration !== undefined ? ` (${a.duration} ms)` : ""}${a.error ? ` - ${a.error.code}: ${a.error.message}` : ""}`,
          )
          .join("\n")}\n`;
  const url = URL.createObjectURL(new Blob([body], { type: fmt === "json" ? "application/json" : "text/markdown" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `helm-activity-${Date.now()}.${fmt}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
