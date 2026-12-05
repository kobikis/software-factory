import { describe, expect, it } from "vitest";
import { checkScheduleRule, describeScheduleRule, nextScheduledRun, parseScheduleWords, scheduleWords } from "./schedule-rules.ts";

const TZ = "Asia/Jerusalem";
// Thursday 3 December 2026, 07:00 in Jerusalem (05:00 UTC).
const THURSDAY_7AM = new Date("2026-12-03T05:00:00Z");

describe("when a schedule runs next", () => {
  it("every day: today's time if it is still ahead, else tomorrow's", () => {
    expect(nextScheduledRun({ kind: "daily", time: "08:00" }, THURSDAY_7AM, TZ)?.toISOString()).toBe("2026-12-03T06:00:00.000Z");
    expect(nextScheduledRun({ kind: "daily", time: "06:30" }, THURSDAY_7AM, TZ)?.toISOString()).toBe("2026-12-04T04:30:00.000Z");
  });

  it("never at the very moment it is asked from: a run at 08:00 is followed by tomorrow's", () => {
    expect(nextScheduledRun({ kind: "daily", time: "07:00" }, THURSDAY_7AM, TZ)?.toISOString()).toBe("2026-12-04T05:00:00.000Z");
  });

  it("on weekdays: Friday, then Monday", () => {
    const friday9am = new Date("2026-12-04T07:00:00Z");
    expect(nextScheduledRun({ kind: "weekdays", time: "08:00" }, friday9am, TZ)?.toISOString()).toBe("2026-12-07T06:00:00.000Z");
  });

  it("weekly on given days", () => {
    expect(nextScheduledRun({ kind: "weekly", days: ["mon", "sat"], time: "08:00" }, THURSDAY_7AM, TZ)?.toISOString()).toBe("2026-12-05T06:00:00.000Z");
    expect(nextScheduledRun({ kind: "weekly", days: ["thu"], time: "06:00" }, THURSDAY_7AM, TZ)?.toISOString()).toBe("2026-12-10T04:00:00.000Z");
  });

  it("monthly on a date, on the month's last day when it is shorter", () => {
    expect(nextScheduledRun({ kind: "monthly", day: 15, time: "09:00" }, THURSDAY_7AM, TZ)?.toISOString()).toBe("2026-12-15T07:00:00.000Z");
    expect(nextScheduledRun({ kind: "monthly", day: 1, time: "09:00" }, THURSDAY_7AM, TZ)?.toISOString()).toBe("2027-01-01T07:00:00.000Z");
    const afterJan31 = new Date("2027-01-31T12:00:00Z");
    expect(nextScheduledRun({ kind: "monthly", day: 31, time: "09:00" }, afterJan31, TZ)?.toISOString()).toBe("2027-02-28T07:00:00.000Z");
  });

  it("once: at its time, and never again after it", () => {
    const rule = { kind: "once", date: "2026-12-04", time: "09:00" } as const;
    expect(nextScheduledRun(rule, THURSDAY_7AM, TZ)?.toISOString()).toBe("2026-12-04T07:00:00.000Z");
    expect(nextScheduledRun(rule, new Date("2026-12-04T07:00:00Z"), TZ)).toBeUndefined();
  });

  it("keeps 08:00 in the owner's time zone across a clock change", () => {
    // British Summer Time starts on Sunday 29 March 2026.
    const saturday = new Date("2026-03-28T12:00:00Z");
    expect(nextScheduledRun({ kind: "daily", time: "08:00" }, saturday, "Europe/London")?.toISOString()).toBe("2026-03-29T07:00:00.000Z");
  });
});

describe("checking a schedule's rule from a Surface", () => {
  it("takes the rules it knows, days in week order", () => {
    expect(checkScheduleRule({ kind: "weekly", days: ["fri", "mon"], time: "08:00" })).toEqual({ rule: { kind: "weekly", days: ["mon", "fri"], time: "08:00" } });
  });

  it.each([
    [{ kind: "hourly", time: "08:00" }, "A schedule repeats once, every day, on weekdays, weekly or monthly."],
    [{ kind: "daily", time: "8" }, "A schedule's time must look like 08:00."],
    [{ kind: "weekly", days: [], time: "08:00" }, "A weekly schedule needs at least one day."],
    [{ kind: "monthly", day: 32, time: "08:00" }, "A monthly schedule runs on a day from 1 to 31."],
    [{ kind: "once", date: "4 Dec", time: "08:00" }, "A one-off schedule needs a date like 2026-12-24."],
    ["daily", "A schedule needs a rule saying when it runs."],
  ])("refuses %j", (rule, error) => {
    expect(checkScheduleRule(rule)).toEqual({ error });
  });
});

describe("a schedule in words", () => {
  it.each([
    [{ kind: "daily", time: "08:00" }, "every day at 08:00"],
    [{ kind: "weekdays", time: "08:00" }, "every weekday at 08:00"],
    [{ kind: "weekly", days: ["mon", "wed"], time: "08:30" }, "every Monday and Wednesday at 08:30"],
    [{ kind: "monthly", day: 1, time: "09:00" }, "on the 1st of every month at 09:00"],
    [{ kind: "monthly", day: 22, time: "09:00" }, "on the 22nd of every month at 09:00"],
    [{ kind: "once", date: "2026-12-24", time: "09:00" }, "once, on 2026-12-24 at 09:00"],
  ] as const)("%j reads %s", (rule, words) => {
    expect(describeScheduleRule(rule)).toBe(words);
  });
});

describe("schedules typed in chat", () => {
  it("are the words after `schedule`", () => {
    expect(scheduleWords("schedule every monday 8:00 summarise my mail")).toBe("every monday 8:00 summarise my mail");
    expect(scheduleWords("  Schedule: tomorrow at 9 remind me")).toBe("tomorrow at 9 remind me");
    expect(scheduleWords("scheduled meetings this week?")).toBeUndefined();
    expect(scheduleWords("what is my schedule")).toBeUndefined();
  });

  it.each([
    ["every monday 8:00 summarise unread mail from my manager", { kind: "weekly", days: ["mon"], time: "08:00" }, "summarise unread mail from my manager"],
    ["every Monday and Thursday at 5:30pm check the news", { kind: "weekly", days: ["mon", "thu"], time: "17:30" }, "check the news"],
    ["every mon, wed, fri at 7am weather", { kind: "weekly", days: ["mon", "wed", "fri"], time: "07:00" }, "weather"],
    ["every day at 9 what's on my calendar", { kind: "daily", time: "09:00" }, "what's on my calendar"],
    ["daily 18:00 summarise today", { kind: "daily", time: "18:00" }, "summarise today"],
    ["every weekday at 8:15 standup notes", { kind: "weekdays", time: "08:15" }, "standup notes"],
    ["weekdays 8 standup notes", { kind: "weekdays", time: "08:00" }, "standup notes"],
    ["every month on the 1st at 9:00 invoices", { kind: "monthly", day: 1, time: "09:00" }, "invoices"],
    ["monthly on 15 at 10 pay the rent", { kind: "monthly", day: 15, time: "10:00" }, "pay the rent"],
    ["tomorrow at 9, remind me what's on my calendar", { kind: "once", date: "2026-12-04", time: "09:00" }, "remind me what's on my calendar"],
    ["today at 12pm lunch spots", { kind: "once", date: "2026-12-03", time: "12:00" }, "lunch spots"],
    ["on 2026-12-24 at 9:00 gift ideas", { kind: "once", date: "2026-12-24", time: "09:00" }, "gift ideas"],
  ] as const)("%s", (words, rule, text) => {
    expect(parseScheduleWords(words, THURSDAY_7AM, TZ)).toEqual({ rule, text });
  });

  it("takes a trailing skip check on unread mail", () => {
    expect(parseScheduleWords("every day at 9 summarise mail from Dana only if there's unread mail from dana@example.com", THURSDAY_7AM, TZ)).toEqual({
      rule: { kind: "daily", time: "09:00" },
      text: "summarise mail from Dana",
      skipIf: { kind: "unread-mail", from: "dana@example.com" },
    });
    expect(parseScheduleWords("every day at 9 invoices only if unread mail matching invoice", THURSDAY_7AM, TZ)).toEqual({
      rule: { kind: "daily", time: "09:00" },
      text: "invoices",
      skipIf: { kind: "unread-mail", matching: "invoice" },
    });
  });

  it.each([
    ["every 8:00 something", "Couldn't tell when to run it."],
    ["whenever summarise", "Couldn't tell when to run it."],
    ["every day at 25:00 something", "Couldn't tell when to run it."],
    ["every day at 9", "Say what the Assistant should do, after when"],
  ])("refuses %s", (words, error) => {
    expect(parseScheduleWords(words, THURSDAY_7AM, TZ)).toEqual({ error: expect.stringContaining(error) });
  });
});
