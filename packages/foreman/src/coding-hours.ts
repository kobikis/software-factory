/** Days of the week, as Coding Hours name them. */
export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

export type Weekday = (typeof WEEKDAYS)[number];

/**
 * The owner's protected time for their own interactive work: on each of
 * `days`, from `start` to `end` in `timeZone`. No new Run starts then, and
 * Runs already working finish. No days means no Coding Hours.
 */
export interface CodingHours {
  readonly days: readonly Weekday[];
  /** "09:00", 24-hour. */
  readonly start: string;
  /** "19:00", 24-hour, after `start` on the same day. */
  readonly end: string;
  /** An IANA time zone, e.g. "Asia/Jerusalem". */
  readonly timeZone: string;
}

/** The time zone of the machine the factory runs on. */
export function hostTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** The factory's Coding Hours until the owner changes them: weekdays 09:00–19:00, in `timeZone`. */
export function defaultCodingHours(timeZone: string = hostTimeZone()): CodingHours {
  return { days: ["mon", "tue", "wed", "thu", "fri"], start: "09:00", end: "19:00", timeZone };
}

/** No Coding Hours: Runs may start at any time. The Foreman's own default; the factory's server starts with `defaultCodingHours()`. */
export const NO_CODING_HOURS: CodingHours = { days: [], start: "09:00", end: "19:00", timeZone: "UTC" };

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

function minutesOf(time: string): number {
  const [, hours, minutes] = TIME.exec(time)!;
  return Number(hours) * 60 + Number(minutes);
}

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/**
 * Applies an untrusted change (it may come as JSON from a Surface) to Coding
 * Hours, or says what is wrong with it. Fields not given keep their value.
 */
export function applyCodingHours(current: CodingHours, change: unknown): { codingHours: CodingHours } | { error: string } {
  if (typeof change !== "object" || change === null) return { error: "Coding Hours must be an object." };
  const { days, start, end, timeZone } = change as Record<string, unknown>;
  if (days !== undefined) {
    if (!Array.isArray(days) || !days.every((day) => (WEEKDAYS as readonly unknown[]).includes(day))) {
      return { error: `Coding Hours' days must be some of ${WEEKDAYS.join(", ")}.` };
    }
  }
  for (const [name, value] of [
    ["start", start],
    ["end", end],
  ] as const) {
    if (value !== undefined && !(typeof value === "string" && TIME.test(value))) {
      return { error: `Coding Hours' ${name} must be a time like 09:00.` };
    }
  }
  if (timeZone !== undefined && !(typeof timeZone === "string" && isTimeZone(timeZone))) {
    return { error: "Coding Hours need a time zone such as Europe/London." };
  }
  const next: CodingHours = {
    // In week order, once each.
    days: days === undefined ? current.days : WEEKDAYS.filter((day) => (days as unknown[]).includes(day)),
    start: (start as string | undefined) ?? current.start,
    end: (end as string | undefined) ?? current.end,
    timeZone: (timeZone as string | undefined) ?? current.timeZone,
  };
  if (minutesOf(next.start) >= minutesOf(next.end)) return { error: "Coding Hours must end after they start." };
  return { codingHours: next };
}

/** The weekday and time of day `at` falls on in the time zone. */
function localTime(at: Date, timeZone: string): { day: Weekday; minutes: number; msIntoMinute: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((candidate) => candidate.type === type)!.value;
  return {
    day: part("weekday").toLowerCase() as Weekday,
    minutes: Number(part("hour")) * 60 + Number(part("minute")),
    msIntoMinute: at.getTime() % 60_000,
  };
}

/**
 * When the Coding Hours that `at` falls in end, or undefined when `at` is
 * outside Coding Hours.
 */
export function codingHoursEnd(hours: CodingHours, at: Date): Date | undefined {
  const local = localTime(at, hours.timeZone);
  if (!hours.days.includes(local.day)) return undefined;
  const start = minutesOf(hours.start);
  const end = minutesOf(hours.end);
  if (local.minutes < start || local.minutes >= end) return undefined;
  return new Date(at.getTime() + (end - local.minutes) * 60_000 - local.msIntoMinute);
}

/** "19:00 (Asia/Jerusalem)" */
export function describeEnd(hours: CodingHours): string {
  return `${hours.end} (${hours.timeZone})`;
}
