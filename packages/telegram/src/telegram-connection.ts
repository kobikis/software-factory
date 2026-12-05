import { isTelegramBotToken, isTelegramUsername } from "@software-factory/foreman";
import { TelegramUnreachable, withoutTokens, type TelegramBotApi } from "./bot-api.ts";

/** Who a bot token belongs to, or why it won't do, in words. */
export type TelegramTokenCheck =
  | { readonly ok: true; readonly bot: string; readonly botId: number; readonly name: string }
  | { readonly ok: false; readonly tokenProblem: string };

const WHERE = "In Telegram, open @BotFather, send /newbot (or /token for a bot you have), and copy the token it gives you.";

/**
 * Checks a bot token with Telegram's `getMe` ("a simple method for testing
 * your bot's authentication token") before it is saved: who the bot is, or
 * why the token won't do. The answer never repeats the token.
 */
export async function checkTelegramToken(api: TelegramBotApi, pasted: string): Promise<TelegramTokenCheck> {
  const token = pasted.trim();
  if (token === "") return { ok: false, tokenProblem: `Paste the bot token. ${WHERE}` };
  if (!isTelegramBotToken(token)) {
    return { ok: false, tokenProblem: `That isn't a bot token: one looks like 123456789:AAE… (digits, a colon, then letters). ${WHERE}` };
  }
  let result;
  try {
    result = await api.call<Record<string, unknown>>(token, "getMe");
  } catch (error) {
    return { ok: false, tokenProblem: error instanceof TelegramUnreachable ? `${error.message} Check this machine's connection and try again.` : "Couldn't reach Telegram. Try again." };
  }
  if (!result.ok) {
    if (result.error_code === 401 || result.error_code === 404) {
      return { ok: false, tokenProblem: `Telegram doesn't recognise this token: it was revoked, or mistyped. ${WHERE}` };
    }
    if (result.error_code === 429) return { ok: false, tokenProblem: "Telegram is limiting requests right now. Wait a minute and try again." };
    return { ok: false, tokenProblem: `Telegram refused the check (${withoutTokens(result.description ?? String(result.error_code ?? "no reason given"))}). Try again.` };
  }
  const me = result.result;
  const username = me?.username;
  if (me?.is_bot !== true || typeof me.id !== "number" || !isTelegramUsername(username)) {
    return { ok: false, tokenProblem: "Telegram says this token isn't a bot's. Make a bot with @BotFather and use its token." };
  }
  return { ok: true, bot: username, botId: me.id, name: typeof me.first_name === "string" ? me.first_name.slice(0, 64) : username };
}
