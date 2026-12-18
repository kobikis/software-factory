/** The longest a to-do's text may be, in characters. */
export const TODO_TEXT_LIMIT = 200;
/** The most to-dos one answer adds; the rest are dropped. */
export const TODOS_PER_ANSWER = 10;

/** A to-do the Assistant wrote in its answer, as the factory read it. */
export interface TodoLine {
  readonly text: string;
  /** `YYYY-MM-DD`. */
  readonly due?: string;
}

/** Any `<todo …>…</todo>`: every one is taken out of the answer, read or not. */
const TAG = /<todo\b([^>]*)>([\s\S]*?)<\/todo>/gi;
/** The only attribute a to-do may have: a due date, exactly. */
const ATTRIBUTES = /^\s*(?:due="(\d{4}-\d{2}-\d{2})"\s*)?$/i;
/** Where a tag was, while the lines it leaves empty are found. */
const CUT = "\u0000";

/** Whether `YYYY-MM-DD` is a real calendar day. */
export function isCalendarDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

/** The text on one line, whitespace collapsed, cut at the limit with "…". */
export function todoText(raw: string): string {
  const line = raw.replace(/\s+/g, " ").trim();
  const characters = [...line];
  return characters.length <= TODO_TEXT_LIMIT ? line : `${characters.slice(0, TODO_TEXT_LIMIT - 1).join("")}…`;
}

/**
 * Takes the to-dos out of the Assistant's answer (spec #263):
 * `<todo due="YYYY-MM-DD">text</todo>`, the due date optional. What the
 * model writes crosses a trust boundary (ADR-0004), so it is read strictly:
 * a tag with any other attribute, a date that isn't a calendar day or no
 * text is dropped; text goes on one line, cut at 200 characters; only the
 * first 10 count. Every tag leaves the answer, read or not, and a line left
 * empty by one goes too.
 */
export function parseTodoLines(answer: string): { readonly answer: string; readonly todos: readonly TodoLine[] } {
  const todos: TodoLine[] = [];
  for (const [, attributes, raw] of answer.matchAll(TAG)) {
    const due = ATTRIBUTES.exec(attributes!);
    const text = todoText(raw!);
    if (due === null || text === "" || (due[1] !== undefined && !isCalendarDate(due[1]))) continue;
    if (todos.length < TODOS_PER_ANSWER) todos.push({ text, ...(due[1] !== undefined && { due: due[1] }) });
  }
  const marked = answer.replace(TAG, CUT);
  if (marked === answer) return { answer, todos };
  const lines = marked.split("\n").flatMap((line) => {
    if (!line.includes(CUT)) return [line];
    const left = line.replaceAll(CUT, "");
    return left.trim() === "" ? [] : [left];
  });
  return { answer: lines.join("\n").replace(/\n{3,}/g, "\n\n").trim(), todos };
}

/** Days of the week by `getUTCDay()`, each with the short names the owner may use. */
const WEEKDAY_WORDS: readonly (readonly string[])[] = [
  ["sunday", "sun"],
  ["monday", "mon"],
  ["tuesday", "tue", "tues"],
  ["wednesday", "wed"],
  ["thursday", "thu", "thur", "thurs"],
  ["friday", "fri"],
  ["saturday", "sat"],
];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"] as const;
const WEEKDAY = WEEKDAY_WORDS.flat().join("|");
/** Short names that are words too ("in the sun"): a day only after "on", "by" or "due". */
const ALSO_WORDS = ["sun", "sat", "wed"];
const BARE_WEEKDAY = WEEKDAY_WORDS.flat().filter((word) => !ALSO_WORDS.includes(word)).join("|");
const MONTH = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const DAY_OF_MONTH = "(\\d{1,2})(?:st|nd|rd|th)?";
/** A day and month, either way round: "25 dec", "dec 25th". */
const DAY_AND_MONTH = new RegExp(`^(?:${DAY_OF_MONTH}\\s+(${MONTH})|(${MONTH})\\s+${DAY_OF_MONTH})$`, "i");
/**
 * The day words a `todo` may end with, after at least one other word: today,
 * tomorrow, a weekday or next week (each optionally after "on", "by" or
 * "due"; "sun", "sat" and "wed" only after one), or "due" and a date
 * ("2026-12-25", "25 dec", "dec 25").
 */
const TRAILING_DAY = new RegExp(
  `^(.*?\\S)\\s+(?:(?:on|by|due)\\s+(today|tomorrow|${WEEKDAY}|next\\s+week)|(today|tomorrow|${BARE_WEEKDAY}|next\\s+week)|due\\s+(\\d{4}-\\d{2}-\\d{2}|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MONTH})|(?:${MONTH})\\s+\\d{1,2}(?:st|nd|rd|th)?))\\s*\\.?$`,
  "is",
);
const DAY_MS = 24 * 3_600_000;

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * The day that a to-do's day words name, from `today` (`YYYY-MM-DD` in the
 * owner's time zone), as `YYYY-MM-DD` (#270): "today", "tomorrow", a weekday
 * ("friday", "fri": the next one after today, so today's own is a week on),
 * "next week" (the Monday after today, as Snooze means it), a day and month
 * ("25 dec", "dec 25": this year's, or next year's once it has passed) or a
 * date. Undefined for anything else, or a date that isn't a calendar day.
 */
export function dueDay(words: string, today: string): string | undefined {
  const said = words.replace(/\s+/g, " ").trim().toLowerCase();
  if (isCalendarDate(said)) return said;
  if (said === "today") return today;
  if (said === "tomorrow") return addDays(today, 1);
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  if (said === "next week") return addDays(today, ((8 - weekday) % 7) || 7);
  const named = WEEKDAY_WORDS.findIndex((names) => names.includes(said));
  if (named >= 0) return addDays(today, ((named - weekday + 7) % 7) || 7);
  const date = DAY_AND_MONTH.exec(said);
  if (date === null) return undefined;
  const month = MONTHS.findIndex((name) => (date[2] ?? date[3])!.startsWith(name)) + 1;
  const day = Number(date[1] ?? date[4]);
  const on = (year: number) => `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const thisYear = on(Number(today.slice(0, 4)));
  const due = thisYear >= today ? thisYear : on(Number(today.slice(0, 4)) + 1);
  return isCalendarDate(due) ? due : undefined;
}

/**
 * The owner's `todo <text>` in chat (any Surface): the words after `todo`,
 * with day words at the end taken as when it's due (#270): "today",
 * "tomorrow", a weekday, "next week" (each may follow "on", "by" or "due";
 * "sun", "sat" and "wed" must, being words too), or "due" and a date
 * ("due 2026-12-25", "due 25 dec"). Only when a word is left before them, so
 * `todo friday` is the to-do "friday". `due` is those words, lower case, for
 * the Foreman to read as a day in the owner's time zone (`dueDay`).
 * Undefined when the message isn't one. `todos` (the list) isn't one.
 */
export function todoWords(message: string): { readonly text: string; readonly due?: string } | undefined {
  const match = /^\s*\/?todo(?:@\w+)?(?:[\s:,-]+([\s\S]*))?$/i.exec(message);
  if (match === null) return undefined;
  const words = (match[1] ?? "").trim();
  const when = TRAILING_DAY.exec(words);
  // "todo by friday" leaves no words of its own before the day.
  if (when === null || /^(?:on|by|due)$/i.test(when[1]!)) return { text: words };
  const due = (when[2] ?? when[3] ?? when[4]!).replace(/\s+/g, " ").replace(/(\d)(?:st|nd|rd|th)\b/i, "$1").toLowerCase();
  return { text: when[1]!.trim(), due };
}

/** The owner's `todos` (or `/todos`, `todo list`): list the open to-dos. */
export function isTodoList(message: string): boolean {
  return /^\s*\/?(?:todos|todo\s+list|to-dos|list\s+todos)(?:@\w+)?\s*\??\s*$/i.test(message);
}
