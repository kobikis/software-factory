import type { ConnectionSecrets, Foreman } from "@software-factory/foreman";
import { telegramBotApi } from "@software-factory/telegram";
import { FakeTelegram } from "@software-factory/telegram/fakes";
import type { TelegramStateFacts } from "./connections";
import { createTelegramConnector, type TelegramConnector } from "./telegram-connector";

// The Telegram bot attaches to the same in-process Foreman as the UI and
// Slack (ADR-0008). Kept on globalThis, like the Foreman, so there is one per process.
const holder = globalThis as typeof globalThis & {
  __softwareFactoryTelegram?: { readonly connector: TelegramConnector; readonly fake?: FakeTelegram };
};

/**
 * `FACTORY_FAKE_TELEGRAM=1` (end-to-end tests): Telegram's Bot API is the
 * fake Telegram, in this process, so the bot is connected and paired from
 * the Connections page with the fake's token, and nothing reaches Telegram.
 */
function fakeTelegram(): boolean {
  return process.env.FACTORY_FAKE_TELEGRAM === "1";
}

/**
 * Where the owner opens the UI, for the link in an Order-blocked notice:
 * `FACTORY_UI_URL` (the tailnet address a phone can open), else this Mac's
 * own address on `FACTORY_PORT`.
 */
export function telegramUiUrl(env: Readonly<Record<string, string | undefined>>): string {
  return env.FACTORY_UI_URL?.trim() || `http://localhost:${env.FACTORY_PORT?.trim() || "3000"}`;
}

/** Whether the env file sets Telegram's token: it wins over the Connections page. */
function telegramFromEnv(): boolean {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim());
}

/**
 * Sets up the Telegram bot at start (README "Telegram"): connecting,
 * disconnecting and pairing it from the Connections page, and, when `env`
 * (the env file's values, with the Keychain's filled in) holds a token,
 * starting long polling on it.
 */
export async function attachTelegram(foreman: Foreman, env: Readonly<Record<string, string | undefined>>, { secrets }: { secrets: ConnectionSecrets }): Promise<TelegramStateFacts> {
  if (holder.__softwareFactoryTelegram) return {};
  const fake = fakeTelegram() ? new FakeTelegram() : undefined;
  const connector = createTelegramConnector({
    foreman,
    secrets,
    api: fake ?? telegramBotApi(),
    fromEnv: telegramFromEnv,
    now: () => new Date(),
    fake: fake !== undefined,
    uiUrl: telegramUiUrl(env),
  });
  holder.__softwareFactoryTelegram = { connector, ...(fake !== undefined && { fake }) };
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return {};
  return connector.attach(token);
}

/** Connects, disconnects and pairs Telegram from the Connections page; undefined before the server has started. */
export function getTelegramConnector(): TelegramConnector | undefined {
  return holder.__softwareFactoryTelegram?.connector;
}

/** The fake Telegram, when the server runs with `FACTORY_FAKE_TELEGRAM=1`. */
export function getFakeTelegram(): FakeTelegram | undefined {
  return holder.__softwareFactoryTelegram?.fake;
}
