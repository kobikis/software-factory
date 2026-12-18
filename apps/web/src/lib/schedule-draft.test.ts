import { describe, expect, it } from "vitest";
import type { ScheduleView } from "@software-factory/foreman";
import { EMPTY_SCHEDULE_DRAFT, editScheduleCommand, scheduleCommand, scheduleDraft } from "./schedule-draft";

describe("the Schedules form's command", () => {
  it("sends only the fields its repeat uses, from the UI", () => {
    expect(scheduleCommand({ ...EMPTY_SCHEDULE_DRAFT, text: "  Summarise my mail ", repeat: "weekly", days: ["fri", "mon"], time: "08:30" })).toEqual({
      type: "CreateSchedule",
      text: "Summarise my mail",
      rule: { kind: "weekly", days: ["fri", "mon"], time: "08:30" },
      from: "ui",
    });
    expect(scheduleCommand({ ...EMPTY_SCHEDULE_DRAFT, text: "x", repeat: "monthly", day: "15" }).rule).toEqual({ kind: "monthly", day: 15, time: "08:00" });
    expect(scheduleCommand({ ...EMPTY_SCHEDULE_DRAFT, text: "x", repeat: "once", date: "2026-12-24" }).rule).toEqual({ kind: "once", date: "2026-12-24", time: "08:00" });
    expect(scheduleCommand({ ...EMPTY_SCHEDULE_DRAFT, text: "x", repeat: "weekdays" }).rule).toEqual({ kind: "weekdays", time: "08:00" });
  });

  it("adds Send to only when the owner picks Slack or Telegram", () => {
    expect(scheduleCommand({ ...EMPTY_SCHEDULE_DRAFT, text: "x" })).not.toHaveProperty("sendTo");
    expect(scheduleCommand({ ...EMPTY_SCHEDULE_DRAFT, text: "x", sendTo: "slack" }).sendTo).toBe("slack");
    expect(scheduleCommand({ ...EMPTY_SCHEDULE_DRAFT, text: "x", sendTo: "telegram" }).sendTo).toBe("telegram");
  });

  it("adds the skip check only when it names a sender or words", () => {
    expect(scheduleCommand({ ...EMPTY_SCHEDULE_DRAFT, text: "x", skipFrom: " dana@example.com " }).skipIf).toEqual({ kind: "unread-mail", from: "dana@example.com" });
    expect(scheduleCommand({ ...EMPTY_SCHEDULE_DRAFT, text: "x", skipMatching: "invoice" }).skipIf).toEqual({ kind: "unread-mail", matching: "invoice" });
    expect(scheduleCommand({ ...EMPTY_SCHEDULE_DRAFT, text: "x", skipFrom: "  " })).not.toHaveProperty("skipIf");
  });
});

describe("editing a schedule (#269)", () => {
  const schedule: ScheduleView = {
    id: "s1",
    number: 3,
    text: "Summarise my mail",
    rule: { kind: "weekly", days: ["mon", "fri"], time: "07:30" },
    timeZone: "Asia/Jerusalem",
    skipIf: { kind: "unread-mail", from: "dana@example.com" },
    from: "ui",
    sendTo: "telegram",
    status: "Active",
    createdAt: "2026-12-03T05:00:00.000Z",
  };

  it("fills the form with the schedule's values, and the rest as a new form has them", () => {
    expect(scheduleDraft(schedule)).toEqual({
      ...EMPTY_SCHEDULE_DRAFT,
      text: "Summarise my mail",
      repeat: "weekly",
      days: ["mon", "fri"],
      time: "07:30",
      skipFrom: "dana@example.com",
      sendTo: "telegram",
    });
    expect(scheduleDraft({ ...schedule, rule: { kind: "once", date: "2026-12-24", time: "09:00" }, skipIf: { kind: "unread-mail", matching: "invoice" } })).toMatchObject({
      repeat: "once",
      date: "2026-12-24",
      skipFrom: "",
      skipMatching: "invoice",
    });
    expect(scheduleDraft({ ...schedule, rule: { kind: "monthly", day: 15, time: "08:00" } })).toMatchObject({ repeat: "monthly", day: "15" });
  });

  it("sends the edit for that schedule, from the UI, with every field the form holds", () => {
    expect(editScheduleCommand("s1", { ...scheduleDraft(schedule), text: " New words ", repeat: "daily", skipFrom: "", sendTo: "" })).toEqual({
      type: "EditSchedule",
      scheduleId: "s1",
      text: "New words",
      rule: { kind: "daily", time: "07:30" },
      from: "ui",
    });
  });
});
