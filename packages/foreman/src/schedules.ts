import { randomUUID } from "node:crypto";
import type { AssistantTaskView, ScheduledTaskRequest } from "./assistant-tasks.ts";
import type { ChangeSchedule, CommandResult, CreateSchedule, DeleteTrackedSeries, EditSchedule, ResolveInboxItem, ScheduleFromChat } from "./commands.ts";
import type { ForemanContext } from "./context.ts";
import type { ScheduleItem } from "./inbox.ts";
import type { SlackThread, Surface } from "./orders.ts";
import type { AssistantPort, Clock, Timer } from "./ports/index.ts";
import {
  checkScheduleRule,
  checkSkipCheck,
  describeScheduleRule,
  nextScheduledRun,
  parseScheduleWords,
  SCHEDULE_LIMITS,
  type ScheduleRule,
  type ScheduleSkipCheck,
} from "./schedule-rules.ts";
import { recordTracked, takeTrackedValues, trackedDate, trackedForTask, trackedLine, type TrackedSeries } from "./tracked-values.ts";

/**
 * Waiting for the owner's approval in the Inbox (asked for in chat), Active,
 * Paused by the owner, or Finished (a one-off that ran).
 */
export type ScheduleStatus = "Waiting" | "Active" | "Paused" | "Finished";

/** Where a schedule made on the Assistant page also sends each run: the owner's Slack DM with the bot, or their Telegram chat. */
export type ScheduleSendTo = "slack" | "telegram";

const SEND_TO: readonly ScheduleSendTo[] = ["slack", "telegram"];

/**
 * What changed a schedule, as ScheduleChanged says. A rejected or deleted
 * schedule is gone; a switched one asks for a Skill now (spec #264); an
 * edited one has new text, rule, skip check or Send to (#269).
 */
export type ScheduleChangeKind = "approved" | "rejected" | "paused" | "resumed" | "deleted" | "switched" | "edited";

/** What the owner can edit on a schedule (#269): what the New schedule form sets. */
export interface ScheduleEditable {
  readonly text: string;
  readonly rule: ScheduleRule;
  readonly skipIf?: ScheduleSkipCheck;
  readonly sendTo?: ScheduleSendTo;
}

/** A schedule's latest run: it started a Task, or its skip check found nothing. */
export interface ScheduleRunView {
  /** ISO-8601, from the Foreman's clock. */
  readonly at: string;
  readonly outcome: "Ran" | "Skipped";
  /** The Task the run started. */
  readonly taskId?: string;
  /** Set when the run was missed while the factory was off, so it ran at start. */
  readonly late?: true;
  /** Why it was skipped. */
  readonly reason?: string;
}

/** What every Surface sees of a scheduled Assistant Task. Plain JSON so it can cross the wire. */
export interface ScheduleView {
  readonly id: string;
  /** 1, 2, 3… in the order schedules were made: how Slack names one. */
  readonly number: number;
  /** What each run asks the Assistant, in the owner's words. */
  readonly text: string;
  readonly rule: ScheduleRule;
  /** The owner's IANA time zone the rule's times are in. */
  readonly timeZone: string;
  readonly skipIf?: ScheduleSkipCheck;
  /** The Surface it was made on, where its runs answer. */
  readonly from: Surface;
  /** Set when made in Slack: the thread or DM each run answers in. */
  readonly slackThread?: SlackThread;
  /** Set when made on the Assistant page to send each run beyond it as well: a new message in the Slack DM, or in the Telegram chat. */
  readonly sendTo?: ScheduleSendTo;
  readonly status: ScheduleStatus;
  /** ISO-8601. */
  readonly createdAt: string;
  /** ISO-8601: when an Active schedule runs next. */
  readonly nextRunAt?: string;
  readonly lastRun?: ScheduleRunView;
  /**
   * The values its runs track (spec #261), each with its points, oldest
   * first, in the order they were first tracked. Missing when it tracks none.
   */
  readonly tracked?: readonly TrackedSeries[];
}

/** Schedules' part of the factory's checkpoint. */
export interface SchedulesState {
  readonly schedules: readonly ScheduleView[];
  readonly nextNumber: number;
}

export interface SchedulesHost extends Pick<ForemanContext, "now" | "emit" | "serially" | "openInboxItem" | "closeInboxItem" | "inbox"> {
  readonly clock: Clock;
  readonly assistant: AssistantPort;
  /** The owner's IANA time zone, for new schedules. */
  readonly timeZone: string;
  /** Starts a schedule's run as an ordinary Assistant Task; returns its id. */
  startTask(request: ScheduledTaskRequest): Promise<string>;
  /**
   * False while no Assistant Task may start (the factory drains): a run that
   * falls due then waits, unchanged, for `resume` or the restart. Always true when not given.
   */
  mayStart?(): boolean;
}

/** The most schedules the owner keeps at once, so nothing floods the Assistant. */
export const MAX_SCHEDULES = 50;
/** A run this long after its time is late: it was missed while the factory was off. */
const LATE_AFTER_MS = 60_000;
/** Timers wake at least this often, so a long wait (a month) stays within what the clock can hold. */
const MAX_TIMER_MS = 6 * 3_600_000;

function isSurface(value: unknown): value is Surface {
  return value === "ui" || value === "slack" || value === "telegram";
}

function isSlackThread(value: unknown): value is SlackThread {
  if (typeof value !== "object" || value === null) return false;
  const { channel, threadTs } = value as Record<string, unknown>;
  return typeof channel === "string" && channel !== "" && typeof threadTs === "string" && threadTs !== "";
}

function without<T extends object, K extends keyof T>(value: T, key: K): Omit<T, K> {
  const { [key]: _dropped, ...rest } = value;
  return rest;
}

function skipReason(check: ScheduleSkipCheck): string {
  return `No unread mail${check.from !== undefined ? ` from ${check.from}` : ""}${check.matching !== undefined ? ` matching "${check.matching}"` : ""}.`;
}

/**
 * Scheduled Assistant Tasks (spec #71). The owner makes a schedule on the
 * Assistant page's form, where it is active at once, or asks for one in chat,
 * where it waits for approval in the Inbox. Only the owner's commands make
 * one: nothing the Assistant says or reads crosses as a schedule (ADR-0004).
 * On the Foreman's clock each run starts an ordinary Assistant Task with the
 * scheduled text, answered where the schedule was made, after an optional
 * free skip check. A run missed while the factory was off runs once at start,
 * marked late; it never runs again to catch up.
 */
export function createSchedules(host: SchedulesHost) {
  const schedules = new Map<string, ScheduleView>();
  const timers = new Map<string, Timer>();
  let nextNumber = 1;

  function save(schedule: ScheduleView): ScheduleView {
    schedules.set(schedule.id, schedule);
    return schedule;
  }

  function forget(schedule: ScheduleView): void {
    timers.get(schedule.id)?.cancel();
    timers.delete(schedule.id);
    schedules.delete(schedule.id);
  }

  /** Sets the schedule's timer for its next run, or clears it when it has none. */
  function arm(schedule: ScheduleView): void {
    timers.get(schedule.id)?.cancel();
    timers.delete(schedule.id);
    const dueAt = schedule.nextRunAt;
    if (schedule.status !== "Active" || dueAt === undefined) return;
    const delay = Math.min(MAX_TIMER_MS, Math.max(0, Date.parse(dueAt) - host.clock.now().getTime()));
    timers.set(schedule.id, host.clock.setTimer(delay, () => fire(schedule.id, dueAt)));
  }

  /** A timer fell due: the run starts if the schedule still runs then, after its skip check. */
  async function fire(id: string, dueAt: string): Promise<void> {
    const due = await host.serially(async () => {
      const schedule = schedules.get(id);
      if (schedule?.status !== "Active" || schedule.nextRunAt !== dueAt) return undefined;
      if (host.mayStart?.() === false) return undefined;
      const now = host.clock.now();
      if (now.getTime() < Date.parse(dueAt)) {
        arm(schedule);
        return undefined;
      }
      // The next run is set before this one starts, so nothing runs twice, and a missed run never runs again.
      const next = nextScheduledRun(schedule.rule, now, schedule.timeZone);
      const advanced = save({ ...without(schedule, "nextRunAt"), ...(next ? { nextRunAt: next.toISOString() } : { status: "Finished" as const }) });
      arm(advanced);
      return { schedule: advanced, at: host.now(), late: now.getTime() - Date.parse(dueAt) > LATE_AFTER_MS };
    });
    if (!due) return;
    // Outside the Foreman's queue: the count crosses to the Assistant's process.
    const skipped = due.schedule.skipIf && (await countsNothing(due.schedule.skipIf));
    await host.serially(async () => {
      const current = schedules.get(id);
      // Deleted while its check ran.
      if (!current) return;
      if (skipped) {
        const reason = skipReason(due.schedule.skipIf!);
        const saved = save({ ...current, lastRun: { at: due.at, outcome: "Skipped", reason } });
        await host.emit({ type: "ScheduleSkipped", at: due.at, schedule: saved, reason });
        return;
      }
      // A run in flight keeps the settings it started under: an edit meanwhile (#269) counts from the next run.
      const { text, from, slackThread, sendTo } = due.schedule;
      const taskId = await host.startTask({
        text,
        from,
        ...(slackThread && { slackThread }),
        ...(sendTo && { sendTo }),
        scheduleId: current.id,
        late: due.late,
        tracked: trackedForTask(current.tracked),
      });
      const saved = save({ ...current, lastRun: { at: due.at, outcome: "Ran", taskId, ...(due.late && { late: true as const }) } });
      await host.emit({ type: "ScheduleRan", at: due.at, schedule: saved, taskId, late: due.late });
    });
  }

  /** True when the Assistant counts no matching unread mail. A count that fails lets the run go ahead, so nothing is missed. */
  async function countsNothing(check: ScheduleSkipCheck): Promise<boolean> {
    try {
      const count = await host.assistant.countUnreadMail({
        ...(check.from !== undefined && { from: check.from }),
        ...(check.matching !== undefined && { matching: check.matching }),
      });
      return count === 0;
    } catch (error) {
      console.error("The Assistant couldn't count unread mail for a schedule's skip check, so the run goes ahead", error);
      return false;
    }
  }

  function checkText(value: unknown): { text: string } | { error: string } {
    const text = typeof value === "string" ? value.trim() : "";
    if (text === "") return { error: "A schedule needs the Task's text." };
    if (text.length > SCHEDULE_LIMITS.text) return { error: `A schedule's text is at most ${SCHEDULE_LIMITS.text} characters.` };
    return { text };
  }

  async function add(
    fields: { text: string; rule: ScheduleRule; skipIf?: ScheduleSkipCheck; from: Surface; slackThread?: unknown; sendTo?: ScheduleSendTo },
    approved: boolean,
  ): Promise<CommandResult<CreateSchedule>> {
    if (fields.slackThread !== undefined && !isSlackThread(fields.slackThread)) return { ok: false, error: "A Slack thread needs a channel and a thread ts." };
    if (schedules.size >= MAX_SCHEDULES) return { ok: false, error: `There are ${MAX_SCHEDULES} schedules already. Delete one first.` };
    const now = host.clock.now();
    const next = nextScheduledRun(fields.rule, now, host.timeZone);
    if (!next) return { ok: false, error: "That time has already passed." };
    const base = {
      id: randomUUID(),
      number: nextNumber++,
      text: fields.text,
      rule: fields.rule,
      timeZone: host.timeZone,
      ...(fields.skipIf && { skipIf: fields.skipIf }),
      from: fields.from,
      ...(isSlackThread(fields.slackThread) && { slackThread: { channel: fields.slackThread.channel, threadTs: fields.slackThread.threadTs } }),
      ...(fields.sendTo && { sendTo: fields.sendTo }),
      createdAt: host.now(),
    };
    const schedule = save(approved ? { ...base, status: "Active", nextRunAt: next.toISOString() } : { ...base, status: "Waiting" });
    await host.emit({ type: "ScheduleCreated", at: schedule.createdAt, schedule });
    if (approved) arm(schedule);
    else {
      await host.openInboxItem({
        kind: "Schedule",
        title: `Approve a schedule: ${describeScheduleRule(schedule.rule)}`,
        scheduleId: schedule.id,
        text: schedule.text,
        rule: schedule.rule,
        timeZone: schedule.timeZone,
        ...(schedule.skipIf && { skipIf: schedule.skipIf }),
        from: schedule.from,
      });
    }
    return { ok: true, scheduleId: schedule.id };
  }

  /** The schedule a Surface names, by id or by number ("3" or "#3"). */
  function find(name: unknown): ScheduleView | undefined {
    if (typeof name !== "string") return undefined;
    const byId = schedules.get(name);
    if (byId) return byId;
    const number = /^#?(\d+)$/.exec(name.trim());
    return number ? [...schedules.values()].find((schedule) => schedule.number === Number(number[1])) : undefined;
  }

  function itemOf(schedule: ScheduleView): ScheduleItem | undefined {
    return host.inbox().find((item): item is ScheduleItem => item.kind === "Schedule" && item.scheduleId === schedule.id);
  }

  async function changed(schedule: ScheduleView, change: ScheduleChangeKind, before?: ScheduleEditable): Promise<CommandResult<ChangeSchedule>> {
    await host.emit({ type: "ScheduleChanged", at: host.now(), schedule, change, ...(before && { before }) });
    return { ok: true, scheduleId: schedule.id };
  }

  /** The form's fields, checked as CreateSchedule checks them, for a schedule made on `from`. */
  function checkFields(command: CreateSchedule | EditSchedule, from: Surface): ScheduleEditable | { error: string } {
    const text = checkText(command.text);
    if ("error" in text) return text;
    const rule = checkScheduleRule(command.rule);
    if ("error" in rule) return rule;
    const skip = checkSkipCheck(command.skipIf);
    if ("error" in skip) return skip;
    const { sendTo } = command;
    if (sendTo !== undefined && !SEND_TO.includes(sendTo)) return { error: "A schedule sends its runs to Slack or Telegram, or only to the Assistant page." };
    if (sendTo !== undefined && from !== "ui") {
      return { error: "Only a schedule made on the Assistant page chooses where its runs go: one asked for in chat answers there." };
    }
    return { text: text.text, rule: rule.rule, ...skip, ...(sendTo && { sendTo }) };
  }

  function editable(schedule: ScheduleView): ScheduleEditable {
    return { text: schedule.text, rule: schedule.rule, ...(schedule.skipIf && { skipIf: schedule.skipIf }), ...(schedule.sendTo && { sendTo: schedule.sendTo }) };
  }

  return {
    /** The Schedules form: active at once. From any other Surface it waits for approval. */
    create(command: CreateSchedule): Promise<CommandResult<CreateSchedule>> {
      if (!isSurface(command.from)) return Promise.resolve({ ok: false, error: "A schedule must say which Surface it came from." });
      const fields = checkFields(command, command.from);
      if ("error" in fields) return Promise.resolve({ ok: false, error: fields.error });
      return add({ ...fields, from: command.from, slackThread: command.slackThread }, command.from === "ui");
    },
    /**
     * The owner's edit on the Assistant page (#269): the form's fields are
     * replaced in place and the next run is worked out again from now. Its
     * number, time zone, Surface, Slack thread, tracked values and last run
     * stay; a paused one stays paused. One waiting for approval, or a one-off
     * that ran, isn't edited.
     */
    async edit(command: EditSchedule): Promise<CommandResult<EditSchedule>> {
      if (command.from !== "ui") return { ok: false, error: "A schedule is edited on the Assistant page." };
      const schedule = find(command.scheduleId);
      if (!schedule) return { ok: false, error: "There is no such schedule." };
      if (schedule.status === "Waiting") return { ok: false, error: "That schedule waits for your approval in the Inbox." };
      if (schedule.status === "Finished") return { ok: false, error: "That schedule was a one-off, and it has run." };
      const fields = checkFields(command, schedule.from);
      if ("error" in fields) return { ok: false, error: fields.error };
      const next = nextScheduledRun(fields.rule, host.clock.now(), schedule.timeZone);
      if (!next) return { ok: false, error: "That time has already passed." };
      const kept = without(without(without(schedule, "skipIf"), "sendTo"), "nextRunAt");
      const edited = save({ ...kept, ...fields, ...(schedule.status === "Active" && { nextRunAt: next.toISOString() }) });
      arm(edited);
      return changed(edited, "edited", editable(schedule));
    },
    /** The owner's chat words after `schedule`: it always waits for their approval in the Inbox. */
    fromChat(command: ScheduleFromChat): Promise<CommandResult<ScheduleFromChat>> {
      if (!isSurface(command.from)) return Promise.resolve({ ok: false, error: "A schedule must say which Surface it came from." });
      if (typeof command.words !== "string") return Promise.resolve({ ok: false, error: "A schedule needs words saying when and what." });
      const parsed = parseScheduleWords(command.words, host.clock.now(), host.timeZone);
      if ("error" in parsed) return Promise.resolve({ ok: false, error: parsed.error });
      const text = checkText(parsed.text);
      if ("error" in text) return Promise.resolve({ ok: false, error: text.error });
      return add({ ...parsed, text: text.text, from: command.from, slackThread: command.slackThread }, false);
    },
    async change(command: ChangeSchedule): Promise<CommandResult<ChangeSchedule>> {
      if (!isSurface(command.from)) return { ok: false, error: "A change to a schedule must say which Surface it came from." };
      const schedule = find(command.scheduleId);
      if (!schedule) return { ok: false, error: "There is no such schedule." };
      switch (command.change) {
        case "delete": {
          const item = itemOf(schedule);
          if (item) await host.closeInboxItem(item, { outcome: "Withdrawn", from: command.from, comment: "The schedule was deleted." });
          forget(schedule);
          return changed(schedule, "deleted");
        }
        case "pause":
        case "resume": {
          if (schedule.status === "Waiting") return { ok: false, error: "That schedule waits for your approval in the Inbox." };
          if (schedule.status === "Finished") return { ok: false, error: "That schedule was a one-off, and it has run." };
          if (command.change === "pause") {
            if (schedule.status === "Paused") return { ok: true, scheduleId: schedule.id };
            const paused = save({ ...without(schedule, "nextRunAt"), status: "Paused" });
            arm(paused);
            return changed(paused, "paused");
          }
          if (schedule.status === "Active") return { ok: true, scheduleId: schedule.id };
          // From now on: what it would have run while paused is not caught up.
          const next = nextScheduledRun(schedule.rule, host.clock.now(), schedule.timeZone);
          if (!next) return { ok: false, error: "Its time passed while it was paused. Delete it, and schedule it again." };
          const resumed = save({ ...schedule, status: "Active", nextRunAt: next.toISOString() });
          arm(resumed);
          return changed(resumed, "resumed");
        }
        default:
          return { ok: false, error: "A schedule can be paused, resumed or deleted." };
      }
    },
    /** The owner's decision on a schedule asked for in chat: approve lets it run, reject drops it. */
    async resolve(item: ScheduleItem, command: ResolveInboxItem): Promise<CommandResult<ResolveInboxItem>> {
      const schedule = schedules.get(item.scheduleId);
      if (schedule?.status !== "Waiting") {
        await host.closeInboxItem(item, { outcome: "Withdrawn", comment: "The schedule is gone." });
        return { ok: false, error: "That schedule is gone." };
      }
      if (command.decision === "reject") {
        await host.closeInboxItem(item, { outcome: "Rejected", from: command.from });
        forget(schedule);
        await changed(schedule, "rejected");
        return { ok: true };
      }
      const next = nextScheduledRun(schedule.rule, host.clock.now(), schedule.timeZone);
      if (!next) return { ok: false, error: "Its time has already passed. Reject it, and schedule it again." };
      await host.closeInboxItem(item, { outcome: "Approved", from: command.from });
      const approved = save({ ...schedule, status: "Active", nextRunAt: next.toISOString() });
      arm(approved);
      await changed(approved, "approved");
      return { ok: true };
    },
    /**
     * A scheduled run's answer (spec #261): its tracked values are taken out
     * and kept on the schedule, dated with the day the run started in the
     * schedule's time zone, and each series that got one has its factory
     * line. Another Task's answer is left as it is. Called in the Foreman's queue.
     */
    async track(task: AssistantTaskView, answer: string): Promise<{ readonly answer: string; readonly lines: readonly string[] }> {
      if (task.scheduleId === undefined) return { answer, lines: [] };
      const taken = takeTrackedValues(answer);
      const schedule = schedules.get(task.scheduleId);
      if (!schedule || taken.values.length === 0) return { answer: taken.answer, lines: [] };
      const date = trackedDate(new Date(task.startedAt), schedule.timeZone);
      const { series, recorded } = recordTracked(schedule.tracked, taken.values, date);
      if (recorded.length === 0) return { answer: taken.answer, lines: [] };
      const saved = save({ ...schedule, tracked: series });
      await host.emit({ type: "ScheduleTracked", at: host.now(), schedule: saved, change: "recorded", names: recorded });
      const lines = recorded.map((name) => trackedLine(series.find((one) => one.name === name)!, date));
      return { answer: taken.answer, lines };
    },
    /** The owner deletes one tracked value of a schedule, with its points. */
    async deleteTracked(command: DeleteTrackedSeries): Promise<CommandResult<DeleteTrackedSeries>> {
      if (!isSurface(command.from)) return { ok: false, error: "A change to a schedule must say which Surface it came from." };
      const schedule = find(command.scheduleId);
      if (!schedule) return { ok: false, error: "There is no such schedule." };
      const kept = (schedule.tracked ?? []).filter((series) => series.name !== command.name);
      if (kept.length === (schedule.tracked ?? []).length) return { ok: false, error: "That schedule tracks no such value." };
      const saved = save(kept.length === 0 ? without(schedule, "tracked") : { ...schedule, tracked: kept });
      await host.emit({ type: "ScheduleTracked", at: host.now(), schedule: saved, change: "deleted", names: [command.name] });
      return { ok: true, scheduleId: schedule.id };
    },
    /**
     * The owner switched the schedule to a Skill they approved (spec #264):
     * its text becomes theirs again, a short one asking for that Skill. One
     * waiting for approval, or a one-off that ran, isn't switched.
     */
    async switchText(scheduleId: string, text: string): Promise<CommandResult<ChangeSchedule>> {
      const schedule = schedules.get(scheduleId);
      if (!schedule) return { ok: false, error: "That schedule is gone." };
      if (schedule.status === "Waiting") return { ok: false, error: "That schedule waits for your approval in the Inbox." };
      if (schedule.status === "Finished") return { ok: false, error: "That schedule was a one-off, and it has run." };
      return changed(save({ ...schedule, text }), "switched");
    },
    /** Tasks may start again (a drain was cancelled): each Active schedule's timer is set again, so a run that waited starts now. */
    resume(): void {
      for (const schedule of schedules.values()) arm(schedule);
    },
    /** Every schedule, in the order they were made. */
    all(): readonly ScheduleView[] {
      return [...schedules.values()];
    },
    snapshot(): SchedulesState {
      return { schedules: [...schedules.values()], nextNumber };
    },
    /**
     * After a restart: every schedule is back, and each Active one's timer is
     * set again. One whose run fell due while the factory was off runs at
     * once, marked late, and then keeps to its rule from now on.
     */
    restore(state: SchedulesState | undefined): void {
      if (!state) return;
      for (const schedule of state.schedules) save(schedule);
      nextNumber = Math.max(state.nextNumber, ...state.schedules.map((schedule) => schedule.number + 1), 1);
      for (const schedule of schedules.values()) arm(schedule);
    },
  };
}
