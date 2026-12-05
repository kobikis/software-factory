import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { TELEGRAM_PAIRING_MINUTES } from "@software-factory/foreman";

/** How long a one-time code works: the number the Telegram card and bot say (foreman's TELEGRAM_PAIRING_MINUTES). */
export const ONE_TIME_CODE_MINUTES = TELEGRAM_PAIRING_MINUTES;

/** Wrong tries, from anyone, that void a code. */
export const ONE_TIME_CODE_WRONG_TRIES = 5;

/** How a kind of code looks: how a new one is made, and how a typed one is read before it is compared. */
export interface OneTimeCodeFormat {
  generate(): string;
  normalize(typed: string): string;
}

/** A Slack claim's code: six random digits. */
export const SIX_DIGITS: OneTimeCodeFormat = {
  generate: () => String(randomInt(0, 1_000_000)).padStart(6, "0"),
  normalize: (typed) => typed.trim(),
};

/** Letters and digits that can't be mistaken for each other (no 0/O, 1/I/L). */
const PAIRING_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** A Telegram pairing code: eight random characters (about 40 bits) shown as XXXX-XXXX, taken with any spaces, dashes or case. */
export const PAIRING_CODE: OneTimeCodeFormat = {
  generate() {
    const characters = Array.from({ length: 8 }, () => PAIRING_ALPHABET[randomInt(PAIRING_ALPHABET.length)]);
    return `${characters.slice(0, 4).join("")}-${characters.slice(4).join("")}`;
  },
  normalize: (typed) => typed.replace(/[\s-]/g, "").toUpperCase(),
};

/**
 * How trying a code went, for the factory's own log and the card (never for
 * the person who typed it, who is told the same thing whatever the reason):
 * `none` when no code is open (never started, used, cancelled or voided),
 * `expired`, `wrong` (with the tries left before the code is voided), or
 * `voided` when this wrong try was the last one allowed.
 */
export type CodeAttempt =
  | { readonly ok: true }
  | { readonly ok: false; readonly why: "none" | "expired" | "voided" }
  | { readonly ok: false; readonly why: "wrong"; readonly triesLeft: number };

export interface OneTimeCodeOptions {
  readonly format: OneTimeCodeFormat;
  /** Milliseconds since the epoch; tests pass their own clock. */
  readonly now?: () => number;
  /** A new code; tests plant their own. */
  readonly newCode?: () => string;
}

/**
 * One one-time code at a time, for proving who someone is from another app:
 * the Slack card's claim and the Telegram card's pairing. The code is kept
 * only as a keyed hash (a random key per code, in this process's memory),
 * compared in constant time, and works once, for ONE_TIME_CODE_MINUTES;
 * ONE_TIME_CODE_WRONG_TRIES wrong tries void it, and a new one replaces it.
 * The caller makes codes inside its one-at-a-time queue.
 */
export function createOneTimeCode({ format, now = Date.now, newCode = format.generate }: OneTimeCodeOptions) {
  let open: { readonly key: Buffer; readonly hash: Buffer; readonly expiresAt: number; wrong: number } | undefined;
  const hashOf = (key: Buffer, typed: string) => createHmac("sha256", key).update(format.normalize(typed)).digest();

  return {
    /** A new code, replacing any earlier one: the code to show, and when it expires. */
    start(): { code: string; expiresAt: string } {
      const code = newCode();
      const key = randomBytes(32);
      const expiresAt = now() + ONE_TIME_CODE_MINUTES * 60_000;
      open = { key, hash: hashOf(key, code), expiresAt, wrong: 0 };
      return { code, expiresAt: new Date(expiresAt).toISOString() };
    },

    cancel(): void {
      open = undefined;
    },

    /** Whether a code is waiting to be used. */
    pending(): boolean {
      if (open !== undefined && now() >= open.expiresAt) open = undefined;
      return open !== undefined;
    },

    /** Tries a code: right, once, for the open code; a wrong one counts against it. Says why it was refused. */
    attempt(typed: string): CodeAttempt {
      const current = open;
      if (current === undefined) return { ok: false, why: "none" };
      if (now() >= current.expiresAt) {
        open = undefined;
        return { ok: false, why: "expired" };
      }
      if (timingSafeEqual(hashOf(current.key, String(typed)), current.hash)) {
        open = undefined;
        return { ok: true };
      }
      current.wrong += 1;
      if (current.wrong < ONE_TIME_CODE_WRONG_TRIES) return { ok: false, why: "wrong", triesLeft: ONE_TIME_CODE_WRONG_TRIES - current.wrong };
      if (open === current) open = undefined;
      return { ok: false, why: "voided" };
    },

    /** True, once, for the open code; a wrong one counts against it, and an expired or used one is refused alike. */
    redeem(typed: string): boolean {
      return this.attempt(typed).ok;
    },
  };
}

export type OneTimeCode = ReturnType<typeof createOneTimeCode>;
