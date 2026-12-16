import type { CreateSchedule, ScheduleRule, ScheduleSendTo, Weekday } from "@software-factory/foreman";

/** What the Assistant page's Schedules form holds while the owner fills it in. */
export interface ScheduleDraft {
  readonly text: string;
  readonly repeat: ScheduleRule["kind"];
  /** "08:00" */
  readonly time: string;
  /** For a one-off: "2026-12-24". */
  readonly date: string;
  /** For weekly. */
  readonly days: readonly Weekday[];
  /** For monthly: the day of the month, as typed. */
  readonly day: string;
  /** The skip check's sender, if any. */
  readonly skipFrom: string;
  /** The skip check's words, if any. */
  readonly skipMatching: string;
  /** Where each run also goes: "" for the Assistant page alone. */
  readonly sendTo: ScheduleSendTo | "";
}

export const EMPTY_SCHEDULE_DRAFT: ScheduleDraft = {
  text: "",
  repeat: "daily",
  time: "08:00",
  date: "",
  days: ["mon"],
  day: "1",
  skipFrom: "",
  skipMatching: "",
  sendTo: "",
};

function rule(draft: ScheduleDraft): ScheduleRule {
  switch (draft.repeat) {
    case "once":
      return { kind: "once", date: draft.date, time: draft.time };
    case "daily":
    case "weekdays":
      return { kind: draft.repeat, time: draft.time };
    case "weekly":
      return { kind: "weekly", days: draft.days, time: draft.time };
    case "monthly":
      return { kind: "monthly", day: Number(draft.day), time: draft.time };
  }
}

/** The command the form sends: the Foreman checks every field and says what's wrong. */
export function scheduleCommand(draft: ScheduleDraft): CreateSchedule {
  const from = draft.skipFrom.trim();
  const matching = draft.skipMatching.trim();
  return {
    type: "CreateSchedule",
    text: draft.text.trim(),
    rule: rule(draft),
    ...((from !== "" || matching !== "") && {
      skipIf: { kind: "unread-mail", ...(from !== "" && { from }), ...(matching !== "" && { matching }) },
    }),
    ...(draft.sendTo !== "" && { sendTo: draft.sendTo }),
    from: "ui",
  };
}
