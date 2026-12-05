import { WEEKDAYS, type Weekday } from "./coding-hours.ts";

/**
 * When a scheduled Assistant Task runs, in the owner's time zone: once, every
 * day, on weekdays, weekly on given days, or monthly on a date. Times are
 * "08:00", 24-hour. Plain values with no Node built-ins, so a Surface can use
 * them in the browser too.
 */
export type ScheduleRule =
  | { readonly kind: "once"; /** "2026-12-24", in the owner's time zone. */ readonly date: string; readonly time: string }
  | { readonly kind: "daily"; readonly time: string }
  | { readonly kind: "weekdays"; readonly time: string }
  | { readonly kind: "weekly"; readonly days: readonly Weekday[]; readonly time: string }
  | { readonly kind: "monthly"; /** 1–31; a shorter month runs on its last day. */ readonly day: number; readonly time: string };

/**
 * A free check before a scheduled run wakes the model: the Assistant counts
 * the owner's unread mail, from a sender and/or matching some words, through
 * its own connectors. None found skips the run, at no Cost.
 */
export interface ScheduleSkipCheck {
  readonly kind: "unread-mail";
  /** Part of the sender, such as an address or a name. */
  readonly from?: string;
  /** Words the mail must contain. */
  readonly matching?: string;
}

export const SCHEDULE_RULE_KINDS = ["once", "daily", "weekdays", "weekly", "monthly"] as const;

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 3_600_000;
/** Limits for what a Surface or the owner's words may set. */
export const SCHEDULE_LIMITS = { text: 4000, check: 200 } as const;

/** A rule as a Surface sent it (untrusted JSON), checked: days in week order, once each. */
export function checkScheduleRule(value: unknown): { rule: ScheduleRule } | { error: string } {
  if (typeof value !== "object" || value === null) return { error: "A schedule needs a rule saying when it runs." };
  const fields = value as Record<string, unknown>;
  const kind = SCHEDULE_RULE_KINDS.find((candidate) => candidate === fields.kind);
  if (!kind) return { error: "A schedule repeats once, every day, on weekdays, weekly or monthly." };
  const time = fields.time;
  if (typeof time !== "string" || !TIME.test(time)) return { error: "A schedule's time must look like 08:00." };
  switch (kind) {
    case "daily":
    case "weekdays":
      return { rule: { kind, time } };
    case "weekly": {
      const days = fields.days;
      if (!Array.isArray(days) || !days.every((day) => (WEEKDAYS as readonly unknown[]).includes(day))) {
        return { error: `A weekly schedule's days must be some of ${WEEKDAYS.join(", ")}.` };
      }
      if (days.length === 0) return { error: "A weekly schedule needs at least one day." };
      return { rule: { kind, days: WEEKDAYS.filter((day) => days.includes(day)), time } };
    }
    case "monthly": {
      const day = fields.day;
      if (typeof day !== "number" || !Number.isInteger(day) || day < 1 || day > 31) return { error: "A monthly schedule runs on a day from 1 to 31." };
      return { rule: { kind, day, time } };
    }
    case "once": {
      const date = fields.date;
      if (typeof date !== "string" || !isDate(date)) return { error: "A one-off schedule needs a date like 2026-12-24." };
      return { rule: { kind, date, time } };
    }
  }
}

/** A skip check as a Surface sent it (untrusted JSON), checked; undefined means none. */
export function checkSkipCheck(value: unknown): { skipIf?: ScheduleSkipCheck } | { error: string } {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || (value as { kind?: unknown }).kind !== "unread-mail") {
    return { error: "A skip check counts unread mail from a sender or matching some words." };
  }
  const { from, matching } = value as Record<string, unknown>;
  const field = (raw: unknown) => (typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "");
  const checked = { from: field(from), matching: field(matching) };
  if (from !== undefined && typeof from !== "string") return { error: "A skip check's sender must be text." };
  if (matching !== undefined && typeof matching !== "string") return { error: "A skip check's words must be text." };
  if (checked.from === "" && checked.matching === "") return {};
  if (checked.from.length > SCHEDULE_LIMITS.check || checked.matching.length > SCHEDULE_LIMITS.check) {
    return { error: `A skip check's sender and words are at most ${SCHEDULE_LIMITS.check} characters each.` };
  }
  return { skipIf: { kind: "unread-mail", ...(checked.from !== "" && { from: checked.from }), ...(checked.matching !== "" && { matching: checked.matching }) } };
}

function isDate(value: string): boolean {
  const match = DATE.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** The calendar date `at` falls on in the time zone. */
function localDate(at: Date, timeZone: string): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((candidate) => candidate.type === type)!.value);
  return { year: part("year"), month: part("month"), day: part("day") };
}

/** How far the time zone's wall clock is ahead of UTC at `at`, in ms. */
function offsetAt(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(at));
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((candidate) => candidate.type === type)!.value);
  const wall = Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second"));
  return wall - Math.floor(at / 1000) * 1000;
}

/** The moment the time zone's wall clock shows `time` on the date. */
function zonedTime(year: number, month: number, day: number, time: string, timeZone: string): Date {
  const [hours, minutes] = time.split(":").map(Number) as [number, number];
  const wall = Date.UTC(year, month - 1, day, hours, minutes);
  const guess = wall - offsetAt(wall, timeZone);
  // A second pass corrects for a clock change between the guess and the wall time.
  return new Date(wall - offsetAt(guess, timeZone));
}

function onDay(rule: Exclude<ScheduleRule, { kind: "once" }>, year: number, month: number, day: number): boolean {
  const weekday = WEEKDAYS[(new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7]!;
  switch (rule.kind) {
    case "daily":
      return true;
    case "weekdays":
      return weekday !== "sat" && weekday !== "sun";
    case "weekly":
      return rule.days.includes(weekday);
    case "monthly":
      return day === Math.min(rule.day, daysInMonth(year, month));
  }
}

/** The schedule's first run after `after` (never at it), in the time zone; undefined once a one-off has passed. */
export function nextScheduledRun(rule: ScheduleRule, after: Date, timeZone: string): Date | undefined {
  if (rule.kind === "once") {
    const [year, month, day] = rule.date.split("-").map(Number) as [number, number, number];
    const at = zonedTime(year, month, day, rule.time, timeZone);
    return at.getTime() > after.getTime() ? at : undefined;
  }
  const today = localDate(after, timeZone);
  const start = Date.UTC(today.year, today.month - 1, today.day);
  // A monthly rule finds its day within two months; every other within a week.
  for (let offset = 0; offset < 62; offset += 1) {
    const date = new Date(start + offset * DAY_MS);
    const [year, month, day] = [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()];
    if (!onDay(rule, year, month, day)) continue;
    const at = zonedTime(year, month, day, rule.time, timeZone);
    if (at.getTime() > after.getTime()) return at;
  }
  return undefined;
}

const DAY_NAMES: Readonly<Record<Weekday, string>> = {
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
  sun: "Sunday",
};

function ordinal(day: number): string {
  const tens = day % 100;
  if (tens >= 11 && tens <= 13) return `${day}th`;
  return `${day}${{ 1: "st", 2: "nd", 3: "rd" }[day % 10] ?? "th"}`;
}

function joined(items: readonly string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** "every Monday and Wednesday at 08:30": the rule in the words every Surface shows. */
export function describeScheduleRule(rule: ScheduleRule): string {
  switch (rule.kind) {
    case "once":
      return `once, on ${rule.date} at ${rule.time}`;
    case "daily":
      return `every day at ${rule.time}`;
    case "weekdays":
      return `every weekday at ${rule.time}`;
    case "weekly":
      return `every ${joined(rule.days.map((day) => DAY_NAMES[day]))} at ${rule.time}`;
    case "monthly":
      return `on the ${ordinal(rule.day)} of every month at ${rule.time}`;
  }
}

/** "only if there's unread mail from dana@example.com matching invoice" */
export function describeSkipCheck(check: ScheduleSkipCheck): string {
  return [
    "only if there's unread mail",
    ...(check.from !== undefined ? [`from ${check.from}`] : []),
    ...(check.matching !== undefined ? [`matching "${check.matching}"`] : []),
  ].join(" ");
}

/** The owner's words after `schedule`, when a chat message asks for a schedule, e.g. "schedule every monday 8:00 …". */
export function scheduleWords(text: string): string | undefined {
  const match = /^\s*schedule\b[\s:,-]*(.*)$/is.exec(text);
  return match ? match[1]!.trim() : undefined;
}

const DAY_WORDS: Readonly<Record<string, Weekday>> = Object.fromEntries(
  WEEKDAYS.flatMap((day) => {
    const name = DAY_NAMES[day].toLowerCase();
    return [day, name, `${name}s`, ...(day === "tue" ? ["tues"] : day === "thu" ? ["thur", "thurs"] : [])].map((word) => [word, day]);
  }),
);

const NOT_WHEN =
  "Couldn't tell when to run it. Say it like `schedule every monday 8:00 …`, `schedule every day at 9 …`, `schedule tomorrow at 9 …` or `schedule every month on the 1st at 9:00 …`.";

/** The time at the start of `words` ("8", "8:30", "5:30pm", "at 17:00"), and what follows it. */
function leadingTime(words: string): { time: string; rest: string } | undefined {
  const match = /^(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?=[\s,.;:-]|$)/i.exec(words);
  if (!match) return undefined;
  let hours = Number(match[1]);
  const minutes = match[2] === undefined ? 0 : Number(match[2]);
  const half = match[3]?.toLowerCase();
  if (half !== undefined) {
    if (hours < 1 || hours > 12) return undefined;
    hours = (hours % 12) + (half === "pm" ? 12 : 0);
  }
  if (hours > 23 || minutes > 59) return undefined;
  return { time: `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`, rest: words.slice(match[0].length) };
}

type RuleWithoutTime = ScheduleRule extends infer Rule ? (Rule extends ScheduleRule ? Omit<Rule, "time"> : never) : never;

/** The repeat at the start of `words`, and what follows it. */
function leadingRepeat(words: string, now: Date, timeZone: string): { rule: RuleWithoutTime; rest: string } | undefined {
  const take = (pattern: RegExp) => pattern.exec(words);
  let match = take(/^(?:every\s+day|each\s+day|daily)\s+/i);
  if (match) return { rule: { kind: "daily" }, rest: words.slice(match[0].length) };
  match = take(/^(?:every\s+week\s*day|every\s+work\s*day|on\s+weekdays|weekdays)\s+/i);
  if (match) return { rule: { kind: "weekdays" }, rest: words.slice(match[0].length) };
  match = take(/^(?:every\s+month|monthly)\s+on\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+/i);
  if (match) {
    const day = Number(match[1]);
    if (day < 1 || day > 31) return undefined;
    return { rule: { kind: "monthly", day }, rest: words.slice(match[0].length) };
  }
  match = take(/^every\s+([a-z]+(?:\s*(?:,|\band\b|&)\s*[a-z]+)*)\s+/i);
  if (match) {
    const names = match[1]!.split(/\s*(?:,|\band\b|&)\s*/i).map((name) => DAY_WORDS[name.toLowerCase()]);
    if (names.some((day) => day === undefined)) return undefined;
    return { rule: { kind: "weekly", days: WEEKDAYS.filter((day) => names.includes(day)) }, rest: words.slice(match[0].length) };
  }
  match = take(/^(today|tomorrow)\s+/i);
  if (match) {
    const today = localDate(now, timeZone);
    const date = new Date(Date.UTC(today.year, today.month - 1, today.day) + (match[1]!.toLowerCase() === "tomorrow" ? DAY_MS : 0));
    return { rule: { kind: "once", date: date.toISOString().slice(0, 10) }, rest: words.slice(match[0].length) };
  }
  match = take(/^on\s+(\d{4}-\d{2}-\d{2})\s+/i);
  if (match && isDate(match[1]!)) return { rule: { kind: "once", date: match[1]! }, rest: words.slice(match[0].length) };
  return undefined;
}

const SKIP = /\s+only\s+if\s+(?:there(?:'s|’s|\s+is|\s+are)\s+)?(?:any\s+)?unread\s+(?:e-?mails?|mails?)\s+(from|matching|about)\s+(.+?)\s*\.?\s*$/i;

/**
 * The owner's chat words after `schedule` ("every monday 8:00 summarise my
 * mail", "tomorrow at 9, remind me …"), as a rule and the Task's text, with
 * an optional trailing "only if there's unread mail from …" skip check.
 * Today and tomorrow are in the time zone.
 */
export function parseScheduleWords(
  words: string,
  now: Date,
  timeZone: string,
): { rule: ScheduleRule; text: string; skipIf?: ScheduleSkipCheck } | { error: string } {
  let body = words.replace(/\s+/g, " ").trim();
  let skipIf: ScheduleSkipCheck | undefined;
  const skip = SKIP.exec(body);
  if (skip) {
    const value = skip[2]!.slice(0, SCHEDULE_LIMITS.check);
    skipIf = skip[1]!.toLowerCase() === "from" ? { kind: "unread-mail", from: value } : { kind: "unread-mail", matching: value };
    body = body.slice(0, skip.index);
  }
  const repeat = leadingRepeat(`${body} `, now, timeZone);
  const timed = repeat && leadingTime(repeat.rest.trim());
  if (!repeat || !timed) return { error: NOT_WHEN };
  const text = timed.rest.replace(/^[\s,.;:-]+/, "").trim();
  if (text === "") return { error: "Say what the Assistant should do, after when: `schedule every day at 9 summarise my mail`." };
  return { rule: { ...repeat.rule, time: timed.time } as ScheduleRule, text, ...(skipIf && { skipIf }) };
}
