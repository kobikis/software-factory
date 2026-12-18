import type { AssistantTaskView } from "./assistant-tasks.ts";
import { describeScheduleRule, describeSkipCheck } from "./schedule-rules.ts";
import type { ScheduleView } from "./schedules.ts";

/** How much of a run's answer a schedule's last result shows. */
const RESULT_SHOWN = 120;

/** "Fri 4 Dec, 08:00", in the schedule's time zone. */
export function scheduleTime(iso: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((candidate) => candidate.type === type)?.value ?? "";
  return `${part("weekday")} ${part("day")} ${part("month")}, ${part("hour")}:${part("minute")}`;
}

/** "every day at 08:00 (Asia/Jerusalem), only if there's unread mail from …" */
export function scheduleWhen(schedule: Pick<ScheduleView, "rule" | "timeZone" | "skipIf">): string {
  const when = `${describeScheduleRule(schedule.rule)} (${schedule.timeZone})`;
  return schedule.skipIf ? `${when}, ${describeSkipCheck(schedule.skipIf)}` : when;
}

/** When the schedule runs next, or why it doesn't. */
export function scheduleNextRun(schedule: ScheduleView): string {
  switch (schedule.status) {
    case "Waiting":
      return "Waits for your approval in the Inbox";
    case "Paused":
      return "Paused";
    case "Finished":
      return "Finished: it was a one-off";
    case "Active":
      return schedule.nextRunAt === undefined ? "Not scheduled" : `Next run ${scheduleTime(schedule.nextRunAt, schedule.timeZone)}`;
  }
}

function clip(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= RESULT_SHOWN ? line : `${line.slice(0, RESULT_SHOWN - 1)}…`;
}

/** What the schedule's last run came to: skipped and why, or its Task's answer, failure or progress. */
export function scheduleLastResult(schedule: ScheduleView, tasks: readonly AssistantTaskView[]): string {
  const run = schedule.lastRun;
  if (!run) return "Hasn't run yet";
  const at = scheduleTime(run.at, schedule.timeZone);
  if (run.outcome === "Skipped") return `Skipped ${at}: ${run.reason ?? "nothing to do."}`;
  const ran = `Ran${run.late ? " late" : ""} ${at}`;
  const task = tasks.find((candidate) => candidate.id === run.taskId);
  if (!task) return ran;
  switch (task.status) {
    case "Queued":
    case "Working":
      return `${ran}: working…`;
    case "Failed":
      return `${ran}: failed: ${clip(task.failure ?? "")}`;
    case "Done":
      return `${ran}: ${clip(task.result ?? "")}`;
  }
}
