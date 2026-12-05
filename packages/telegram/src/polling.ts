import { TelegramUnreachable, withoutTokens, type TelegramBot, type TelegramUpdate } from "./bot-api.ts";

export interface TelegramPollingOptions {
  readonly bot: TelegramBot;
  /** Handles one update; updates are handled one at a time, in order. */
  onUpdate(update: TelegramUpdate): Promise<void>;
  /** Telegram refused the token (revoked, or never a bot's): polling has stopped. */
  onRefused?(problem: string): void;
  /**
   * Another program kept polling with this bot's token (`true`, after
   * CONFLICTS_BEFORE_WARNING refusals in a row, with the problem to show), or
   * the factory's poll works again (`false`). Polling goes on either way.
   */
  onConflict?(problem: string | undefined): void;
  /** One line per trouble, never a token or an address. */
  log?(line: string): void;
  /** How long one poll waits for updates, in seconds. */
  readonly timeoutSeconds?: number;
  /** Waits between failed polls; stops waiting when the signal aborts. */
  wait?(ms: number, signal: AbortSignal): Promise<void>;
}

export interface TelegramPolling {
  /** Stops polling: the poll in flight is cut off, and no update is handled after this resolves. */
  stop(): Promise<void>;
}

/** The updates the bot asks for: messages and button presses. Channel posts, edits and the rest never arrive. */
export const ALLOWED_UPDATES = ["message", "callback_query"] as const;

/** 409s in a row (about half a minute of them, with the waits) before the card says another program uses the token. */
export const CONFLICTS_BEFORE_WARNING = 3;

/** What the card says while another program keeps reading this bot's messages. */
export const TELEGRAM_TOKEN_IN_USE =
  "Another program is reading this bot's messages with the same token, so the factory may miss some. Stop it, or in Telegram send /revoke to @BotFather and connect the new token here.";

/** Telegram's word for a token it doesn't know or has revoked. */
export const TELEGRAM_REFUSED_TOKEN = "Telegram refused the bot token: it was revoked, or isn't a bot's. Make a new one with @BotFather and connect Telegram again.";

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((done) => {
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      done();
    }
  });
}

/**
 * Long polling (`getUpdates`), never a webhook, so the factory needs no
 * public address. Each poll waits up to `timeoutSeconds` for updates and
 * passes the next offset, which confirms what was handled. On trouble it
 * waits (as long as Telegram's `retry_after` asks, else longer each time, up
 * to a minute) and tries again; on a refused token it stops and says so.
 */
export function startTelegramPolling({
  bot,
  onUpdate,
  onRefused,
  onConflict,
  log = (line) => console.error(line),
  timeoutSeconds = 25,
  wait = sleep,
}: TelegramPollingOptions): TelegramPolling {
  const controller = new AbortController();
  const { signal } = controller;
  let offset: number | undefined;
  let failures = 0;
  let conflicts = 0;

  const backoff = (retryAfterSeconds?: number) =>
    retryAfterSeconds !== undefined ? retryAfterSeconds * 1000 : Math.min(60_000, 1000 * 2 ** Math.min(failures, 6));

  const running = (async () => {
    while (!signal.aborted) {
      let result;
      try {
        result = await bot.call<TelegramUpdate[]>(
          "getUpdates",
          { timeout: timeoutSeconds, allowed_updates: ALLOWED_UPDATES, ...(offset !== undefined && { offset }) },
          { signal, timeoutMs: (timeoutSeconds + 15) * 1000 },
        );
      } catch (error) {
        if (signal.aborted) break;
        failures += 1;
        log(`Telegram long polling failed: ${error instanceof TelegramUnreachable ? error.message : "an unexpected error"}`);
        await wait(backoff(), signal);
        continue;
      }
      if (signal.aborted) break;
      if (!result.ok) {
        if (result.error_code === 401 || result.error_code === 404) {
          log(TELEGRAM_REFUSED_TOKEN);
          onRefused?.(TELEGRAM_REFUSED_TOKEN);
          break;
        }
        failures += 1;
        const why = `Telegram refused long polling (${result.error_code ?? "no code"}): ${withoutTokens(result.description ?? "no reason given")}`;
        if (result.error_code === 409) {
          // Another program polls this bot (or an old factory was still running): Telegram serves one poll at a time.
          conflicts += 1;
          log(`${why}. Another program is polling this bot with the same token, or an old factory was still running; if this repeats, revoke the token with @BotFather.`);
          if (conflicts === CONFLICTS_BEFORE_WARNING) onConflict?.(TELEGRAM_TOKEN_IN_USE);
        } else {
          log(why);
        }
        await wait(backoff(result.parameters?.retry_after), signal);
        continue;
      }
      failures = 0;
      if (conflicts >= CONFLICTS_BEFORE_WARNING) onConflict?.(undefined);
      conflicts = 0;
      for (const update of Array.isArray(result.result) ? result.result : []) {
        if (signal.aborted) break;
        if (typeof update?.update_id !== "number") continue;
        // Confirmed by the next poll even if handling it fails, so one bad update can't stall the bot.
        offset = Math.max(offset ?? 0, update.update_id + 1);
        try {
          await onUpdate(update);
        } catch (error) {
          log(`The Telegram bot couldn't handle an update: ${withoutTokens(error instanceof Error ? error.message : String(error))}`);
        }
      }
    }
  })();

  return {
    async stop() {
      controller.abort();
      await running;
    },
  };
}
