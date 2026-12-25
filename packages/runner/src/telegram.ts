/** The few calls of the Telegram bot API the runner needs. Outbound only: the server opens no port for the phone. */

export interface Message {
  chatId: number;
  private: boolean;
  text: string;
}

const LIMIT = 4000;

export function chunks(text: string, size = LIMIT): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > size) {
    const nl = rest.lastIndexOf("\n", size);
    let cut = nl > size / 2 ? nl : size;
    // not between the two halves of one character (emoji)
    const last = rest.charCodeAt(cut - 1);
    if (cut > 1 && last >= 0xd800 && last <= 0xdbff) cut--;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, "");
  }
  if (rest) out.push(rest);
  return out;
}

export class Telegram {
  private offset = 0;

  constructor(
    private readonly token: string,
    private readonly base: string,
  ) {}

  private async api<T>(method: string, body: FormData | Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    const form = body instanceof FormData;
    const res = await fetch(`${this.base}/bot${this.token}/${method}`, {
      method: "POST",
      body: form ? body : JSON.stringify(body),
      ...(form ? {} : { headers: { "content-type": "application/json" } }),
      signal: signal ?? AbortSignal.timeout(60_000),
    });
    const json = (await res.json()) as { ok: boolean; result: T; description?: string };
    // never the URL: it holds the token
    if (!json.ok) throw new Error(`Telegram ${method}: ${json.description ?? res.status}`);
    return json.result;
  }

  /** New messages, waiting up to 50 s for one. */
  async updates(signal: AbortSignal): Promise<Message[]> {
    type Update = { update_id: number; message?: { text?: string; chat: { id: number; type: string } } };
    const list = await this.api<Update[]>(
      "getUpdates",
      { offset: this.offset, timeout: 50, allowed_updates: ["message"] },
      AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
    );
    const out: Message[] = [];
    for (const u of list) {
      this.offset = u.update_id + 1;
      const m = u.message;
      if (m?.text) out.push({ chatId: m.chat.id, private: m.chat.type === "private", text: m.text });
    }
    return out;
  }

  /** Returns the id of the last message sent, for `edit`. */
  async send(chatId: number, text: string): Promise<number> {
    let id = 0;
    for (const part of chunks(text || "(no answer)"))
      id = (await this.api<{ message_id: number }>("sendMessage", { chat_id: chatId, text: part })).message_id;
    return id;
  }

  async edit(chatId: number, messageId: number, text: string): Promise<void> {
    await this.api("editMessageText", { chat_id: chatId, message_id: messageId, text: text.slice(0, LIMIT) });
  }

  async photo(chatId: number, data: string, mimeType: string): Promise<void> {
    const form = new FormData();
    form.set("chat_id", String(chatId));
    const name = mimeType === "image/png" ? "page.png" : "page.jpg";
    form.set("photo", new Blob([Buffer.from(data, "base64")], { type: mimeType }), name);
    await this.api("sendPhoto", form);
  }
}
