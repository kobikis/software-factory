import type { ConnectionChangeReason, ConnectionView } from "./connections.ts";
import type { CostReport } from "./costs.ts";
import type { DrainView } from "./drain.ts";
import type { OrderBlockedNotice } from "./order-blocked.ts";
import type { Settings } from "./settings.ts";
import type { SkillVersion } from "./skill-library.ts";
import type { InboxItem } from "./inbox.ts";
import type { McpConnectionView } from "./mcp-connections.ts";
import type { ConversationMessage, OrderView, Surface, SupervisorAssessment, SupervisorIntervention } from "./orders.ts";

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
  | ConnectionChanged
  | FactoryMcpConnectionChanged
  | FactoryMcpConnectionRemoved
  | SandboxImageChanged
  | DrainChanged
  | OrderBlocked;

/**
 * Every event type the Foreman emits now. The event log may hold rows of
 * types an earlier factory had, such as the Assistant's before it moved to
 * kobikis/qbot (spec #275): what reads the log passes those by.
 */
const EVENT_TYPES: { readonly [Type in ForemanEvent["type"]]: true } = {
  OrderCreated: true,
  SlackThreadLinked: true,
  OrderPhaseChanged: true,
  OrderDeleted: true,
  RunStarted: true,
  RunFinished: true,
  RunFailed: true,
  RunProgressed: true,
  SupervisorAssessed: true,
  SupervisorIntervened: true,
  MessagePosted: true,
  InboxItemOpened: true,
  InboxItemUpdated: true,
  InboxItemResolved: true,
  TicketStateChanged: true,
  CostUpdated: true,
  OrderCapChanged: true,
  OrderHeld: true,
  OrderReleased: true,
  TargetRepoAdded: true,
  SettingsChanged: true,
  ConnectionChanged: true,
  FactoryMcpConnectionChanged: true,
  FactoryMcpConnectionRemoved: true,
  SandboxImageChanged: true,
  DrainChanged: true,
  OrderBlocked: true,
};

/** Whether `type` is an event type the Foreman emits now, rather than one only an earlier factory did. */
export function isForemanEventType(type: unknown): type is ForemanEvent["type"] {
  return typeof type === "string" && Object.hasOwn(EVENT_TYPES, type);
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
 * An item that stops an Order (a Question, an OrderCap, a FailedTicket or a ReadinessFailed) is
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

/**
 * What changed an MCP connection (ADR-0023): the owner added or edited it,
 * switched or reviewed a tool, ticked its agent roles or Target Repos, signed
 * in with OAuth (or a Connect failed), or the factory listed its tools.
 */
export type McpConnectionChange = "added" | "edited" | "checked" | "tool-switched" | "tool-reviewed" | "roles-ticked" | "repos-ticked" | "signed-in" | "sign-in-failed";

/** How a listing differs from the pins, by tool name: changed since reviewed, not reviewed yet, and reviewed but no longer listed. */
export interface McpToolDrift {
  readonly changed: readonly string[];
  readonly new: readonly string[];
  readonly gone: readonly string[];
}

/**
 * An MCP connection for Factory Runs changed (ADR-0023). `connection` is its
 * view then: never a credential. Named apart from the Assistant's old
 * `McpConnectionChanged`, whose rows an older event log may still hold.
 */
export interface FactoryMcpConnectionChanged {
  readonly type: "FactoryMcpConnectionChanged";
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  readonly change: McpConnectionChange;
  readonly connection: McpConnectionView;
  /** Who changed it; none when the factory listed the tools on its own. */
  readonly from?: Surface;
  /** For `tool-switched` and `tool-reviewed`: which tool. */
  readonly tool?: string;
  /** For `checked` that listed the tools: what changed, is new or went since the pins. */
  readonly drift?: McpToolDrift;
  /** For `edited` with a new name: the name it had. */
  readonly previousName?: string;
  readonly order?: undefined;
}

/** The owner removed an MCP connection, with its switches and pins, and its token from the Keychain. */
export interface FactoryMcpConnectionRemoved {
  readonly type: "FactoryMcpConnectionRemoved";
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  readonly name: string;
  readonly from: Surface;
  readonly order?: undefined;
}

/**
 * Spend changed, or whether new Runs may start did. When a Run reported its
 * Cost, `order` and `runId` say which. `report` is always the factory's totals.
 */
export interface CostUpdated {
  readonly type: "CostUpdated";
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  readonly report: CostReport;
  readonly order?: OrderView;
  readonly runId?: string;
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
