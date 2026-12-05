import type { InboxDecision, MergeGateReturn } from "./inbox.ts";
import type { LessonArea, LessonAudience } from "./lesson-tags.ts";
import type { SlackThread, Surface } from "./orders.ts";
import type { ScheduleRule, ScheduleSkipCheck } from "./schedule-rules.ts";
import type { SettingsChange } from "./settings.ts";

/**
 * Commands are the only way a Surface asks the Foreman to do something.
 * Every Surface sends the same commands (ADR-0005).
 */
export type ForemanCommand =
  | StartOrder
  | LinkSlackThread
  | Answer
  | AbandonOrder
  | DeleteOrder
  | ResolveInboxItem
  | AnswerQuestion
  | SetOrderCap
  | UpdateSettings
  | StartAssistantTask
  | CreateSchedule
  | ScheduleFromChat
  | ChangeSchedule
  | ForgetAssistantMemory
  | ForgetAllAssistantMemory
  | PauseAssistantMemory
  | ClearAssistantActivity;

/** The owner forgets one thing the Assistant remembers, by its memory entry id. */
export interface ForgetAssistantMemory {
  readonly type: "ForgetAssistantMemory";
  readonly entryId: string;
  readonly from: Surface;
}

/** The owner makes the Assistant forget everything it remembers. */
export interface ForgetAllAssistantMemory {
  readonly type: "ForgetAllAssistantMemory";
  readonly from: Surface;
}

/** The owner stops the Assistant making new memories (`paused`), or lets it again. */
export interface PauseAssistantMemory {
  readonly type: "PauseAssistantMemory";
  readonly paused: boolean;
  readonly from: Surface;
}

/** The memory commands. */
export type AssistantMemoryCommand = ForgetAssistantMemory | ForgetAllAssistantMemory | PauseAssistantMemory;

/** The owner clears what the Assistant read: its whole access log. */
export interface ClearAssistantActivity {
  readonly type: "ClearAssistantActivity";
  /** The Surface the owner cleared it on. */
  readonly from: Surface;
}

/**
 * The owner schedules an Assistant Task on the Assistant page's Schedules
 * form: it is active at once. From any other Surface it waits for the
 * owner's approval in the Inbox, like a schedule asked for in chat.
 */
export interface CreateSchedule {
  readonly type: "CreateSchedule";
  /** What each run asks the Assistant, in the owner's words. */
  readonly text: string;
  readonly rule: ScheduleRule;
  /** A free check before each run; nothing found skips it. */
  readonly skipIf?: ScheduleSkipCheck;
  readonly from: Surface;
  /** Set when made in Slack: the thread or DM each run answers in. */
  readonly slackThread?: SlackThread;
}

/**
 * The owner typed `schedule ...` in chat: Slack, or the Assistant chat. The
 * words say when and what ("every monday 8:00 summarise my mail"). It always
 * waits for the owner's approval in the Inbox before it runs. Only a Surface
 * sends it, for the owner: nothing the Assistant says or reads can.
 */
export interface ScheduleFromChat {
  readonly type: "ScheduleFromChat";
  /** The owner's words after `schedule`. */
  readonly words: string;
  readonly from: Surface;
  /** Set when asked in Slack: the thread or DM each run answers in. */
  readonly slackThread?: SlackThread;
}

/** Pauses, resumes or deletes a schedule, named by its id or its number. */
export interface ChangeSchedule {
  readonly type: "ChangeSchedule";
  /** The schedule's id, or its number as Surfaces show it ("3"). */
  readonly scheduleId: string;
  readonly change: ScheduleChange;
  readonly from: Surface;
}

export type ScheduleChange = "pause" | "resume" | "delete";

/** The owner gives the Assistant a Task, such as read-only research. */
export interface StartAssistantTask {
  readonly type: "StartAssistantTask";
  /** The owner's request, in their words. */
  readonly text: string;
  /** The Surface the owner asked on. */
  readonly from: Surface;
  /** Set when the owner asked in Slack: the thread the answer goes to. */
  readonly slackThread?: SlackThread;
}

/** The owner's reply to an agent's Question in the Inbox. It resumes the waiting Run in its same session. */
export interface AnswerQuestion {
  readonly type: "AnswerQuestion";
  readonly itemId: string;
  readonly text: string;
  /** The Surface the owner answered on. */
  readonly from: Surface;
}

/**
 * The owner's decision on an open Inbox item. Approving the spec Gate moves the
 * Order to Ticketing; rejecting it needs a comment and resumes grilling with it.
 * For a cap item, approve means continue and reject means stop.
 */
export interface ResolveInboxItem {
  readonly type: "ResolveInboxItem";
  readonly itemId: string;
  readonly decision: InboxDecision;
  /** The owner's reason. Required to reject. */
  readonly comment?: string;
  /** Required to reject the merge Gate: back to Building (the comment becomes Tickets) or to Grilling. */
  readonly backTo?: MergeGateReturn;
  /** Approving an Order suggestion only: the owner's rewrite of its request, used instead of the Assistant's. */
  readonly request?: string;
  /** Approving an Order suggestion only: the Target Repo, as `owner/name`, instead of the one the Assistant named. */
  readonly targetRepo?: string;
  /** Approving a Brain lesson only: who it's for, instead of the audience the Retro proposed. */
  readonly audience?: readonly LessonAudience[];
  /** Approving a Brain lesson only: the areas it applies to, instead of the ones the Retro proposed. */
  readonly areas?: readonly LessonArea[];
  /** The Surface the owner acted on. */
  readonly from: Surface;
}

/**
 * The owner's reply to the grilling round the Order is waiting on. It resumes
 * the PM Run. When no round is waiting and the Order has exactly one open
 * Question, it answers that Question instead.
 */
export interface Answer {
  readonly type: "Answer";
  readonly orderId: string;
  readonly text: string;
  /** The Surface the owner answered on, so the others can mirror it. */
  readonly from: Surface;
}

/** Stops an open Order for good, along with its Runs. */
export interface AbandonOrder {
  readonly type: "AbandonOrder";
  readonly orderId: string;
  /** The Surface the owner abandoned it from. */
  readonly from: Surface;
}

/**
 * Deletes a finished (Closed) or Abandoned Order: it leaves every view, and
 * its local leftovers (sandbox worktrees, the factory's local branches for it,
 * evidence files) are removed. Its OrderDeleted event and its spend stay.
 * Nothing on GitHub is touched. Only the web UI may send it.
 */
export interface DeleteOrder {
  readonly type: "DeleteOrder";
  readonly orderId: string;
  /** The Surface the owner deleted it from: only "ui" is accepted. */
  readonly from: Surface;
}

export interface StartOrder {
  readonly type: "StartOrder";
  /** The owner's request, in their words. */
  readonly request: string;
  /** The Target Repo, as `owner/name`. */
  readonly targetRepo: string;
  /** Set when the Order was started from Slack: the thread that becomes the Order's thread. */
  readonly slackThread?: SlackThread;
}

/** Gives an Order started elsewhere the Slack thread that the Slack Surface opened for it. */
export interface LinkSlackThread {
  readonly type: "LinkSlackThread";
  readonly orderId: string;
  readonly slackThread: SlackThread;
}

/** Sets one Order's cap in estimated dollars. Raising it past the Order's Cost resumes a paused Order. */
export interface SetOrderCap {
  readonly type: "SetOrderCap";
  readonly orderId: string;
  readonly capUsd: number;
  readonly from: Surface;
}

/** Changes some of the factory's Settings; the rest keep their values. */
export interface UpdateSettings {
  readonly type: "UpdateSettings";
  readonly settings: SettingsChange;
  readonly from: Surface;
}

export interface CommandRefusal {
  readonly ok: false;
  readonly error: string;
}

/**
 * What a command returns. Commands about one Order name it; Settings are
 * factory-wide; an Inbox item may or may not belong to an Order.
 */
export type CommandResult<C extends ForemanCommand = ForemanCommand> =
  | (C extends UpdateSettings
      ? { readonly ok: true }
      : C extends ResolveInboxItem
        ? { readonly ok: true; readonly orderId?: string }
        : C extends StartAssistantTask
          ? { readonly ok: true; readonly taskId: string }
          : C extends CreateSchedule | ScheduleFromChat | ChangeSchedule
            ? { readonly ok: true; readonly scheduleId: string }
            : C extends AssistantMemoryCommand
              ? { readonly ok: true; readonly forgotten: number; readonly paused: boolean }
              : C extends ClearAssistantActivity
                ? { readonly ok: true; readonly removed: number }
                : { readonly ok: true; readonly orderId: string })
  | CommandRefusal;
