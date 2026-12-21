import { Copy, Download, Trash2 } from "lucide-react";
import { useEffect } from "react";
import type { Shot } from "../../../common/types.ts";
import { t } from "../../i18n/index.ts";
import { req } from "../../lib/rpc.ts";
import { useStore } from "../../store.ts";
import { hostOf, IconButton } from "../ui.tsx";
import { PaneEmpty } from "./common.tsx";

export function ShotsPane() {
  const shots = useStore((s) => s.shots);
  useEffect(() => {
    void req({ cmd: "shots" }).then((list) => useStore.setState({ shots: list }));
  }, []);
  if (!shots.length) return <PaneEmpty text={t("insp.noShots")} />;
  const copyImage = async (s: Shot) => {
    try {
      const blob = await (await fetch(s.dataUrl)).blob();
      await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
      useStore.getState().toast(t("insp.imgCopied"));
    } catch {
      useStore.getState().toast(t("insp.imgFailed"), "error");
    }
  };
  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 content-start gap-2 min-[480px]:grid-cols-2 overflow-y-auto px-3 pb-3 pt-2">
      {[...shots].reverse().map((s) => (
        <figure key={s.id} className="group overflow-hidden rounded-[10px] border hairline bg-surface">
          <img src={s.dataUrl} alt={t("insp.shotOf", { x: s.title })} className="aspect-video w-full object-cover object-top" />
          <figcaption className="flex items-center gap-1 px-2 py-1.5">
            <div className="min-w-0 flex-1">
              <div className="truncate text-[11px] font-medium">{hostOf(s.url)}</div>
              <div className="text-[11px] text-faint">
                {s.mode} · {new Date(s.at).toLocaleTimeString()}
              </div>
            </div>
            <IconButton label={t("insp.copyImg")} className="size-6" onClick={() => void copyImage(s)}>
              <Copy className="size-3" />
            </IconButton>
            <a
              href={s.dataUrl}
              download={`helm-${s.at}.png`}
              aria-label={t("insp.download")}
              className="grid size-6 place-items-center rounded-md text-muted hover-bg hover:text-fg"
            >
              <Download className="size-3" />
            </a>
            <IconButton
              label={t("insp.delete")}
              className="size-6"
              onClick={() =>
                void req({ cmd: "deleteShot", id: s.id }).then(() =>
                  useStore.setState((st) => ({ shots: st.shots.filter((x) => x.id !== s.id) })),
                )
              }
            >
              <Trash2 className="size-3" />
            </IconButton>
          </figcaption>
        </figure>
      ))}
    </div>
  );
}
