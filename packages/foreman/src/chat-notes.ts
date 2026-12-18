/** The longest title a note saved from chat gets. */
export const CHAT_NOTE_TITLE_MAX_LENGTH = 80;
const NOTE = /^note(?:\s|$)/i;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/**
 * The Assistant note a chat message saves (spec #231), or undefined when it
 * isn't one: its trimmed text starts with the word `note`. The body is all of
 * the text after it; the title its first non-empty line, cut at 80
 * characters, or with no text `Note from Telegram, 16 Dec 2026 14:05` (the
 * Surface's name, and `now` on the Mac's own clock). Telegram and Slack share it.
 */
export function parseChatNote(text: string, surface: "Telegram" | "Slack", now: Date): { readonly title: string; readonly body: string } | undefined {
  const trimmed = text.trim();
  if (!NOTE.test(trimmed)) return undefined;
  const body = trimmed.slice("note".length).trim();
  const line = body.split("\n").map((candidate) => candidate.trim()).find((candidate) => candidate !== "");
  const title = line === undefined ? `Note from ${surface}, ${stamp(now)}` : [...line].slice(0, CHAT_NOTE_TITLE_MAX_LENGTH).join("");
  return { title, body };
}

/** `D Mon YYYY HH:MM` in local time. */
function stamp(now: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${now.getDate()} ${MONTHS[now.getMonth()]} ${now.getFullYear()} ${two(now.getHours())}:${two(now.getMinutes())}`;
}
