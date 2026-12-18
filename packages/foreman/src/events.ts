import type { AssistantNotice } from "./assistant-heartbeat.ts";
import type { AssistantTaskView } from "./assistant-tasks.ts";
import type { ConnectionChangeReason, ConnectionView } from "./connections.ts";
import type { CostReport } from "./costs.ts";
import type { DrainView } from "./drain.ts";
import type { OrderBlockedNotice } from "./order-blocked.ts";
import type { Settings } from "./settings.ts";
import type { InboxItem } from "./inbox.ts";
import type { ConversationMessage, OrderView, Surface, SupervisorAssessment, SupervisorIntervention } from "./orders.ts";
import type { AssistantGitHubState } from "./ports/assistant.ts";
import type { ScheduleChangeKind, ScheduleEditable, ScheduleView } from "./schedules.ts";
import type { WatchChangeKind, WatchView } from "./watches.ts";
import type { McpConnectionView } from "./mcp-connections.ts";
import type { AssistantMcpToolDrift, McpToolSwitch } from "./ports/assistant.ts";
import type { SkillVersion } from "./skill-library.ts";
import type { TodoChangeKind, TodoView } from "./todos.ts";

/**
 * The Foreman's single event stream. Surfaces render these; they never derive
 * state on their own. Each event carries the full view of what changed so a
 * Surface can upsert it without knowing any lifecycle rules.
 */
export type ForemanEvent =
  | OrderCreated
  | SlackThreadLinked
  | OrderPhaseChanged
  | OrderDeleted
  | RunStarted
  | RunFinished
  | RunFailed
  | RunProgressed
  | SupervisorAssessed
  | SupervisorIntervened
  | MessagePosted
  | InboxItemOpened
  | InboxItemUpdated
  | InboxItemResolved
  | TicketStateChanged
  | CostUpdated
  | OrderCapChanged
  | OrderHeld
  | OrderReleased
  | TargetRepoAdded
  | SettingsChanged
  | AssistantTaskQueued
  | AssistantTaskStarted
  | AssistantTaskProgressed
  | AssistantTaskFinished
  | AssistantTaskFailed
  | AssistantApprovalChanged
  | AssistantRememberDecided
  | AssistantSkillOfferChanged
  | AssistantNoticePosted
  | ConnectionChanged
  | AssistantGitHubReported
  | ScheduleCreated
  | ScheduleChanged
  | ScheduleRan
  | ScheduleSkipped
  | ScheduleTracked
  | TodoChanged
  | WatchCreated
  | WatchChanged
  | AssistantMemoryChanged
  | AssistantActivityCleared
  | McpConnectionChanged
  | McpConnectionRemoved
  | SandboxImageChanged
  | DrainChanged
  | OrderBlocked;

/**
 * What changed an MCP connection: the owner added, edited, turned on or off, switched or reviewed a tool, or changed
 * whether it may receive what the Assistant has read (`reads-switched`), or the gateway listed its tools, or an OAuth
 * sign-in finished or failed.
 */
export type McpConnectionChange =
  | "added"
  | "edited"
  | "turned-on"
  | "turned-off"
  | "checked"
  | "tool-switched"
  | "tool-reviewed"
  | "reads-switched"
  | "signed-in"
  | "sign-in-failed";

/**
 * An MCP connection changed (ADR-0017). `connection` is its view then: its
 * name, URL, switches and tools as listed, never a secret.
 */
export interface McpConnectionChanged {
  readonly type: "McpConnectionChanged";
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  readonly change: McpConnectionChange;
  readonly connection: McpConnectionView;
  /** Who changed it; none when the factory's heartbeat had the gateway list the tools. */
  readonly from?: Surface;
  /** For `tool-switched` and `tool-reviewed`: which tool, and its switch now. */
  readonly tool?: string;
  readonly switch?: McpToolSwitch;
  /** For `checked` that listed the tools: what the gateway reported changed, new and gone since the pins. */
  readonly drift?: AssistantMcpToolDrift;
  /** For `edited` with a new name: the name it had. */
  readonly previousName?: string;
  readonly order?: undefined;
}

/** The owner removed an MCP connection, with its switches and pins. */
export interface McpConnectionRemoved {
  readonly type: "McpConnectionRemoved";
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  readonly name: string;
  readonly from: Surface;
  readonly order?: undefined;
}

/**
 * A Target Repo's Repo image changed: it started or finished building,
 * failed, or the owner chose Use the base image or Rebuild. Without a
 * `targetRepo`, the Base image did, which every repo's depends on. Its page
 * reads the repo's image again (`Foreman.sandboxImage`).
 */
export interface SandboxImageChanged {
  readonly type: "SandboxImageChanged";
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  /** The repo whose image changed; none when it was the Base image. */
  readonly targetRepo?: string;
  readonly order?: undefined;
}

/**
 * An item that stops an Order (a Question, an OrderCap or a FailedTicket) is
 * still open a minute after it opened: the owner's phone hears of it, once
 * (order-blocked.ts). A notice only; the item is decided where it always is.
 */
export interface OrderBlocked {
  readonly type: "OrderBlocked";
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  readonly notice: OrderBlockedNotice;
  readonly order?: undefined;
}

/**
 * The owner asked the factory to restart when idle (Drain), or cancelled it,
 * or what it waits for changed, or nothing is left and it restarts. Without
 * `drain` the factory no longer drains.
 */
export interface DrainChanged {
  readonly type: "DrainChanged";
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  readonly drain?: DrainView;
  readonly order?: undefined;
}

/**
 * The owner forgot something the Assistant remembered, forgot everything, or
 * paused or resumed new memories. It names the entry and counts what was
 * forgotten, but holds nothing of what the memory said.
 */
export interface AssistantMemoryChanged {
  readonly type: "AssistantMemoryChanged";
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  readonly change: AssistantMemoryChangeKind;
  /** The memory entry forgotten, for Forgot. */
  readonly entryId?: string;
  readonly forgotten: number;
  readonly from: Surface;
  readonly order?: undefined;
}

export type AssistantMemoryChangeKind = "Forgot" | "ForgotEverything" | "Paused" | "Resumed";

/** The owner cleared what the Assistant read: its access log, `removed` entries. Nothing the entries held is in the event. */
export interface AssistantActivityCleared {
  readonly type: "AssistantActivityCleared";
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  readonly from: Surface;
  readonly removed: number;
  readonly order?: undefined;
}

interface ScheduleEvent {
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  readonly schedule: ScheduleView;
  readonly order?: undefined;
}

/** The owner scheduled an Assistant Task: active at once from the Schedules form, else waiting for approval in the Inbox. */
export interface ScheduleCreated extends ScheduleEvent {
  readonly type: "ScheduleCreated";
}

/**
 * The owner approved, rejected, paused, resumed, deleted or edited a
 * schedule, or switched it to a Skill. A rejected or deleted one is gone.
 */
export interface ScheduleChanged extends ScheduleEvent {
  readonly type: "ScheduleChanged";
  readonly change: ScheduleChangeKind;
  /** An edit's old values (#269); `schedule` holds the new ones. */
  readonly before?: ScheduleEditable;
}

/** A schedule's run started its Assistant Task, `taskId`. `late` when the run was missed while the factory was off. */
export interface ScheduleRan extends ScheduleEvent {
  readonly type: "ScheduleRan";
  readonly taskId: string;
  readonly late: boolean;
}

/**
 * A schedule's tracked values changed (spec #261): a run's answer added a
 * point to the series `names`, or the owner deleted one. `schedule` carries
 * them all as they stand.
 */
export interface ScheduleTracked extends ScheduleEvent {
  readonly type: "ScheduleTracked";
  readonly change: "recorded" | "deleted";
  readonly names: readonly string[];
}

/**
 * A to-do was added (by the owner, or from an Assistant answer), marked
 * done, snoozed or deleted. `todo` is its view then; a deleted one is gone.
 */
export interface TodoChanged {
  readonly type: "TodoChanged";
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  readonly change: TodoChangeKind;
  readonly todo: TodoView;
  /** Who changed it; none when an Assistant answer added it. */
  readonly from?: Surface;
  readonly order?: undefined;
}

interface WatchEvent {
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  readonly watch: WatchView;
  readonly order?: undefined;
}

/** The owner asked for a watch in chat (spec #262): it waits for their approval in the Inbox. */
export interface WatchCreated extends WatchEvent {
  readonly type: "WatchCreated";
}

/**
 * The owner approved, rejected, paused, resumed or deleted a watch (a
 * rejected or deleted one is gone), or a check changed it: it recorded
 * what's there, fired, failed, or paused itself.
 */
export interface WatchChanged extends WatchEvent {
  readonly type: "WatchChanged";
  readonly change: WatchChangeKind;
}

/** A schedule's skip check found nothing, so the run was skipped at no Cost: `reason` says what it looked for. */
export interface ScheduleSkipped extends ScheduleEvent {
  readonly type: "ScheduleSkipped";
  readonly reason: string;
}

/**
 * A connection's state was recorded: the owner changed it, the factory
 * started, or the service refused it (`reason`, a fixed word). `connection`
 * is its view then, which never holds a secret.
 */
export interface ConnectionChanged {
  readonly type: "ConnectionChanged";
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  readonly reason: ConnectionChangeReason;
  readonly connection: ConnectionView;
  readonly order?: undefined;
}

/** The Assistant said whether it reads the owner's GitHub and its notifications: GitHub refused a token, say. */
export interface AssistantGitHubReported {
  readonly type: "AssistantGitHubReported";
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  readonly github: AssistantGitHubState;
  readonly order?: undefined;
}

/** The Assistant tells the owner something unasked: the morning digest, or urgent news from a heartbeat. */
export interface AssistantNoticePosted {
  readonly type: "AssistantNoticePosted";
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  readonly notice: AssistantNotice;
  readonly order?: undefined;
}

/**
 * Something the Assistant proposed changed state: it opened in the Inbox, the
 * owner decided on it, or an approved action was carried out or failed.
 * `itemId` names it among `task.approvals`.
 */
export interface AssistantApprovalChanged extends AssistantTaskEvent {
  readonly type: "AssistantApprovalChanged";
  readonly itemId: string;
}

/**
 * The owner decided on a fact the Assistant proposed under an answer:
 * `proposalId` names it among `task.rememberProposals`.
 */
export interface AssistantRememberDecided extends AssistantTaskEvent {
  readonly type: "AssistantRememberDecided";
  readonly proposalId: string;
}

/**
 * A Task's Skill offer (spec #266, #264) appeared after its answer (Switch
 * the schedule to the Skill?, once the Skill is added) or was decided; or a
 * factory line was added under a drafting Task's answer. `task.skillOffer` holds it.
 */
export interface AssistantSkillOfferChanged extends AssistantTaskEvent {
  readonly type: "AssistantSkillOfferChanged";
}

interface AssistantTaskEvent {
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  readonly task: AssistantTaskView;
  readonly order?: undefined;
}

/** The owner wrote to a conversation whose Task is still at work: this one waits for that answer (`task.status` is Queued). */
export interface AssistantTaskQueued extends AssistantTaskEvent {
  readonly type: "AssistantTaskQueued";
}

/** The owner gave the Assistant a Task, and it is working on it. */
export interface AssistantTaskStarted extends AssistantTaskEvent {
  readonly type: "AssistantTaskStarted";
}

/**
 * The Task did something new as it works: `task.steps` ends with its latest
 * step, or `task.checklist` changed. At most one every few seconds per Task
 * (assistant-task-progress.ts); the Task keeps every step in between.
 */
export interface AssistantTaskProgressed extends AssistantTaskEvent {
  readonly type: "AssistantTaskProgressed";
}

/** The Assistant answered: `task.result`. */
export interface AssistantTaskFinished extends AssistantTaskEvent {
  readonly type: "AssistantTaskFinished";
}

/** The Assistant couldn't do the Task: `task.failure` says why. */
export interface AssistantTaskFailed extends AssistantTaskEvent {
  readonly type: "AssistantTaskFailed";
}

/**
 * Spend changed, or whether new Runs may start did. When a Run reported its
 * Cost, `order` and `runId` say which; when an Assistant Task did,
 * `assistantTask` does. `report` is always the factory's totals.
 */
export interface CostUpdated {
  readonly type: "CostUpdated";
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  readonly report: CostReport;
  readonly order?: OrderView;
  readonly runId?: string;
  readonly assistantTask?: AssistantTaskView;
}

/** The Order has a new cap, `order.costCapUsd`. */
export interface OrderCapChanged extends OrderEvent {
  readonly type: "OrderCapChanged";
}

/** The Order is on hold: it starts no new Runs, and `order.hold` says why. */
export interface OrderHeld extends OrderEvent {
  readonly type: "OrderHeld";
}

/**
 * The owner accepted the grilling PM's proposed Target Repo: `targetRepo` is
 * now the last of `order.targetRepos`. Declining records nothing.
 */
export interface TargetRepoAdded extends OrderEvent {
  readonly type: "TargetRepoAdded";
  readonly targetRepo: string;
  /** The Surface the owner accepted it on. */
  readonly from: Surface;
}

/** The Order is off hold and may start Runs again. */
export interface OrderReleased extends OrderEvent {
  readonly type: "OrderReleased";
}

/** The owner changed the factory's Settings. */
export interface SettingsChanged {
  readonly type: "SettingsChanged";
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  readonly settings: Settings;
  readonly order?: undefined;
}

interface OrderEvent {
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  readonly order: OrderView;
}

export interface OrderCreated extends OrderEvent {
  readonly type: "OrderCreated";
}

/**
 * The owner deleted a Closed or Abandoned Order: it is gone from every view.
 * The event names it but carries no Order view, so no Surface brings it back;
 * the log keeps it as the record that the Order existed and was deleted.
 */
export interface OrderDeleted {
  readonly type: "OrderDeleted";
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  readonly orderId: string;
  /** The owner's request, so the record says what the Order was. */
  readonly request: string;
  readonly targetRepo: string;
  /** The phase it was deleted in. */
  readonly phase: "Closed" | "Abandoned";
  readonly from: Surface;
  readonly order?: undefined;
}

/** An Order started elsewhere now has its own Slack thread. */
export interface SlackThreadLinked extends OrderEvent {
  readonly type: "SlackThreadLinked";
}

/** The Order moved to `order.phase`. */
export interface OrderPhaseChanged extends OrderEvent {
  readonly type: "OrderPhaseChanged";
}

export interface RunStarted extends OrderEvent {
  readonly type: "RunStarted";
  readonly runId: string;
}

export interface RunFinished extends OrderEvent {
  readonly type: "RunFinished";
  readonly runId: string;
}

export interface RunFailed extends OrderEvent {
  /** Also sent for a Run that was interrupted (status Interrupted) or failed to start its sandbox (SandboxFailed), neither a failed attempt. */
  readonly type: "RunFailed";
  readonly runId: string;
  readonly reason: string;
}

/**
 * A working Run did something; its view's `activity` ends with it. Or, with
 * `skill`, it loaded that Skill from the Skill Library for the first time,
 * and its view's `skillsUsed` ends with it.
 */
export interface RunProgressed extends OrderEvent {
  readonly type: "RunProgressed";
  readonly runId: string;
  readonly skill?: SkillVersion;
}

/**
 * The Supervisor assessed a working Run: its scores, the action the policy
 * chose and why, the bytes it sent and what it left out. The log keeps every
 * one, so new thresholds can be replayed against history.
 */
export interface SupervisorAssessed extends OrderEvent {
  readonly type: "SupervisorAssessed";
  readonly runId: string;
  readonly assessment: SupervisorAssessment;
}

/** The Supervisor steered or stopped a Run, or asked the owner about it. */
export interface SupervisorIntervened extends OrderEvent {
  readonly type: "SupervisorIntervened";
  readonly runId: string;
  readonly intervention: SupervisorIntervention;
}

/** One of the Order's Tickets moved to a new state, e.g. Ready when its blockers are done. */
export interface TicketStateChanged extends OrderEvent {
  readonly type: "TicketStateChanged";
  readonly ticketId: string;
}

/** A message joined the Order's conversation; `order.conversation` ends with it. */
export interface MessagePosted extends OrderEvent {
  readonly type: "MessagePosted";
  readonly message: ConversationMessage;
}

interface InboxEvent {
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  readonly item: InboxItem;
  /** The Order the item belongs to, when it belongs to one. */
  readonly order?: OrderView;
}

/** Something new is waiting on the owner. */
export interface InboxItemOpened extends InboxEvent {
  readonly type: "InboxItemOpened";
}

/** An open Inbox item changed while it waits, e.g. a merge Gate's local tests ended: `item` is its newer self. */
export interface InboxItemUpdated extends InboxEvent {
  readonly type: "InboxItemUpdated";
}

/** An Inbox item is no longer waiting: `item.resolution` says how it ended, on every Surface. */
export interface InboxItemResolved extends InboxEvent {
  readonly type: "InboxItemResolved";
}
