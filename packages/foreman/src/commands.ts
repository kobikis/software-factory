import type { InboxDecision, MergeGateReturn } from "./inbox.ts";
import type { LessonArea, LessonAudience } from "./lesson-tags.ts";
import type { SlackThread, Surface } from "./orders.ts";
import type { DrainView } from "./drain.ts";
import type { SettingsChange } from "./settings.ts";
import type { McpSignIn, McpToolDefinition, McpToolSwitch } from "./mcp-protocol.ts";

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
  | RebuildSandboxImage
  | McpConnectionCommand
  | Drain
  | CancelDrain;

/**
 * The owner's MCP connection commands (ADR-0023). Only the UI's Factory
 * settings sends them: the Foreman refuses them from Slack, and no env or
 * config file holds a connection.
 */
export type McpConnectionCommand =
  | AddMcpConnection
  | EditMcpConnection
  | RemoveMcpConnection
  | CheckMcpConnection
  | SetMcpToolSwitch
  | ReviewMcpTool
  | SetMcpConnectionRoles
  | SetMcpConnectionRepos;

/** The owner adds an MCP connection: its name, its HTTPS URL and how the factory signs in. Its tools are listed at once, each Off. */
export interface AddMcpConnection {
  readonly type: "AddMcpConnection";
  readonly name: string;
  readonly url: string;
  readonly signIn: McpSignIn;
  /** For `header-token`: the header the token goes in, as the owner named it; none (or empty) for `Authorization: Bearer …`. */
  readonly header?: string;
  /** For `header-token`: the token, which the Foreman keeps only in the Keychain and hands only to its MCP client. */
  readonly token?: string;
  /** For `oauth`, a server that registers no clients itself: the client ID the owner registered with it, kept in the Keychain. */
  readonly clientId?: string;
  /** For `oauth`: the client's secret, if it has one, kept only in the Keychain. */
  readonly clientSecret?: string;
  readonly from: Surface;
}

/**
 * The owner renames an MCP connection (each tool waits for review again),
 * points it at a new URL (a new server: its tools are listed afresh, all
 * Off and waiting for review, and a header token is asked for again),
 * changes how it signs in, or replaces its token or header. An empty
 * `header` goes back to `Authorization: Bearer …`. For an OAuth connection,
 * a pasted client ID (and secret) replaces its client, and the owner
 * connects again with it.
 */
export interface EditMcpConnection {
  readonly type: "EditMcpConnection";
  readonly name: string;
  readonly newName?: string;
  readonly url?: string;
  readonly signIn?: McpSignIn;
  readonly header?: string;
  readonly token?: string;
  readonly clientId?: string;
  readonly clientSecret?: string;
  readonly from: Surface;
}

/** The owner removes an MCP connection, with its switches and pins; its token is deleted from the Keychain. */
export interface RemoveMcpConnection {
  readonly type: "RemoveMcpConnection";
  readonly name: string;
  readonly from: Surface;
}

/** The card's Check: the factory lists the connection's tools again. */
export interface CheckMcpConnection {
  readonly type: "CheckMcpConnection";
  readonly name: string;
  readonly from: Surface;
}

/**
 * The owner sets one tool's Off / Ask / On switch: for every agent role, or
 * with `role`, for that one only. Ask and On only for a tool whose pin holds.
 */
export interface SetMcpToolSwitch {
  readonly type: "SetMcpToolSwitch";
  readonly name: string;
  readonly tool: string;
  readonly switch: McpToolSwitch;
  /** An agent role (`MCP_AGENT_ROLES`); none sets the switch for every role. */
  readonly role?: string;
  readonly from: Surface;
}

/**
 * Mark reviewed: the owner accepts a tool the server changed or added,
 * pinning `definition`, the tool as the card showed it, only if the server
 * still lists it so; or forgets a reviewed tool the server no longer lists.
 */
export interface ReviewMcpTool {
  readonly type: "ReviewMcpTool";
  readonly name: string;
  readonly tool: string;
  /** The tool as the card showed it; none for a tool the server no longer lists. */
  readonly definition?: McpToolDefinition;
  readonly from: Surface;
}

/** The agent roles ticked for a connection, all of them (`MCP_AGENT_ROLES`); never the Verifier. */
export interface SetMcpConnectionRoles {
  readonly type: "SetMcpConnectionRoles";
  readonly name: string;
  readonly roles: readonly string[];
  readonly from: Surface;
}

/** The Target Repos a connection serves, all of them. */
export interface SetMcpConnectionRepos {
  readonly type: "SetMcpConnectionRepos";
  readonly name: string;
  readonly targetRepos: readonly string[];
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
 * item.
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
 * posts to the local API logged in with the owner's session. Never Slack.
 */
export type DrainOrigin = Surface | "cli";

/**
 * Restart when idle (spec #175 change 9): no new Run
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
      : C extends McpConnectionCommand
        ? { readonly ok: true; readonly name: string }
        : { readonly ok: true; readonly orderId: string })
  | CommandRefusal;
