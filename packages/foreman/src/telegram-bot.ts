/**
 * What every Surface knows about the factory's Telegram bot (README
 * "Telegram"): how a bot token and a Telegram user id look, where the owner
 * makes a bot, and the words the Telegram card says before Connect.
 */

/** @BotFather, where the owner makes the bot and gets its token. */
export const TELEGRAM_BOTFATHER_URL = "https://t.me/BotFather";

/** Telegram's guide to making a bot with @BotFather. */
export const TELEGRAM_BOT_GUIDE_URL = "https://core.telegram.org/bots/features#botfather";

/** How long a pairing code works, once. */
export const TELEGRAM_PAIRING_MINUTES = 10;

/**
 * A bot token as @BotFather hands it out: the bot's id, a colon, then 35 or
 * so letters, digits, `_` and `-`. Only a value of this shape is ever put
 * into a Bot API address.
 */
const BOT_TOKEN = /^\d{5,20}:[A-Za-z0-9_-]{30,80}$/;

/** A Telegram bot token's shape anywhere in a text, for scans that keep tokens out of what Surfaces show. */
export const TELEGRAM_TOKEN_PATTERN = /\b\d{5,20}:[A-Za-z0-9_-]{30,80}/;

export function isTelegramBotToken(value: unknown): value is string {
  return typeof value === "string" && BOT_TOKEN.test(value);
}

/** A Telegram user id: a positive whole number, kept as text. */
export function isTelegramUserId(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d{0,19}$/.test(value);
}

/** A Telegram username, without the `@`: 5 to 32 letters, digits and `_`. */
export function isTelegramUsername(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(value);
}

/**
 * What the Telegram card says before Connect, plainly: Telegram's servers
 * see the chat, and the digest sent there is a summary.
 */
export const TELEGRAM_PRIVACY_NOTE =
  "Telegram bot chats are not end-to-end encrypted: Telegram's servers see everything you and the Assistant say there. The morning digest sent to Telegram is a summary (senders and subjects); full mail contents are never quoted.";

/** What the owner sends the bot to pair, e.g. "/pair K7QX-M2PD". */
export function telegramPairCommand(code: string): string {
  return `/pair ${code}`;
}
