// Offscreen document: the only extension context that can touch the clipboard without a page.
chrome.runtime.onMessage.addListener((msg: { helmOffscreen?: number; op?: string; text?: string }, _sender, reply) => {
  if (msg?.helmOffscreen !== 1) return;
  const ta = document.getElementById("clip") as HTMLTextAreaElement;
  try {
    if (msg.op === "write") {
      ta.value = msg.text ?? "";
      ta.select();
      const ok = document.execCommand("copy");
      reply(ok ? { ok: true } : { ok: false, error: "copy command was refused" });
    } else {
      ta.value = "";
      ta.focus();
      const ok = document.execCommand("paste");
      reply(ok ? { ok: true, text: ta.value } : { ok: false, error: "paste command was refused" });
    }
  } catch (e) {
    reply({ ok: false, error: String(e) });
  }
  return true;
});
