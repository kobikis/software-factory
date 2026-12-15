import { describe, expect, it } from "vitest";
import { EMPTY_SCHEDULE_DRAFT, scheduleCommand } from "./schedule-draft";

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
