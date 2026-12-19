import { useEffect, useState } from "react";
import { chosenLang, listLanguages, setLang, t } from "../i18n/index.ts";

/** Panel language. Choosing one reloads the panel; Auto follows the browser. */
export function LanguageRow() {
  const [langs, setLangs] = useState<{ code: string; name: string }[]>([]);
  const [pick, setPick] = useState("auto");
  useEffect(() => {
    void listLanguages().then(setLangs);
    void chosenLang().then(setPick);
  }, []);
  return (
    <div className="flex items-center gap-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="text-[12.5px] font-medium">{t("settings.language")}</div>
        <div className="text-[11.5px] leading-snug text-muted">{t("settings.languageHint")}</div>
      </div>
      <select
        value={pick}
        onChange={(e) => void setLang(e.target.value)}
        aria-label={t("settings.language")}
        className="h-7 max-w-[45%] rounded-[8px] border hairline bg-ink px-2 text-[12px] outline-none"
      >
        <option value="auto">{t("settings.auto")}</option>
        {langs.map((l) => (
          <option key={l.code} value={l.code}>
            {l.name}
          </option>
        ))}
      </select>
    </div>
  );
}
