import { MAX_MESSAGE_LENGTH } from "./bot-api.ts";

// Shortening what the bot sends so a whole list or answer fits one Telegram
// message (at most 4096 characters), rather than letting the Bot API client
// cut the end off it.

/** Its characters (code points), as Telegram counts them. */
export function characters(text: string): number {
  return [...text].length;
}

/** `text`, or as much of it as fits in `max` characters with "…" at the end. */
export function ellipsized(text: string, max: number): string {
  const all = [...text];
  if (all.length <= max) return text;
  return `${all.slice(0, Math.max(0, max - 1)).join("")}…`;
}

/** The characters each of `count` list lines may have when they share one message with `around` characters of heading and footer lines (each line with its newline). */
export function lineRoom(count: number, around: number): number {
  return Math.floor((MAX_MESSAGE_LENGTH - around) / Math.max(1, count)) - 1;
}
