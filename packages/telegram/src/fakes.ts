import type {
  TelegramBotApi,
  TelegramFileRef,
  TelegramMessage,
  TelegramButton,
  TelegramChat,
  TelegramKeyboard,
  TelegramMethod,
  TelegramResult,
  TelegramUpdate,
  TelegramUser,
} from "./bot-api.ts";
import { TELEGRAM_DOWNLOAD_MAX_BYTES, TelegramUnreachable } from "./bot-api.ts";

/**
 * Tokens the fake Telegram knows. They are shaped like real bot tokens, so
 * the factory treats them as it would a real one. Any other token is one
 * Telegram doesn't recognise (401 Unauthorized).
 */
export const FAKE_TELEGRAM_TOKENS = {
  /** The bot @acme_factory_bot. */
  bot: "7000000001:AAfake-factory-bot-token-0123456789abcdef",
  /** A bot token @BotFather has since revoked. */
  revoked: "7000000002:AAfake-revoked-bot-token-0123456789abcd",
} as const;

/** The bot behind FAKE_TELEGRAM_TOKENS.bot, as `getMe` describes it. */
export const FAKE_TELEGRAM_BOT = { id: 7000000001, is_bot: true, first_name: "Acme factory", username: "acme_factory_bot" } as const;

/** A message the bot sent, as it reads now (edits rewrite it in place). */
export interface FakeTelegramMessage {
  readonly chatId: number;
  readonly messageId: number;
  readonly text: string;
  /** Its inline keyboard's buttons, row by row, until an edit takes them away. */
  readonly buttons?: readonly (readonly TelegramButton[])[];
}

/** A press the bot answered with `answerCallbackQuery`. */
export interface FakeCallbackAnswer {
  readonly callbackQueryId: string;
  readonly text?: string;
}

/** Someone writing to the bot: a Telegram user, in a private chat unless `chat` says otherwise. */
export interface FakeSender {
  readonly id: number;
  readonly username?: string;
  readonly first_name?: string;
}

/** A file a user sends: `kind` as Telegram tags it, and `size` as Telegram reports it (the bytes' own by default). */
export interface FakeTelegramFile {
  readonly kind: "photo" | "document" | "audio" | "video" | "voice";
  readonly bytes: Uint8Array;
  readonly caption?: string;
  readonly name?: string;
  readonly mimeType?: string;
  readonly size?: number;
  /** The message leaves the size out, as Telegram may: only `getFile` then tells it. */
  readonly sizeUnreported?: boolean;
}

interface Waiter {
  readonly wake: () => void;
}

const UNAUTHORIZED = { ok: false, error_code: 401, description: "Unauthorized" } as const;

function badRequest(description: string): TelegramResult<never> {
  return { ok: false, error_code: 400, description: `Bad Request: ${description}` };
}

/**
 * A fake Telegram Bot API for one bot, answering the factory's calls the way
 * Telegram does, errors included: unknown tokens get 401; two long polls at
 * once get 409; a bot can't message a chat that never wrote to it (403);
 * texts are 1-4096 characters, `callback_data` 1-64 bytes, a callback answer's
 * text at most 200 characters, and each press is answered once.
 * Tests (and the test-only `/api/fake-telegram` route) write as users, send
 * files and press buttons with `message`, `file`, `album` and `press`, and
 * read what the bot sent.
 */
export class FakeTelegram implements TelegramBotApi {
  /** Every method called, in order, without its token. */
  readonly calls: TelegramMethod[] = [];
  readonly #updates: TelegramUpdate[] = [];
  readonly #messages: FakeTelegramMessage[] = [];
  readonly #answers: FakeCallbackAnswer[] = [];
  /** Chats that wrote to the bot, which it may then write to. */
  readonly #chats = new Set<number>();
  /** Presses not answered yet. */
  readonly #presses = new Set<string>();
  #waiters: Waiter[] = [];
  /** Polls that will be refused as if another program polled this bot. */
  #conflicts = 0;
  /** Sends that will fail as if Telegram couldn't be reached, and how. */
  #unreachableSends: ("network" | "timeout")[] = [];
  #nextUpdate = 5000;
  #nextMessage = 100;
  #nextPress = 1;
  /** Files users sent, by file id, with the size Telegram reports. */
  readonly #files = new Map<string, { readonly bytes: Uint8Array; readonly size: number }>();
  #polls = 0;
  /** How long a long poll holds at most, whatever timeout it asks for, so a test's stop never waits long. */
  readonly #maxHoldMs: number;

  constructor({ maxHoldMs = 30_000 }: { readonly maxHoldMs?: number } = {}) {
    this.#maxHoldMs = maxHoldMs;
  }

  /** A user writes `text` to the bot, in their private chat or in `chat`. Returns the update's id. */
  message(from: FakeSender, text: string | undefined, chat?: TelegramChat): number {
    const where: TelegramChat = chat ?? { id: from.id, type: "private" };
    this.#chats.add(where.id);
    return this.#push({
      message: {
        message_id: this.#nextMessage++,
        from: { is_bot: false, first_name: from.first_name ?? "Someone", ...from } satisfies TelegramUser,
        chat: where,
        ...(text !== undefined && { text }),
      },
    });
  }

  /** A user replies (Telegram's reply_to) to the bot's message `messageId` in their private chat. Returns the update's id. */
  reply(from: FakeSender, text: string, messageId: number): number {
    this.#chats.add(from.id);
    return this.#push({
      message: {
        message_id: this.#nextMessage++,
        from: { is_bot: false, first_name: from.first_name ?? "Someone", ...from },
        chat: { id: from.id, type: "private" },
        text,
        reply_to_message: { message_id: messageId },
      },
    });
  }

  /**
   * A user sends a file, captioned if given, in their private chat. A photo
   * comes in three sizes, smallest first, the largest being `bytes`. Returns the update's id.
   */
  file(from: FakeSender, file: FakeTelegramFile, album?: string): number {
    const ref = (bytes: Uint8Array, size: number): TelegramFileRef => {
      const file_id = `file-${this.#files.size + 1}`;
      this.#files.set(file_id, { bytes, size });
      return { file_id, ...(file.sizeUnreported !== true && { file_size: size }), ...(file.name !== undefined && { file_name: file.name }), ...(file.mimeType !== undefined && { mime_type: file.mimeType }) };
    };
    const size = file.size ?? file.bytes.length;
    const media: Partial<TelegramMessage> =
      file.kind === "photo" ? { photo: [ref(file.bytes.slice(0, 1), 1), ref(file.bytes.slice(0, 2), 2), ref(file.bytes, size)] } : { [file.kind]: ref(file.bytes, size) };
    this.#chats.add(from.id);
    return this.#push({
      message: {
        message_id: this.#nextMessage++,
        from: { is_bot: false, first_name: from.first_name ?? "Someone", ...from },
        chat: { id: from.id, type: "private" },
        ...(file.caption !== undefined && { caption: file.caption }),
        ...(album !== undefined && { media_group_id: album }),
        ...media,
      },
    });
  }

  /**
   * A user sends several files as one message, as Telegram sends an album:
   * one update per file, sharing a `media_group_id`, the caption on the first
   * only. Returns the updates' ids.
   */
  album(from: FakeSender, files: readonly FakeTelegramFile[], caption?: string): number[] {
    const album = `album-${this.#nextMessage}`;
    return files.map((file, index) => {
      const { caption: _ignored, ...rest } = file;
      return this.file(from, index === 0 && caption !== undefined ? { ...rest, caption } : rest, album);
    });
  }

  /** A user presses a button with `data` on the bot's message `messageId`. Returns the press's id. */
  press(from: FakeSender, messageId: number, data: string): string {
    const message = this.#messages.find((candidate) => candidate.messageId === messageId);
    const id = `press-${this.#nextPress++}`;
    this.#presses.add(id);
    this.#push({
      callback_query: {
        id,
        from: { is_bot: false, first_name: from.first_name ?? "Someone", ...from },
        ...(message !== undefined && {
          message: { message_id: message.messageId, chat: { id: message.chatId, type: message.chatId > 0 ? "private" : "supergroup" }, text: message.text },
        }),
        data,
      },
    });
    return id;
  }

  /** What the bot sent, oldest first, as it reads now; only to `chatId` if given. */
  messages(chatId?: number): readonly FakeTelegramMessage[] {
    return this.#messages.filter((message) => chatId === undefined || message.chatId === chatId);
  }

  /** Every press the bot answered, oldest first. */
  callbackAnswers(): readonly FakeCallbackAnswer[] {
    return [...this.#answers];
  }

  /** How many long polls are waiting on Telegram right now. */
  polling(): number {
    return this.#polls;
  }

  /** Updates not yet confirmed by a later poll's offset. */
  pendingUpdates(): number {
    return this.#updates.length;
  }

  #push(update: Omit<TelegramUpdate, "update_id">): number {
    const update_id = this.#nextUpdate++;
    this.#updates.push({ update_id, ...update });
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const waiter of waiters) waiter.wake();
    return update_id;
  }

  /** The next `count` polls are refused (409) as if another program polled this bot with the same token. */
  conflict(count: number): void {
    this.#conflicts += count;
  }

  /** The next `count` messages the bot sends fail as if Telegram didn't answer in time (or the network failed), and aren't delivered. */
  failSends(count: number, why: "network" | "timeout" = "timeout"): void {
    this.#unreachableSends.push(...Array.from({ length: count }, () => why));
  }

  async call<T>(
    token: string,
    method: TelegramMethod,
    params: Readonly<Record<string, unknown>> = {},
    { signal }: { readonly signal?: AbortSignal; readonly timeoutMs?: number } = {},
  ): Promise<TelegramResult<T>> {
    this.calls.push(method);
    if (signal?.aborted) throw new TelegramUnreachable("stopped");
    if (token !== FAKE_TELEGRAM_TOKENS.bot) return UNAUTHORIZED;
    switch (method) {
      case "getMe":
        return { ok: true, result: FAKE_TELEGRAM_BOT as T };
      case "getUpdates":
        return (await this.#getUpdates(params, signal)) as TelegramResult<T>;
      case "sendMessage": {
        const why = this.#unreachableSends.shift();
        if (why !== undefined) throw new TelegramUnreachable(why);
        return this.#sendMessage(params) as TelegramResult<T>;
      }
      case "editMessageText":
        return this.#editMessageText(params) as TelegramResult<T>;
      case "answerCallbackQuery":
        return this.#answerCallbackQuery(params) as TelegramResult<T>;
      case "getFile": {
        const file = this.#files.get(String(params.file_id));
        if (file === undefined) return badRequest("invalid file_id");
        // The Bot API serves no download over 20 MB.
        if (file.size > TELEGRAM_DOWNLOAD_MAX_BYTES) return badRequest("file is too big");
        return { ok: true, result: { file_id: params.file_id, file_size: file.size, file_path: `documents/${params.file_id}` } as T };
      }
    }
  }

  async download(token: string, filePath: string): Promise<Uint8Array> {
    const file = this.#files.get(filePath.replace(/^documents\//, ""));
    if (token !== FAKE_TELEGRAM_TOKENS.bot || file === undefined) throw new Error("Telegram wouldn't hand over the file (HTTP 404).");
    return file.bytes;
  }

  async #getUpdates(params: Readonly<Record<string, unknown>>, signal: AbortSignal | undefined): Promise<TelegramResult<TelegramUpdate[]>> {
    if (this.#conflicts > 0) {
      this.#conflicts -= 1;
      return { ok: false, error_code: 409, description: "Conflict: terminated by other getUpdates request; make sure that only one bot instance is running" };
    }
    if (this.#polls > 0) {
      return { ok: false, error_code: 409, description: "Conflict: terminated by other getUpdates request; make sure that only one bot instance is running" };
    }
    const offset = typeof params.offset === "number" ? params.offset : undefined;
    // An offset confirms every update before it: Telegram forgets them.
    if (offset !== undefined) this.#updates.splice(0, this.#updates.filter((update) => update.update_id < offset).length);
    const allowed = Array.isArray(params.allowed_updates) ? (params.allowed_updates as string[]) : undefined;
    const ready = () =>
      this.#updates.filter((update) => allowed === undefined || allowed.some((kind) => (update as unknown as Record<string, unknown>)[kind] !== undefined));
    const timeoutMs = Math.min(this.#maxHoldMs, (typeof params.timeout === "number" ? params.timeout : 0) * 1000);
    if (ready().length === 0 && timeoutMs > 0) {
      this.#polls += 1;
      try {
        await new Promise<void>((wake, stopped) => {
          const timer = setTimeout(done, timeoutMs);
          const waiter: Waiter = { wake: done };
          const onAbort = () => {
            clearTimeout(timer);
            this.#waiters = this.#waiters.filter((candidate) => candidate !== waiter);
            stopped(new TelegramUnreachable("stopped"));
          };
          function done() {
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
            wake();
          }
          this.#waiters.push(waiter);
          signal?.addEventListener("abort", onAbort, { once: true });
        });
      } finally {
        this.#polls -= 1;
      }
    }
    const limit = typeof params.limit === "number" ? params.limit : 100;
    return { ok: true, result: ready().slice(0, limit) };
  }

  #sendMessage(params: Readonly<Record<string, unknown>>): TelegramResult<{ message_id: number; chat: TelegramChat; text: string }> {
    const chatId = Number(params.chat_id);
    if (!this.#chats.has(chatId)) return { ok: false, error_code: 403, description: "Forbidden: bot can't initiate conversation with a user" };
    const text = params.text;
    const problem = textProblem(text) ?? keyboardProblem(params.reply_markup);
    if (problem !== undefined) return badRequest(problem);
    const keyboard = params.reply_markup as TelegramKeyboard | undefined;
    const message: FakeTelegramMessage = {
      chatId,
      messageId: this.#nextMessage++,
      text: text as string,
      ...(keyboard !== undefined && { buttons: keyboard.inline_keyboard }),
    };
    this.#messages.push(message);
    return { ok: true, result: { message_id: message.messageId, chat: { id: chatId, type: chatId > 0 ? "private" : "supergroup" }, text: message.text } };
  }

  #editMessageText(params: Readonly<Record<string, unknown>>): TelegramResult<true> {
    const index = this.#messages.findIndex((message) => message.chatId === Number(params.chat_id) && message.messageId === params.message_id);
    if (index === -1) return badRequest("message to edit not found");
    const problem = textProblem(params.text) ?? keyboardProblem(params.reply_markup);
    if (problem !== undefined) return badRequest(problem);
    const keyboard = params.reply_markup as TelegramKeyboard | undefined;
    const { buttons: _gone, ...message } = this.#messages[index]!;
    if (message.text === params.text && keyboard === undefined && _gone === undefined) {
      return badRequest("message is not modified: specified new message content and reply markup are exactly the same as a current content and reply markup of the message");
    }
    this.#messages[index] = { ...message, text: params.text as string, ...(keyboard !== undefined && { buttons: keyboard.inline_keyboard }) };
    return { ok: true, result: true };
  }

  #answerCallbackQuery(params: Readonly<Record<string, unknown>>): TelegramResult<true> {
    const id = params.callback_query_id;
    if (typeof id !== "string" || !this.#presses.has(id)) return badRequest("query is too old and response timeout expired or query ID is invalid");
    if (params.text !== undefined && (typeof params.text !== "string" || params.text.length > 200)) return badRequest("MESSAGE_TOO_LONG");
    this.#presses.delete(id);
    this.#answers.push({ callbackQueryId: id, ...(typeof params.text === "string" && { text: params.text }) });
    return { ok: true, result: true };
  }
}

function textProblem(text: unknown): string | undefined {
  if (typeof text !== "string" || text.length === 0) return "message text is empty";
  if ([...text].length > 4096) return "message is too long";
  return undefined;
}

function keyboardProblem(markup: unknown): string | undefined {
  if (markup === undefined) return undefined;
  const rows = (markup as { inline_keyboard?: unknown }).inline_keyboard;
  if (!Array.isArray(rows)) return "field \"inline_keyboard\" of the InlineKeyboardMarkup should be an Array";
  for (const row of rows) {
    for (const button of row as TelegramButton[]) {
      const bytes = Buffer.byteLength(button.callback_data ?? "", "utf8");
      if (bytes < 1 || bytes > 64) return "BUTTON_DATA_INVALID";
    }
  }
  return undefined;
}
