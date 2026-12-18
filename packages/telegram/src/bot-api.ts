import { isTelegramBotToken, TELEGRAM_TOKEN_PATTERN } from "@software-factory/foreman";

// The Telegram Bot API, as much of it as the factory uses
// (https://core.telegram.org/bots/api): `getMe` to check a token,
// `getUpdates` long polling (never a webhook, so the factory needs no public
// address), `sendMessage` and `editMessageText` with inline keyboards, and
// `answerCallbackQuery` for button presses, and `getFile` with the file
// download for what the owner sends.

/** The methods the factory calls. Nothing else is ever put into an address. */
export type TelegramMethod = "getMe" | "getUpdates" | "sendMessage" | "editMessageText" | "answerCallbackQuery" | "getFile";

/** The largest file the Bot API lets a bot download: 20 MB. */
export const TELEGRAM_DOWNLOAD_MAX_BYTES = 20 * 1024 * 1024;

/** A file on a message (`PhotoSize`, `Document`, `Audio`, `Video`, `Voice`), as much of it as the factory reads. */
export interface TelegramFileRef {
  readonly file_id: string;
  readonly file_size?: number;
  readonly file_name?: string;
  readonly mime_type?: string;
}

/** `File`: what `getFile` answers; `file_path` is where to download it from. */
export interface TelegramFile {
  readonly file_id: string;
  readonly file_size?: number;
  readonly file_path?: string;
}

/**
 * Telegram's answer to a method: "a JSON object, which always has a Boolean
 * field 'ok'", the result when it is true, otherwise a description, an
 * error code and sometimes `parameters.retry_after` (flood control).
 */
export type TelegramResult<T = unknown> =
  | { readonly ok: true; readonly result: T }
  | {
      readonly ok: false;
      readonly error_code?: number;
      readonly description?: string;
      readonly parameters?: { readonly retry_after?: number };
    };

/** A user or bot (`User`). */
export interface TelegramUser {
  readonly id: number;
  readonly is_bot?: boolean;
  readonly first_name?: string;
  readonly username?: string;
}

/** A chat (`Chat`): its type is "private", "group", "supergroup" or "channel". */
export interface TelegramChat {
  readonly id: number;
  readonly type: string;
  readonly title?: string;
}

/** A message (`Message`), as much of it as the factory reads. */
export interface TelegramMessage {
  readonly message_id: number;
  /** Empty for messages sent to channels. */
  readonly from?: TelegramUser;
  readonly chat: TelegramChat;
  readonly text?: string;
  /** A file's caption, which Telegram sends instead of text. */
  readonly caption?: string;
  /** A photo in each size Telegram made of it, smallest first. */
  readonly photo?: readonly TelegramFileRef[];
  readonly document?: TelegramFileRef;
  readonly audio?: TelegramFileRef;
  readonly video?: TelegramFileRef;
  readonly voice?: TelegramFileRef;
  /** Shared by the updates of one album: several files sent as one message, the caption on the first. */
  readonly media_group_id?: string;
  /** The message this one replies to: only its id is read, to tell which answer the owner replied to. */
  readonly reply_to_message?: { readonly message_id: number };
}

/** A press on an inline keyboard button (`CallbackQuery`). */
export interface TelegramCallbackQuery {
  readonly id: string;
  readonly from: TelegramUser;
  /** The bot's message the button was on. */
  readonly message?: TelegramMessage;
  /** The button's `callback_data`, 1-64 bytes. */
  readonly data?: string;
}

/** An incoming update (`Update`): at most one of its optional fields is present. */
export interface TelegramUpdate {
  readonly update_id: number;
  readonly message?: TelegramMessage;
  readonly callback_query?: TelegramCallbackQuery;
}

/** An inline keyboard button that sends `callback_data` back to the bot. */
export interface TelegramButton {
  readonly text: string;
  readonly callback_data: string;
}

/** `InlineKeyboardMarkup`: rows of buttons right next to the message. */
export interface TelegramKeyboard {
  readonly inline_keyboard: readonly (readonly TelegramButton[])[];
}

/**
 * The transport to the Bot API. The token is a separate argument so only
 * the adapter ever builds Telegram's `bot<token>` address, and never logs it.
 */
export interface TelegramBotApi {
  call<T>(
    token: string,
    method: TelegramMethod,
    params?: Readonly<Record<string, unknown>>,
    options?: { readonly signal?: AbortSignal; readonly timeoutMs?: number },
  ): Promise<TelegramResult<T>>;
  /** The bytes of a file at the `file_path` that `getFile` gave; rejects with TelegramUnreachable, or an Error saying why Telegram wouldn't. */
  download(token: string, filePath: string, options?: { readonly signal?: AbortSignal }): Promise<Uint8Array>;
}

/**
 * Telegram couldn't be reached at all: the network, a timeout, or the call
 * was stopped. Its message never holds the address, and it carries no cause
 * (the cause would, and a logged error prints its cause).
 */
export class TelegramUnreachable extends Error {
  constructor(readonly why: "network" | "timeout" | "stopped") {
    super(
      why === "stopped"
        ? "The call to Telegram was stopped."
        : `Couldn't reach Telegram: ${why === "timeout" ? "it didn't answer in time" : "the network failed"}.`,
    );
    this.name = "TelegramUnreachable";
  }
}

/** A text from Telegram (or an error) with anything shaped like a bot token cut out, for a log line or an answer. */
export function withoutTokens(text: string): string {
  return text.replace(new RegExp(TELEGRAM_TOKEN_PATTERN.source, "g"), "[token]");
}

/**
 * The real Bot API over HTTPS. Telegram's address form is
 * `https://api.telegram.org/bot<token>/METHOD_NAME`, so the token is in the
 * address: it is built here and nowhere else, only for a value shaped like a
 * bot token (so nothing else can reach the path), never logged, and never
 * in an error. Parameters go as JSON in the body.
 */
export function telegramBotApi(apiBase = "https://api.telegram.org"): TelegramBotApi {
  return {
    async call<T>(
      token: string,
      method: TelegramMethod,
      params: Readonly<Record<string, unknown>> = {},
      { signal, timeoutMs = 15_000 }: { readonly signal?: AbortSignal; readonly timeoutMs?: number } = {},
    ): Promise<TelegramResult<T>> {
      if (!isTelegramBotToken(token)) return { ok: false, error_code: 401, description: "Unauthorized" };
      const timeout = AbortSignal.timeout(timeoutMs);
      const both = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
      let response: Response;
      try {
        response = await fetch(`${apiBase}/bot${token}/${method}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(params),
          signal: both,
          redirect: "error",
        });
      } catch {
        // Whatever fetch threw may name the address; none of it goes on.
        throw new TelegramUnreachable(signal?.aborted ? "stopped" : timeout.aborted ? "timeout" : "network");
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        if (signal?.aborted) throw new TelegramUnreachable("stopped");
        return { ok: false, error_code: response.status, description: `HTTP ${response.status}` };
      }
      return resultFrom(body, response.status) as TelegramResult<T>;
    },
    async download(token: string, filePath: string, { signal }: { readonly signal?: AbortSignal } = {}): Promise<Uint8Array> {
      // A path is Telegram's own, e.g. `photos/file_3.jpg`; anything else never reaches the address.
      if (!isTelegramBotToken(token) || !/^[\w-]+(?:\/[\w.-]+)*$/.test(filePath) || filePath.includes("..")) throw new Error("Telegram gave no file to download.");
      const timeout = AbortSignal.timeout(60_000);
      let response: Response;
      try {
        response = await fetch(`${apiBase}/file/bot${token}/${filePath}`, { signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]), redirect: "error" });
      } catch {
        throw new TelegramUnreachable(signal?.aborted ? "stopped" : timeout.aborted ? "timeout" : "network");
      }
      if (!response.ok) throw new Error(`Telegram wouldn't hand over the file (HTTP ${response.status}).`);
      return await capped(response);
    },
  };
}

/** Telegram's answer, checked: nothing about its shape is trusted. */
function resultFrom(body: unknown, status: number): TelegramResult {
  const answer = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  if (answer.ok === true) return { ok: true, result: answer.result };
  const retryAfter = (answer.parameters as { retry_after?: unknown } | undefined)?.retry_after;
  return {
    ok: false,
    error_code: typeof answer.error_code === "number" ? answer.error_code : status,
    ...(typeof answer.description === "string" && { description: withoutTokens(answer.description.slice(0, 200)) }),
    ...(typeof retryAfter === "number" && { parameters: { retry_after: retryAfter } }),
  };
}

/**
 * The factory's bot: the Bot API calls it makes, with its token held here
 * and handed only to the transport.
 */
export class TelegramBot {
  readonly #api: TelegramBotApi;
  readonly #token: string;

  constructor(api: TelegramBotApi, token: string) {
    this.#api = api;
    this.#token = token;
  }

  call<T>(method: TelegramMethod, params?: Readonly<Record<string, unknown>>, options?: { signal?: AbortSignal; timeoutMs?: number }) {
    return this.#api.call<T>(this.#token, method, params, options);
  }

  /** Sends plain text (no parse mode, so nothing in it is read as formatting), with buttons if given; the message's id, or why not. */
  async sendMessage(chatId: string | number, text: string, keyboard?: TelegramKeyboard): Promise<TelegramResult<TelegramMessage>> {
    return this.call<TelegramMessage>("sendMessage", { chat_id: chatId, text: fitted(text), ...(keyboard !== undefined && { reply_markup: keyboard }) });
  }

  /** Rewrites one of the bot's messages; without a keyboard its buttons go. */
  async editMessageText(chatId: string | number, messageId: number, text: string, keyboard?: TelegramKeyboard): Promise<TelegramResult<unknown>> {
    return this.call("editMessageText", { chat_id: chatId, message_id: messageId, text: fitted(text), ...(keyboard !== undefined && { reply_markup: keyboard }) });
  }

  /** Ends the button's progress bar, with a short notice if given (at most 200 characters). */
  async answerCallbackQuery(callbackQueryId: string, text?: string): Promise<TelegramResult<unknown>> {
    return this.call("answerCallbackQuery", { callback_query_id: callbackQueryId, ...(text !== undefined && { text: text.slice(0, 200) }) });
  }

  /** Where to download a file from, or why not (a file over 20 MB is `file is too big`). */
  async getFile(fileId: string): Promise<TelegramResult<TelegramFile>> {
    return this.call<TelegramFile>("getFile", { file_id: fileId });
  }

  /** A file's bytes, from the path `getFile` gave. */
  download(filePath: string): Promise<Uint8Array> {
    return this.#api.download(this.#token, filePath);
  }
}

/** Telegram takes 1-4096 characters of text in a message. */
export const MAX_MESSAGE_LENGTH = 4096;

function fitted(text: string): string {
  const characters = [...text];
  if (characters.length <= MAX_MESSAGE_LENGTH) return text === "" ? "…" : text;
  return `${characters.slice(0, MAX_MESSAGE_LENGTH - 1).join("")}…`;
}

/** A download's bytes, refused once it declares or reaches more than 20 MB, so an odd answer can't fill the memory. */
async function capped(response: Response): Promise<Uint8Array> {
  const tooBig = () => new Error("The file is over 20 MB.");
  if (Number(response.headers.get("content-length") ?? 0) > TELEGRAM_DOWNLOAD_MAX_BYTES) {
    await response.body?.cancel();
    throw tooBig();
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  const reader = response.body?.getReader();
  for (let read = await reader?.read(); read !== undefined && !read.done; read = await reader!.read()) {
    length += read.value.length;
    if (length > TELEGRAM_DOWNLOAD_MAX_BYTES) {
      await reader!.cancel();
      throw tooBig();
    }
    chunks.push(read.value);
  }
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}
