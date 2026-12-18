import type { AssistantConversationChoice } from "./assistant-conversations.ts";
import type { ChatAttachment } from "./chat-attachments.ts";
import type { InboxDecision, MergeGateReturn } from "./inbox.ts";
import type { LessonArea, LessonAudience } from "./lesson-tags.ts";
import type { McpSignIn, McpToolDefinition, McpToolSwitch } from "./ports/assistant.ts";
import type { SlackThread, Surface } from "./orders.ts";
import type { DrainView } from "./drain.ts";
import type { ScheduleRule, ScheduleSkipCheck } from "./schedule-rules.ts";
import type { ScheduleSendTo } from "./schedules.ts";
import type { SettingsChange } from "./settings.ts";
import type { TodoChange } from "./todos.ts";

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
  | ResolveConflict
  | AnswerQuestion
  | SetOrderCap
  | UpdateSettings
  | StartAssistantTask
  | CreateSchedule
  | ScheduleFromChat
  | ChangeSchedule
  | EditSchedule
  | DeleteTrackedSeries
  | AddTodo
  | ChangeTodo
  | WatchFromChat
  | ChangeWatch
  | ForgetAssistantMemory
  | ForgetAllAssistantMemory
  | PauseAssistantMemory
  | DecideRememberProposal
  | SaveAsSkill
  | DecideSkillOffer
  | ClearAssistantActivity
  | RebuildSandboxImage
  | McpConnectionCommand
  | Drain
  | CancelDrain;

/**
 * The owner's MCP connection commands (ADR-0017). Only the UI's Assistant
 * settings sends them: the Foreman refuses them from Slack and Telegram, and
 * no env or config file holds a connection.
 */
export type McpConnectionCommand =
  | AddMcpConnection
  | EditMcpConnection
  | RemoveMcpConnection
  | SetMcpConnectionEnabled
  | SetMcpConnectionMayReceiveReads
  | CheckMcpConnection
  | SetMcpToolSwitch
  | ReviewMcpTool;

/** The owner adds an MCP connection: its name, its HTTPS URL and how the gateway signs in. Its tools are listed at once. */
export interface AddMcpConnection {
  readonly type: "AddMcpConnection";
  readonly name: string;
  readonly url: string;
  readonly signIn: McpSignIn;
  /** For `header-token`: the header the token goes in, as the owner named it; none (or empty) for `Authorization: Bearer …`. */
  readonly header?: string;
  /** For `header-token`: the token, which the Foreman keeps only in the Keychain and hands only to the Assistant gateway. */
  readonly token?: string;
  /** For `oauth`, when the server doesn't register clients by itself: the client ID the owner registered with it. */
  readonly clientId?: string;
  /** For `oauth`: that client's secret, if it has one. Kept only in the Keychain. */
  readonly clientSecret?: string;
  readonly from: Surface;
}

/**
 * The owner renames an MCP connection, points it at a new URL (a new server:
 * its tools are listed afresh, and a header token is asked for again),
 * changes how it signs in, or replaces its token or header, or an OAuth
 * connection's client. An empty `header` goes back to `Authorization: Bearer …`.
 */
export interface EditMcpConnection {
  readonly type: "EditMcpConnection";
  readonly name: string;
  readonly newName?: string;
  readonly url?: string;
  readonly signIn?: McpSignIn;
  readonly header?: string;
  readonly token?: string;
  /** For `oauth`: a client ID (and secret) the owner pasted, replacing the client: the owner signs in again with it. */
  readonly clientId?: string;
  readonly clientSecret?: string;
  readonly from: Surface;
}

/** The owner removes an MCP connection, with its switches and pins. */
export interface RemoveMcpConnection {
  readonly type: "RemoveMcpConnection";
  readonly name: string;
  readonly from: Surface;
}

/** The whole-connection switch: an off connection reaches nothing, and keeps its tools' switches and pins. */
export interface SetMcpConnectionEnabled {
  readonly type: "SetMcpConnectionEnabled";
  readonly name: string;
  readonly enabled: boolean;
  readonly from: Surface;
}

/**
 * The connection's "may receive what the Assistant has read" setting, off by
 * default. While it is off, its On tools close for the rest of a Task once
 * the Task has read anything private; Ask tools stay open.
 */
export interface SetMcpConnectionMayReceiveReads {
  readonly type: "SetMcpConnectionMayReceiveReads";
  readonly name: string;
  readonly mayReceiveReads: boolean;
  readonly from: Surface;
}

/** The card's Check: the gateway lists the connection's tools again. */
export interface CheckMcpConnection {
  readonly type: "CheckMcpConnection";
  readonly name: string;
  readonly from: Surface;
}

/**
 * The owner sets one tool's Off / Ask / On switch. `definition` is the tool
 * as the card showed it: Ask or On pins it, and only if it is still the
 * definition the gateway last listed.
 */
export interface SetMcpToolSwitch {
  readonly type: "SetMcpToolSwitch";
  readonly name: string;
  readonly tool: string;
  readonly switch: McpToolSwitch;
  readonly definition: McpToolDefinition;
  readonly from: Surface;
}

/**
 * The owner reviews a tool the server changed or removed since they pinned it
 * (ADR-0017). `keep` keeps its switch and pins `definition`, the tool as the
 * card showed it, only if it is still what the gateway last listed; `off`
 * sets it Off, dropping its pin (and forgetting a tool the server removed).
 */
export interface ReviewMcpTool {
  readonly type: "ReviewMcpTool";
  readonly name: string;
  readonly tool: string;
  readonly decision: "keep" | "off";
  /** For `keep`: the tool as the card showed it. */
  readonly definition?: McpToolDefinition;
  readonly from: Surface;
}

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

/**
 * The owner's answer to a fact the Assistant proposed under an answer
 * (`<remember>`, spec #266, #260): Remember saves it as one of their facts; No
 * doesn't. Nothing is saved without it.
 */
export interface DecideRememberProposal {
  readonly type: "DecideRememberProposal";
  readonly taskId: string;
  /** `r1`, `r2`: which of the Task's proposals. */
  readonly proposalId: string;
  readonly remember: boolean;
  readonly from: Surface;
}

/**
 * `save as skill [name]` under an answer, or Save as skill on the web chat
 * (spec #266, #264): a Task drafts a SKILL.md from that Task's request and
 * answer, which then waits in the Inbox as a Proposed Assistant Skill.
 */
export interface SaveAsSkill {
  readonly type: "SaveAsSkill";
  /** The Task whose answer to save. */
  readonly taskId: string;
  /** The name the owner gave, kebab-case; the draft must carry it. */
  readonly name?: string;
  readonly from: Surface;
  /** Set when asked in Slack: the thread the drafting Task answers in. */
  readonly slackThread?: SlackThread;
}

/** The owner's yes or no on a Task's offer: a schedule's Draft it / No, or Switch / Keep it once its Skill is added. */
export interface DecideSkillOffer {
  readonly type: "DecideSkillOffer";
  readonly taskId: string;
  readonly accept: boolean;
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
 * The owner asks for a Target Repo's sandbox image to be built again now, from
 * its Target Repo page: its `.sandcastle/Dockerfile` read afresh from its
 * default branch, built through the build queue without the layer cache.
 */
export interface RebuildSandboxImage {
  readonly type: "RebuildSandboxImage";
  readonly targetRepo: string;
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
  /** The Assistant page's form only: also send each run to the owner's Slack DM or Telegram chat. */
  readonly sendTo?: ScheduleSendTo;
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

/**
 * The owner edits a schedule on the Assistant page's form (#269): its text,
 * rule, skip check and Send to are replaced in place, checked as
 * CreateSchedule checks them. Its id, number, time zone, Surface, Slack
 * thread, tracked values and last run stay, and a paused one stays paused.
 * Only the UI sends it, for the owner: nothing the Assistant says or reads can.
 */
export interface EditSchedule {
  readonly type: "EditSchedule";
  /** The schedule's id, or its number as Surfaces show it ("3"). */
  readonly scheduleId: string;
  readonly text: string;
  readonly rule: ScheduleRule;
  /** Missing clears the skip check. */
  readonly skipIf?: ScheduleSkipCheck;
  /** Missing sends runs to where the schedule was made alone. */
  readonly sendTo?: ScheduleSendTo;
  readonly from: Surface;
}

/** The owner deletes one value a schedule tracks (spec #261), with all its points. */
export interface DeleteTrackedSeries {
  readonly type: "DeleteTrackedSeries";
  /** The schedule's id, or its number as Surfaces show it ("3"). */
  readonly scheduleId: string;
  /** The tracked value's name, exactly as the schedule shows it. */
  readonly name: string;
  readonly from: Surface;
}

/**
 * The owner typed `watch …` in chat (spec #262): Slack, Telegram or the
 * Assistant chat. The words say where to look and what to do ("mail
 * from:dana subject:invoice then tell me"); the factory reads them with no
 * model. It always waits for the owner's approval in the Inbox before it is
 * checked. Only a Surface sends it, for the owner: nothing the Assistant
 * says or reads can.
 */
export interface WatchFromChat {
  readonly type: "WatchFromChat";
  /** The owner's words after `watch`. */
  readonly words: string;
  readonly from: Surface;
  /** Set when asked in Slack: the thread or DM an "ask the Assistant" watch's Tasks answer in. */
  readonly slackThread?: SlackThread;
}

/** Pauses, resumes or deletes a watch, named by its id or its number. */
export interface ChangeWatch {
  readonly type: "ChangeWatch";
  /** The watch's id, or its number as Surfaces show it ("3"). */
  readonly watchId: string;
  readonly change: WatchChange;
  readonly from: Surface;
}

export type WatchChange = "pause" | "resume" | "delete";

/**
 * The owner adds a to-do in their own words (`todo …` on any Surface, or the
 * Assistant page's To-dos tab). No model reads it.
 */
export interface AddTodo {
  readonly type: "AddTodo";
  readonly text: string;
  /** `YYYY-MM-DD`, or the owner's day words ("friday", "tomorrow", "next week", "25 dec"), read as a day in their time zone (#270). */
  readonly due?: string;
  readonly from: Surface;
}

/** The owner marks a to-do done, snoozes it until tomorrow or next week, or deletes it, named by its id or its number. */
export interface ChangeTodo {
  readonly type: "ChangeTodo";
  /** The to-do's id, or its number as Surfaces show it ("3"). */
  readonly todoId: string;
  readonly change: TodoChange;
  readonly from: Surface;
}

/** The owner gives the Assistant a Task, such as read-only research. */
export interface StartAssistantTask {
  readonly type: "StartAssistantTask";
  /** The owner's request, in their words. */
  readonly text: string;
  /** The Surface the owner asked on. */
  readonly from: Surface;
  /** Set when the owner asked in Slack: the thread the answer goes to. */
  readonly slackThread?: SlackThread;
  /** Files sent with the message. Only their names are kept; a message with no words and only audio starts no Task (`audioOnlyReply`). */
  readonly attachments?: readonly ChatAttachment[];
  /**
   * The conversation the message continues, or "new". Missing, the Surface's
   * rule picks: Slack's thread, Telegram's latest within 30 minutes, the web's
   * new chat (assistant-conversations.ts, `pickConversation`).
   */
  readonly conversation?: AssistantConversationChoice;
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
 * "Resolve the conflict", the owner's third choice on a FailedTicket item
 * whose Ticket stopped because conflict passes kept leaving the same
 * conflict: one more conflict pass, with a fresh prompt, instead of a fresh
 * round of attempts (Retry anyway) or taking it over. Refused on any other
 * item, and from Telegram.
 */
export interface ResolveConflict {
  readonly type: "ResolveConflict";
  readonly itemId: string;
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
  /** Approving an Order suggestion only: several Target Repos (first first) instead of the ones the Assistant named. Wins over `targetRepo`. */
  readonly targetRepos?: readonly string[];
  /** Approving a Brain lesson only: who it's for, instead of the audience the Retro proposed. */
  readonly audience?: readonly LessonAudience[];
  /** Approving a Brain lesson only: the areas it applies to, instead of the ones the Retro proposed. */
  readonly areas?: readonly LessonArea[];
  /**
   * Approving the spec Gate only: the Order's cap from now on, as the owner set it.
   * Without one, the cap is set from the estimate when the Tickets are cut.
   */
  readonly capUsd?: number;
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
  /**
   * The owner's decision on the Target Repo the round proposes adding
   * (`GrillingRound.proposedRepo`): required when it proposes one, refused when
   * it doesn't. Accepting adds the repo; declining leaves the list as it was.
   */
  readonly proposedRepo?: ProposedRepoDecision;
  /** The Surface the owner answered on, so the others can mirror it. */
  readonly from: Surface;
}

export type ProposedRepoDecision = "accept" | "decline";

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
  /**
   * The Order's Target Repos, in order: the first is where its spec issue
   * lives. Each is `owner/name`, a folder path or a Local repo's `local/…`;
   * all on GitHub or all Local. A repo named twice counts once.
   */
  readonly targetRepos?: readonly string[];
  /** The one Target Repo of a single-repo Order, as callers gave it before Orders had several. Used when `targetRepos` is absent. */
  readonly targetRepo?: string;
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

/**
 * Where a restart may be asked for: the web UI (Factory settings → Restart),
 * or `cli`, the owner's `npm run restart:drain` on the factory's Mac, which
 * posts to the local API logged in with the owner's session. Never Slack or
 * Telegram.
 */
export type DrainOrigin = Surface | "cli";

/**
 * Restart when idle (spec #175 change 9): no new Run or Assistant Task
 * starts, and once none is at work the factory exits for launchd to start it
 * again. Only the web UI and the CLI send it.
 */
export interface Drain {
  readonly type: "Drain";
  readonly from: DrainOrigin;
}

/** Lifts a drain that hasn't restarted yet: work starts again. Only the web UI and the CLI send it. */
export interface CancelDrain {
  readonly type: "CancelDrain";
  readonly from: DrainOrigin;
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
  | (C extends UpdateSettings | RebuildSandboxImage | CancelDrain
      ? { readonly ok: true }
      : C extends Drain
        ? { readonly ok: true; readonly drain: DrainView }
      : C extends ResolveInboxItem
        ? { readonly ok: true; readonly orderId?: string }
      : C extends ResolveConflict
        ? { readonly ok: true; readonly orderId: string }
        : C extends StartAssistantTask
          ? { readonly ok: true; readonly taskId: string; readonly queued?: true }
          : C extends CreateSchedule | ScheduleFromChat | ChangeSchedule | EditSchedule | DeleteTrackedSeries
            ? { readonly ok: true; readonly scheduleId: string }
          : C extends AddTodo | ChangeTodo
            ? { readonly ok: true; readonly todoId: string }
          : C extends WatchFromChat | ChangeWatch
            ? { readonly ok: true; readonly watchId: string }
            : C extends AssistantMemoryCommand
              ? { readonly ok: true; readonly forgotten: number; readonly paused: boolean }
              : C extends DecideRememberProposal
                ? { readonly ok: true; readonly factNumber?: number }
              : C extends SaveAsSkill
                ? { readonly ok: true; readonly taskId: string }
              : C extends DecideSkillOffer
                ? { readonly ok: true; readonly taskId?: string }
              : C extends ClearAssistantActivity
                ? { readonly ok: true; readonly removed: number }
                : C extends McpConnectionCommand
                  ? { readonly ok: true; readonly name: string }
                  : { readonly ok: true; readonly orderId: string })
  | CommandRefusal;
