import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import {
  errorText,
  isTelegramUserId,
  TELEGRAM_PAIRING_MINUTES,
  type ConnectionChangeReason,
  type ConnectionSecrets,
  type ConnectionState,
  type Foreman,
  type TelegramConnectionDetails,
} from "@software-factory/foreman";
import { checkTelegramToken, startTelegramBot, withoutTokens, type TelegramBotApi, type TelegramBotHandle } from "@software-factory/telegram";
import { recordConnection, serialQueue } from "./connection-changes";

export interface TelegramConnectorOptions {
  readonly foreman: Foreman;
  readonly secrets: ConnectionSecrets;
  /** Telegram's Bot API (or the fake Telegram). */
  readonly api: TelegramBotApi;
  /** Whether the env file sets the bot's token (`TELEGRAM_BOT_TOKEN`): it wins, so the page can't change it. */
  fromEnv(): boolean;
  readonly now: () => Date;
  /** True on the fake Telegram, for the card. */
  readonly fake?: boolean;
  /** One line per trouble, never a token or a pairing code. */
  readonly log?: ((line: string) => void) | undefined;
  /** How long one long poll waits, in seconds. */
  readonly pollSeconds?: number;
}

export type TelegramCheckAnswer = { readonly ok: true; readonly bot: string; readonly name: string } | { readonly ok: false; readonly token: string };

export type TelegramConnectAnswer = { readonly ok: true } | { readonly ok: false; readonly token?: string; readonly error?: string };

export type TelegramDisconnectAnswer = { readonly ok: true } | { readonly ok: false; readonly error: string };

export type TelegramPairingAnswer =
  | { readonly ok: true; readonly code: string; readonly expiresAt: string }
  | { readonly ok: false; readonly status: 409; readonly error: string };

/** Why the page can't change Telegram while the env file sets it. */
export const TELEGRAM_SET_IN_ENV =
  "The env file sets Telegram's bot token (TELEGRAM_BOT_TOKEN), which wins over this page. Change it there and restart the factory, or remove it to manage Telegram here.";

/** Wrong guesses a pairing code survives. */
const PAIRING_TRIES = 5;

/** Letters and digits that can't be mistaken for each other (no 0/O, 1/I/L). */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** A code to show: eight random characters (about 40 bits) as XXXX-XXXX. */
function newCode(): string {
  const characters = Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]);
  return `${characters.slice(0, 4).join("")}-${characters.slice(4).join("")}`;
}

/** The code as the bot passes it on: no dash, upper case. */
function normalized(code: string): string {
  return code.replace(/[\s-]/g, "").toUpperCase();
}

/** Compares two codes in constant time, whatever their lengths. */
function sameCode(a: string, b: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
}

/**
 * Connects and disconnects the Telegram bot while the server runs (README
 * "Telegram"): checks the token with `getMe`, stores it as a connection
 * secret, starts or stops long polling, pairs the owner with a one-time
 * code, and tells the Foreman Telegram's state. One change at a time. No
 * token or code goes into an answer's log line, an event or the checkpoint;
 * the code goes only to the owner's browser, which asked for it.
 */
export function createTelegramConnector(options: TelegramConnectorOptions) {
  const { foreman, secrets, api } = options;
  const log = options.log ?? ((line: string) => console.error(line));
  const inTurn = serialQueue();
  let running: TelegramBotHandle | undefined;
  let bot: string | undefined;
  let owner: string | undefined;
  let pairing: { code: string; expiresAt: number; triesLeft: number } | undefined;
  /** Bumped on every connect and disconnect, so a pairing that finishes after one doesn't land on the wrong bot. */
  let generation = 0;

  function details(): TelegramConnectionDetails {
    return { ...(bot !== undefined && { bot }), ...(owner !== undefined && { owner }), ...(options.fake && bot !== undefined && { fake: true }) };
  }

  /** The card's state as it is now: connected (or from the env file), with the bot and owner. */
  async function report(reason: ConnectionChangeReason, state: ConnectionState, problem?: string): Promise<void> {
    const shown = details();
    await recordConnection(
      foreman,
      {
        name: "telegram",
        state,
        ...(Object.keys(shown).length > 0 && { details: shown }),
        ...(state === "from-env" && { envVariables: ["TELEGRAM_BOT_TOKEN"] }),
        ...(problem !== undefined && { problem }),
      },
      reason,
    );
  }

  function runningState(): ConnectionState {
    return options.fromEnv() ? "from-env" : "connected";
  }

  async function stop(): Promise<void> {
    const handle = running;
    running = undefined;
    pairing = undefined;
    generation += 1;
    try {
      await handle?.stop();
    } catch (error) {
      log(`The Telegram bot didn't stop cleanly: ${withoutTokens(errorText(error))}`);
    }
  }

  /** Tries a pairing code for a Telegram user; true if it made them the owner. Wrong, expired and used codes are refused alike. */
  async function redeem(code: string, userId: string): Promise<boolean> {
    const open = pairing;
    if (open === undefined || !isTelegramUserId(userId)) return false;
    if (options.now().getTime() > open.expiresAt) {
      pairing = undefined;
      return false;
    }
    if (!sameCode(normalized(code), open.code)) {
      open.triesLeft -= 1;
      if (open.triesLeft <= 0 && pairing === open) pairing = undefined;
      return false;
    }
    // Works once.
    pairing = undefined;
    const pairedOn = generation;
    try {
      await secrets.write("telegram-owner-user-id", userId);
    } catch (error) {
      log(`Couldn't keep Telegram's owner: ${errorText(error)}`);
      return false;
    }
    if (pairedOn !== generation) return false;
    owner = userId;
    await report("changed", runningState());
    return true;
  }

  function start(token: string): TelegramBotHandle {
    const startedOn = generation;
    return startTelegramBot({
      foreman,
      api,
      token,
      owner: () => owner,
      pair: redeem,
      log,
      ...(options.pollSeconds !== undefined && { pollSeconds: options.pollSeconds }),
      onRefused: (problem) => {
        void inTurn(async () => {
          if (startedOn !== generation) return;
          await stop();
          await report("refused", options.fromEnv() ? "from-env" : "needs-attention", problem);
        });
      },
    });
  }

  async function readOwner(): Promise<void> {
    try {
      const stored = await secrets.read("telegram-owner-user-id");
      owner = isTelegramUserId(stored) ? stored : undefined;
    } catch (error) {
      owner = undefined;
      log(`Couldn't read Telegram's owner, so the bot takes requests from no one until it is paired again: ${errorText(error)}`);
    }
  }

  async function check(token: string): Promise<TelegramCheckAnswer> {
    const checked = await checkTelegramToken(api, token);
    return checked.ok ? { ok: true, bot: checked.bot, name: checked.name } : checked;
  }

  return {
    check,

    /** Checks the token again, starts long polling on it, then stores it. */
    connect(pasted: string): Promise<TelegramConnectAnswer> {
      return inTurn(async () => {
        if (options.fromEnv()) return { ok: false, error: TELEGRAM_SET_IN_ENV };
        const token = pasted.trim();
        const checked = await checkTelegramToken(api, token);
        if (!checked.ok) return checked;
        await stop();
        await readOwner();
        bot = checked.bot;
        running = start(token);
        try {
          await secrets.write("telegram-bot", token);
        } catch (error) {
          await stop();
          // The Keychain adapter's errors name the secret and say why, never a value.
          const problem = `Couldn't save Telegram's bot token: ${errorText(error)}`;
          await report("changed", "needs-attention", problem);
          return { ok: false, error: problem };
        }
        await report("connected", "connected");
        return { ok: true };
      });
    },

    /** Stops long polling, deletes the bot's token and forgets the owner. */
    disconnect(): Promise<TelegramDisconnectAnswer> {
      return inTurn(async () => {
        if (options.fromEnv()) return { ok: false, error: TELEGRAM_SET_IN_ENV };
        await stop();
        bot = undefined;
        owner = undefined;
        try {
          for (const name of ["telegram-bot", "telegram-owner-user-id"] as const) await secrets.delete(name);
        } catch (error) {
          const problem = `Telegram is off, but its token couldn't be deleted: ${errorText(error)}`;
          await report("disconnected", "needs-attention", problem);
          return { ok: false, error: problem };
        }
        await report("disconnected", "not-connected");
        return { ok: true };
      });
    },

    /**
     * Starts the bot at server start, on the token the env file or the
     * Keychain holds, with the owner the Keychain holds (kept there even when
     * the env file sets the token). It asks Telegram who the bot is, for the card.
     */
    attach(token: string): Promise<{ details?: TelegramConnectionDetails; problem?: string }> {
      return inTurn(async () => {
        await readOwner();
        const checked = await checkTelegramToken(api, token);
        if (!checked.ok) {
          return { problem: `Telegram refused the bot token: ${checked.token}` };
        }
        bot = checked.bot;
        running = start(token.trim());
        return { details: details() };
      });
    },

    /** A new one-time pairing code, replacing any earlier one: it works once, for 10 minutes. */
    async startPairing(): Promise<TelegramPairingAnswer> {
      if (running === undefined) return { ok: false, status: 409, error: "Connect Telegram first." };
      const code = newCode();
      const expiresAt = options.now().getTime() + TELEGRAM_PAIRING_MINUTES * 60_000;
      pairing = { code: normalized(code), expiresAt, triesLeft: PAIRING_TRIES };
      return { ok: true, code, expiresAt: new Date(expiresAt).toISOString() };
    },

    /** The paired owner's Telegram user id, if any. */
    owner(): string | undefined {
      return owner;
    },

    /** Whether the bot is polling. */
    connected(): boolean {
      return running !== undefined;
    },

    /** Stops polling without changing anything stored, as the server shuts down (and between tests). */
    shutdown(): Promise<void> {
      return inTurn(stop);
    },
  };
}

export type TelegramConnector = ReturnType<typeof createTelegramConnector>;
