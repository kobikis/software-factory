import { describe, expect, it } from "vitest";
import type { AssistantTaskView } from "./assistant-tasks.ts";
import { scheduleLastResult, scheduleNextRun, scheduleWhen } from "./schedule-view.ts";
import type { ScheduleView } from "./schedules.ts";

const base: ScheduleView = {
  id: "s1",
  number: 1,
  text: "Summarise my mail",
  rule: { kind: "daily", time: "08:00" },
  timeZone: "Asia/Jerusalem",
  from: "ui",
  status: "Active",
  createdAt: "2026-12-03T05:00:00.000Z",
  nextRunAt: "2026-12-04T06:00:00.000Z",
};

const task = (fields: Partial<AssistantTaskView>): AssistantTaskView => ({
  id: "t1",
  text: "Summarise my mail",
  from: "ui",
  status: "Working",
  startedAt: "2026-12-03T06:00:00.000Z",
  ...fields,
});

describe("a schedule as every Surface shows it", () => {
  it("says when it runs, with its skip check", () => {
    expect(scheduleWhen(base)).toBe("every day at 08:00 (Asia/Jerusalem)");
    expect(scheduleWhen({ ...base, skipIf: { kind: "unread-mail", from: "dana@example.com", matching: "invoice" } })).toBe(
      'every day at 08:00 (Asia/Jerusalem), only if there\'s unread mail from dana@example.com matching "invoice"',
    );
  });

  it.each([
    [base, "Next run Fri 4 Dec, 08:00"],
    [{ ...base, status: "Waiting", nextRunAt: undefined }, "Waits for your approval in the Inbox"],
    [{ ...base, status: "Paused", nextRunAt: undefined }, "Paused"],
    [{ ...base, status: "Finished", nextRunAt: undefined }, "Finished: it was a one-off"],
  ] as const)("next run of %j", (schedule, words) => {
    expect(scheduleNextRun(schedule as ScheduleView)).toBe(words);
  });

  it.each([
    [{}, [], "Hasn't run yet"],
    [{ lastRun: { at: "2026-12-03T06:00:00.000Z", outcome: "Skipped", reason: "No unread mail from dana." } }, [], "Skipped Thu 3 Dec, 08:00: No unread mail from dana."],
    [{ lastRun: { at: "2026-12-03T06:00:00.000Z", outcome: "Ran", taskId: "t1" } }, [task({})], "Ran Thu 3 Dec, 08:00: working…"],
    [
      { lastRun: { at: "2026-12-03T06:00:00.000Z", outcome: "Ran", taskId: "t1", late: true } },
      [task({ status: "Done", result: "Three new mails.\nOne from Dana." })],
      "Ran late Thu 3 Dec, 08:00: Three new mails. One from Dana.",
    ],
    [
      { lastRun: { at: "2026-12-03T06:00:00.000Z", outcome: "Ran", taskId: "t1" } },
      [task({ status: "Failed", failure: "No credentials." })],
      "Ran Thu 3 Dec, 08:00: failed: No credentials.",
    ],
    [{ lastRun: { at: "2026-12-03T06:00:00.000Z", outcome: "Ran", taskId: "gone" } }, [], "Ran Thu 3 Dec, 08:00"],
  ] as const)("last result of %j", (fields, tasks, words) => {
    expect(scheduleLastResult({ ...base, ...fields } as ScheduleView, tasks)).toBe(words);
  });

  it("cuts a long answer short", () => {
    const result = scheduleLastResult({ ...base, lastRun: { at: "2026-12-03T06:00:00.000Z", outcome: "Ran", taskId: "t1" } }, [
      task({ status: "Done", result: "word ".repeat(100) }),
    ]);
    expect(result.length).toBeLessThan(160);
    expect(result.endsWith("…")).toBe(true);
  });
});
