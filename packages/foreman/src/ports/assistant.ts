import type { TrackedSeries } from "../tracked-values.ts";
import type { ChatAttachment } from "../chat-attachments.ts";
import type { Cost } from "./agent-runner.ts";
import type { DeliveredSkill } from "../skill-library.ts";
import type { WatchedItem, WatchSource } from "../watch-rules.ts";

/**
 * The Assistant, as the factory reaches it: a separate process in its own
 * trust zone (ADR-0004). The factory hands it the owner's Assistant Task and
 * hears back the result, its Cost, and proposals: actions it would take and
 * Orders it suggests, each of which waits for the owner in the Inbox. The
 * Assistant can't reach the Foreman, the Brain, a Target Repo or a factory
 * sandbox; it may only ask for an Order's status as text (`onOrderStatusAsked`).
 */
export interface AssistantPort {
  /** Hands the Assistant a Task. It reports back through `onReport`, which resolves once the Foreman has handled the report. */
  startTask(request: AssistantTaskRequest, onReport: (report: AssistantReport) => Promise<void>): Promise<void>;
  /**
   * Asks the Assistant to check the owner's connectors: for the digest when
   * `digest` is set, and for anything urgent. It reports back once through `onReport`.
   */
  heartbeat(request: AssistantHeartbeatRequest, onReport: (report: AssistantHeartbeatReport) => Promise<void>): Promise<void>;
  /**
   * Gives the Assistant the owner's decision on an action it proposed. On
   * approval it carries out the action it holds (never one the factory
   * describes) and resolves with what came of it.
   */
  decideAction(decision: AssistantActionDecision): Promise<AssistantActionOutcome>;
  /**
   * Makes a GitHub write the owner approved (ADR-0015): the factory hands it
   * to the Assistant gateway, which makes it once with the Assistant's own
   * token and says what came of it (the link, or why not). The Assistant's
   * process is never asked, and has no way to write itself. When no answer
   * comes in time it resolves `unknown` (it may still have posted), and an
   * answer that comes later goes to `onLate`.
   */
  writeGitHub(request: AssistantGitHubWriteRequest, onLate?: (outcome: AssistantActionOutcome) => void): Promise<AssistantActionOutcome>;
  /**
   * Makes a call to an Ask tool the owner approved (ADR-0017): the factory
   * hands it to the Assistant gateway over its IPC channel, never through the
   * Assistant. The gateway lists the connection's tools again, refuses the
   * call if the tool is now Off, changed or gone or its connection off or
   * removed, and otherwise makes it once (per `callId`) and says what the tool
   * answered (text only, capped) or why not. The call is written in the
   * Assistant's activity for its Task, without the result. When no answer
   * comes in time it resolves `unknown`, and a later answer goes to `onLate`.
   */
  callMcpTool(request: AssistantMcpCallRequest, onLate?: (outcome: AssistantActionOutcome) => void): Promise<AssistantActionOutcome>;
  /**
   * Answers a working Task's `order_status` lookup (spec #175) with
   * `answer`: the status of the Order with this id (or its first
   * characters), or of the latest open Order. The answer only reads; only an
   * Order id crosses in and only text crosses back, so nothing the Assistant
   * sends this way can decide or change anything.
   */
  onOrderStatusAsked(answer: (orderId: string | undefined) => string): void;
  /** Whether the Assistant reads the owner's GitHub, and its notifications, as it says itself. Never a credential. */
  github(): Promise<AssistantGitHubState>;
  /**
   * Calls `listener` whenever the running Assistant says its GitHub state
   * changed: GitHub refused one of its tokens, say. Only the words cross.
   */
  onGitHubChanged(listener: (state: AssistantGitHubState) => void): void;
  /**
   * How many unread messages the owner has from a sender and/or matching some
   * words, counted through the Assistant's own read-only connectors without
   * waking its model: a schedule's free skip check. Only the number crosses.
   */
  countUnreadMail(query: AssistantMailQuery): Promise<number>;
  /**
   * What the Assistant looked up (README "What the Assistant read"), newest
   * first, as it keeps it in its own data folder: one entry per lookup, the
   * shape only, never what the lookup read.
   */
  accessLog(): Promise<readonly AssistantAccessEntry[]>;
  /** Deletes the Assistant's whole access log, and resolves with how many entries went. */
  clearAccessLog(): Promise<number>;
  /**
   * A page of what the Assistant remembers, newest first, as the owner views
   * it: only the entries asked for cross, and the factory keeps none of them.
   */
  listMemory(query: AssistantMemoryQuery): Promise<AssistantMemoryPage>;
  /** Forgets one entry or everything, or pauses or resumes new memories; says how many entries were forgotten and whether memory is paused now. */
  changeMemory(change: AssistantMemoryChange): Promise<AssistantMemoryChangeOutcome>;
  /** Does one of the owner's note actions (ADR-0021) in the Assistant's zone, starting it if need be; rejects with the zone's reason. Nothing is kept here. */
  notes<R extends AssistantNoteRequest>(request: R): Promise<AssistantNoteAnswer<R>>;
  /**
   * Does one of the owner's fact actions (spec #266, #260) in the Assistant's
   * zone, starting it if need be, and resolves with every fact in order;
   * rejects with the zone's reason. Nothing is kept here.
   */
  facts(request: AssistantFactRequest): Promise<AssistantFactsAnswer>;
  /**
   * The owner's MCP connections (ADR-0017), whole: the Assistant gateway
   * holds them from now on. The factory sends them when it starts and again
   * on every change; the gateway gets them on its start-up line and over its
   * IPC channel, never in an env or on a command line.
   */
  setMcpConnections(connections: readonly AssistantMcpConnection[]): void;
  /**
   * Has the Assistant gateway list one MCP connection's tools, with its own
   * credential for it: the factory never connects to an MCP server itself.
   * Resolves with the definitions, or why not (`gateway-down` when no gateway runs).
   */
  listMcpTools(name: string): Promise<AssistantMcpToolsResult>;
  /**
   * Calls `listener` whenever the Assistant gateway, refreshing an OAuth
   * connection's access token, was handed a new refresh token in place of
   * `replaces` (as OAuth servers that rotate them do), so the factory keeps
   * the new one in the Keychain. The tokens cross only from the gateway to
   * the factory, over its IPC channel.
   */
  onMcpRefreshTokenRenewed(listener: (renewal: AssistantMcpRefreshTokenRenewal) => void): void;
  /**
   * Calls `listener` whenever a call to a connection's tool (an On tool the
   * Assistant called, or an Ask tool the owner approved) found the
   * connection's credential refused by the server or its OAuth sign-in
   * expired, so the card says so at once. The gateway's words only: never a
   * credential or the call's arguments.
   */
  onMcpSignInRefused(listener: (refused: AssistantMcpSignInRefused) => void): void;
}

/** A refresh token an OAuth server handed the gateway in place of the one it held. Secrets both. */
export interface AssistantMcpRefreshTokenRenewal {
  readonly name: string;
  readonly refreshToken: string;
  readonly replaces: string;
}

/** A call that found the connection's credential refused (`server-refused`) or its sign-in expired (`sign-in-expired`). */
export interface AssistantMcpSignInRefused {
  readonly name: string;
  readonly refusal: Extract<AssistantMcpRefusal, "server-refused" | "sign-in-expired">;
  readonly reason: string;
}

/**
 * How the Assistant gateway signs in to an MCP connection's server: `none`,
 * `header-token` (a token the owner pasted, in `Authorization: Bearer …`
 * or a header they named), or `oauth` (a refresh token from a consent flow
 * the factory brokers; the gateway refreshes access tokens itself) (ADR-0017).
 */
export type McpSignIn = "none" | "header-token" | "oauth";

/** A tool's three-way switch (ADR-0017): Off reaches nothing, Ask proposes each call to the owner, On runs it. */
export type McpToolSwitch = "off" | "ask" | "on";

/**
 * A tool as an MCP server defines it, as far as the Assistant uses it, and
 * what a pin holds: its name, description and input schema. Twin:
 * McpToolDefinition in the assistant package's gateway-protocol.ts.
 */
export interface McpToolDefinition {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema: { readonly [key: string]: unknown };
}

/** One tool's setting, as the gateway gets it: its switch, and the definition pinned when the owner set Ask or On. */
export interface AssistantMcpTool {
  readonly name: string;
  readonly switch: McpToolSwitch;
  readonly pinned?: McpToolDefinition;
}

/** One MCP connection as the Assistant gateway gets it. Twin: GatewayMcpConnection in gateway-protocol.ts. */
export interface AssistantMcpConnection {
  readonly name: string;
  readonly url: string;
  readonly signIn: McpSignIn;
  readonly enabled: boolean;
  readonly tools: readonly AssistantMcpTool[];
  /** How the gateway signs in, with the secret from the Keychain. Only the gateway gets it: never an event, a log or the Checkpoint. */
  readonly credential?: AssistantMcpCredential;
}

/**
 * An MCP connection's credential, as the gateway gets it. `header-token`: the
 * token goes in `header` as it is, or with no header in `Authorization:
 * Bearer <token>`. Twin: GatewayMcpCredential in gateway-protocol.ts.
 */
export type AssistantMcpCredential =
  | { readonly kind: "header-token"; readonly header?: string; readonly token: string }
  | AssistantMcpOAuthCredential;

/** How an OAuth client proves itself at the token endpoint: as a public client (`none`), or with its secret in a Basic header or the form. */
export type McpOAuthClientAuth = "none" | "client_secret_basic" | "client_secret_post";

/**
 * An OAuth connection's credential (ADR-0017): the refresh token from the
 * owner's consent and the client it belongs to. The gateway trades it at
 * `tokenEndpoint` for access tokens for `resource` (the resource indicator),
 * and sends only those to the MCP server. Twin: the `oauth` member of
 * GatewayMcpCredential in gateway-protocol.ts.
 */
export interface AssistantMcpOAuthCredential {
  readonly kind: "oauth";
  readonly refreshToken: string;
  readonly tokenEndpoint: string;
  readonly resource: string;
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly clientAuth: McpOAuthClientAuth;
}

/**
 * Why a connection's tools weren't listed: the gateway's reasons (twin:
 * McpRefusal in gateway-protocol.ts), or `gateway-down` when no gateway runs
 * to ask.
 */
export type AssistantMcpRefusal =
  | "no-connection"
  | "connection-off"
  | "refused-host"
  | "server-refused"
  | "sign-in-expired"
  | "unreachable"
  | "timeout"
  | "server-error"
  | "gateway-down";

/**
 * How a listing differs from the pins the gateway holds, by tool name, as the
 * gateway reports it: `changed` (a pinned tool listed differently), `new` (no
 * setting for it yet) and `gone` (a setting the server no longer lists).
 * Twin: McpToolDrift in gateway-protocol.ts.
 */
export interface AssistantMcpToolDrift {
  readonly changed: readonly string[];
  readonly new: readonly string[];
  readonly gone: readonly string[];
}

/** What came of listing a connection's tools: their definitions and the gateway's report of what drifted from the pins, or why not in words for the owner. */
export type AssistantMcpToolsResult =
  | { readonly ok: true; readonly tools: readonly McpToolDefinition[]; readonly drift: AssistantMcpToolDrift }
  | { readonly ok: false; readonly refusal: AssistantMcpRefusal; readonly reason: string };

/** Which memory entries the owner is viewing: the newest `limit`, holding every word of `search` if given. */
export interface AssistantMemoryQuery {
  readonly search?: string;
  /** 1 to 100 (ASSISTANT_MEMORY_PAGE_LIMIT): a page, never the whole memory. */
  readonly limit: number;
}

/**
 * One thing the Assistant remembers: a Task (the owner's request and the
 * answer, or why it failed), or a digest it wrote. `external` says it was
 * made while reading untrusted content (mail, GitHub, an MCP tool's answer, the web).
 * The owner's eyes only: the factory shows it and keeps none of it.
 */
export interface AssistantMemoryEntry {
  /** `task:<taskId>` or `digest:<heartbeatId>`: what a forget names. */
  readonly id: string;
  readonly kind: "task" | "digest";
  /** The Assistant Task it came from. */
  readonly taskId?: string;
  /** ISO-8601. */
  readonly at: string;
  /** The owner's request, for a Task. */
  readonly request?: string;
  /** The names of the files the owner sent with the Task: never the files. */
  readonly attachments?: readonly string[];
  /** The answer, the failure's reason, or the digest. */
  readonly content: string;
  readonly failed?: true;
  readonly external: boolean;
}

export interface AssistantMemoryPage {
  readonly entries: readonly AssistantMemoryEntry[];
  /** How many entries match in all. */
  readonly total: number;
  /** Whether the owner paused new memories. */
  readonly paused: boolean;
}

export type AssistantMemoryChange = { readonly forget: string } | { readonly forgetEverything: true } | { readonly paused: boolean };

export interface AssistantMemoryChangeOutcome {
  readonly forgotten: number;
  readonly paused: boolean;
}

/** An image, audio or video file on an Assistant note (GLOSSARY: Attachment). */
export interface AssistantNoteAttachment {
  readonly id: string;
  readonly name: string;
  readonly kind: "image" | "audio" | "video";
  readonly mimeType: string;
  readonly size: number;
  readonly caption: string;
}

/** Something the owner saved for the Assistant to recall (GLOSSARY: Assistant note); its body is Markdown. */
export interface AssistantNote {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly attachments: readonly AssistantNoteAttachment[];
  /** Set on a list (spec #273): its items in the owner's order; its body is then empty. Missing on any other note. */
  readonly items?: readonly AssistantListItem[];
}

/**
 * One item of an Assistant list (spec #273): plain text the owner ticks and
 * unticks, or a `key: value` entry, its key once per list whatever its case,
 * its value kept exactly as typed.
 */
export type AssistantListItem = ({ readonly id: string; readonly text: string; readonly done: boolean } | { readonly id: string; readonly key: string; readonly value: string }) & {
  /** Set on an item the Assistant added: its words may come from mail or a web page. */
  readonly by?: "assistant";
};

/** The owner's note actions, as the Assistant's zone takes them. A file's bytes cross as base64. */
export type AssistantNoteRequest =
  /** The newest `limit` notes (1 to 100), or with `search`, the best matches in titles, bodies, captions and attachment file names. */
  | { readonly type: "ListNotes"; readonly search?: string; readonly limit: number }
  | { readonly type: "GetNote"; readonly noteId: string }
  | { readonly type: "CreateNote"; readonly title: string; readonly body: string }
  /** What is left out stays; `captions` by attachment id. */
  | { readonly type: "UpdateNote"; readonly noteId: string; readonly title?: string; readonly body?: string; readonly captions?: { readonly [attachmentId: string]: string } }
  | { readonly type: "AddNoteAttachment"; readonly noteId: string; readonly name: string; readonly mimeType: string; readonly data: string }
  | { readonly type: "RemoveNoteAttachment"; readonly noteId: string; readonly attachmentId: string }
  | { readonly type: "DeleteNote"; readonly noteId: string }
  | { readonly type: "ReadNoteAttachment"; readonly noteId: string; readonly attachmentId: string }
  /** Every list (spec #273), oldest first: notes with `items`. */
  | { readonly type: "ListLists" }
  /** Saves a list whole: a new one with no `noteId`, else that list's name and items. The zone checks the limits and that no other list has the name. */
  | { readonly type: "SaveList"; readonly noteId?: string; readonly title: string; readonly items: readonly AssistantListItem[] };

/** What the zone answers each note action with (a union of them all for the union of actions). */
export type AssistantNoteAnswer<R extends AssistantNoteRequest = AssistantNoteRequest> = R extends { readonly type: "ListNotes" | "ListLists" }
  ? { readonly notes: readonly AssistantNote[]; readonly total: number }
  : R extends { readonly type: "DeleteNote" }
    ? { readonly deleted: boolean }
    : R extends { readonly type: "ReadNoteAttachment" }
      ? { readonly attachment: AssistantNoteAttachment; readonly data: string }
      : { readonly note: AssistantNote };

/** A fact or standing instruction the owner wrote, sent with every Task (GLOSSARY: Assistant fact). Its place in the list is its number. */
export interface AssistantFact {
  readonly id: string;
  readonly text: string;
}

/** The owner's fact actions, as the Assistant's zone takes them. `to` is a place in the list, 0 the first. */
export type AssistantFactRequest =
  | { readonly type: "ListFacts" }
  | { readonly type: "AddFact"; readonly text: string }
  | { readonly type: "UpdateFact"; readonly factId: string; readonly text: string }
  | { readonly type: "MoveFact"; readonly factId: string; readonly to: number }
  | { readonly type: "DeleteFact"; readonly factId: string };

/** Every fact, in order, after a fact action; `factId` names the one it added, changed, moved or deleted. */
export interface AssistantFactsAnswer {
  readonly facts: readonly AssistantFact[];
  readonly factId?: string;
}

/** Unread mail to count: from a sender (part of the address or name), matching some words, or both. */
export interface AssistantMailQuery {
  readonly from?: string;
  readonly matching?: string;
}

/** The lookups the Assistant's access log records. */
export type AssistantLookupTool =
  | "github_search"
  | "github_read"
  | "github_file"
  | "github_ci"
  | "github_notifications"
  | "web_fetch"
  | "web_search"
  | "memory_recall"
  /** The owner's Assistant notes. */
  | "note_recall"
  /** An Order's status, which the factory told it (spec #175). */
  | "order_status"
  /** A call to one of the owner's MCP connections' tools (ADR-0017): `mcp` names which. */
  | "mcp_call";

/** What a lookup was for: one of the owner's Tasks, a heartbeat's check for urgent news, the morning digest, or a schedule's skip check. */
export type AssistantLookupSource = "task" | "heartbeat" | "digest" | "schedule";

/**
 * One lookup the Assistant made: when, what for, which tool, the query or
 * URL as given and how many results came back. Never a message body, a
 * subject, a file's contents or a page's text.
 */
export interface AssistantAccessEntry {
  /** ISO-8601. */
  readonly at: string;
  readonly source: AssistantLookupSource;
  /** The Task's id, the heartbeat's, or the skip check's. */
  readonly sourceId: string;
  readonly tool: AssistantLookupTool;
  readonly query: string;
  readonly results: number;
  /** Why it found nothing: its connector isn't connected, or the lookup failed. Missing when it worked. */
  readonly outcome?: "not-connected" | "failed";
  /** For an MCP call: the connection and the tool, by name. Its arguments are `query`; its result is never kept. */
  /** No connection when the Assistant gateway never answered which it would use (it wasn't running, or it refused the read). */
  readonly mcp?: { readonly connection?: string; readonly tool: string; readonly approved?: true };
}

/**
 * Whether the Assistant reads one of the owner's sources it holds a token for
 * (GitHub, its notifications): through its own token (`connected`), from
 * made-up demo data (ASSISTANT_CONNECTORS=demo), or not at all; or the source
 * refused its token (`refused`: revoked or expired).
 */
export type AssistantConnectorState = "connected" | "demo" | "not-connected" | "refused";

/**
 * Whether the Assistant reads the owner's GitHub through its own token
 * (`github`), and the owner's notifications through its notifications token
 * (`notifications`), each as a connector state: `refused` once GitHub refused
 * that token (revoked, expired or deleted).
 */
export interface AssistantGitHubState {
  readonly github: AssistantConnectorState;
  readonly notifications: AssistantConnectorState;
}

export interface AssistantHeartbeatRequest {
  readonly heartbeatId: string;
  /** ISO-8601: when the heartbeat is for. */
  readonly at: string;
  /** Whether this is the morning digest. */
  readonly digest: boolean;
  /** The owner's IANA time zone. */
  readonly timeZone: string;
  /** The owner's Active watches to check with no model (spec #262); none when there are none. */
  readonly watches?: readonly AssistantWatchCheck[];
}

/** One watch a heartbeat checks: its id and where it looks. */
export interface AssistantWatchCheck {
  readonly watchId: string;
  readonly source: WatchSource;
}

/**
 * What one watch's check came to, as the Assistant's process says it: every
 * item it found now, seen or not, or why it couldn't look. It crosses from
 * the Assistant's process, so the Foreman reads it strictly.
 */
export type AssistantWatched = { readonly watchId: string; readonly items: readonly WatchedItem[] } | { readonly watchId: string; readonly failed: string };

/** What a heartbeat found: the digest when one was asked for, and urgent news, which is usually none. */
export type AssistantHeartbeatReport =
  | {
      readonly type: "HeartbeatReported";
      readonly heartbeatId: string;
      readonly digest?: string;
      readonly urgent: readonly string[];
      /** What each of the heartbeat's watches found. */
      readonly watched?: readonly AssistantWatched[];
    }
  | { readonly type: "HeartbeatFailed"; readonly heartbeatId: string; readonly reason: string };

export interface AssistantTaskRequest {
  /** Chosen by the Foreman, so it knows the Task before the Assistant answers. */
  readonly taskId: string;
  /** The owner's request, in their words. */
  readonly text: string;
  /**
   * The Skills the Assistant gets for this Task: the enabled Skills turned on
   * for it, instructions only (never one with a file that would run code), at
   * the versions the Task started with. Read-only to it (ADR-0004). Missing
   * when none are on.
   */
  readonly skills?: readonly DeliveredSkill[];
  /**
   * The owner's MCP connections the Assistant may use for this Task
   * (ADR-0017): each connection that is on, with its tools set On or Ask, as
   * the definitions pinned when the owner did. Missing when no tool is.
   */
  readonly mcp?: readonly AssistantTaskMcpConnection[];
  /** Files the owner sent with the message, for this Task only: the Assistant deletes them when it ends. Missing when there are none. */
  readonly attachments?: readonly ChatAttachment[];
  /**
   * Set on a schedule's run only (spec #261), empty when it tracks nothing
   * yet: each value the schedule tracks, with its last TRACKED_LIMITS.inPrompt
   * points, so "since yesterday" comes from data. The Assistant is told how to
   * add values only when this is set. Twin: TaskTrackedSeries in the assistant package's protocol.ts.
   */
  readonly tracked?: readonly TrackedSeries[];
  /** The earlier turns of the Task's conversation (assistant-conversations.ts, `earlierTurns`). Missing for a new conversation and a scheduled run. */
  readonly earlier?: AssistantEarlierTurns;
}

/**
 * A conversation's earlier turns as a Task gets them: oldest first, capped,
 * with how many older ones were left out. `readPrivate`: an earlier Task of
 * the conversation read the owner's private data, so this one starts as
 * having read it (ADR-0017). `external`: what the Task carries was written
 * after reading untrusted content though no turn says so (a Skill's draft
 * of such an answer), so it starts as having read it too. Twin:
 * TaskEarlierTurns in the assistant package's protocol.ts.
 */
export interface AssistantEarlierTurns {
  readonly turns: readonly AssistantEarlierTurn[];
  readonly leftOut: number;
  readonly readPrivate?: true;
  readonly external?: true;
}

/** One earlier turn: the owner's words, and the Assistant's answer or why it failed; attachments by name only. `external`: the answer was written after reading untrusted content. */
export interface AssistantEarlierTurn {
  readonly text: string;
  readonly answer?: string;
  readonly failure?: string;
  readonly attachments?: readonly string[];
  readonly external?: true;
}

/** One MCP connection as a Task gets it: its name and its pinned On and Ask tools. No URL or credential: the gateway holds those. Twin: TaskMcpConnection in the assistant package's protocol.ts. */
export interface AssistantTaskMcpConnection {
  readonly name: string;
  /** Who runs its server, as the factory works it out from its URL (mcp-operator.ts): another connection's reads with the same operator don't close it. */
  readonly operator: string;
  /** The owner said it may receive what the Assistant has read: its On tools stay open after a private read. Missing: they close. */
  readonly mayReceiveReads?: true;
  readonly tools: readonly AssistantTaskMcpTool[];
}

/** A tool a Task may use: its pinned definition, and its switch: On, which the Assistant calls, or Ask, whose calls it only proposes. */
export interface AssistantTaskMcpTool extends McpToolDefinition {
  readonly switch: "on" | "ask";
}

export type AssistantReport =
  | AssistantCostReport
  | AssistantProgressReport
  | AssistantAnswer
  | AssistantFailure
  | AssistantActionProposal
  | AssistantOrderSuggestionReport;

/** What the Task has cost so far, in total. Reports are cumulative. */
export interface AssistantCostReport {
  readonly type: "CostReported";
  readonly taskId: string;
  readonly cost: Cost;
}

/**
 * What the Task is doing now: a step (a tool's name and arguments in one line,
 * never what it found), or its checklist as it now stands. It crosses from
 * another trust zone (ADR-0004): the Foreman takes it only as capped text.
 */
export interface AssistantProgressReport {
  readonly type: "Progressed";
  readonly taskId: string;
  readonly step?: string | undefined;
  readonly checklist?: readonly AssistantChecklistItem[] | undefined;
}

/** One item of the checklist a Task keeps on a long job. Twin: TaskChecklistItem in the assistant package's protocol.ts. */
export interface AssistantChecklistItem {
  readonly text: string;
  readonly status: "pending" | "in_progress" | "completed";
}

/** The Task is done; `result` is the Assistant's answer for the owner. */
export interface AssistantAnswer {
  readonly type: "Answered";
  readonly taskId: string;
  readonly result: string;
  /** The names of the Task's Skills it loaded, as the Assistant says: the Foreman keeps only the Task's own. */
  readonly skillsUsed?: readonly string[];
  /** What the Task read, for its conversation's later turns (AssistantTaskRead). */
  readonly read?: AssistantTaskRead;
  /** The MCP connections whose On tools it was refused after a private read, as the Assistant says: the Foreman keeps only the Task's own. */
  readonly skippedConnections?: readonly string[];
  /** It made its lookups (ASSISTANT_LOOKUP_CAP) and further calls were refused. */
  readonly stoppedLooking?: true;
}

export interface AssistantFailure {
  readonly type: "Failed";
  readonly taskId: string;
  readonly reason: string;
  /** As on an answer: a Task may fail after loading Skills. */
  readonly skillsUsed?: readonly string[];
  /** As on an answer: a Task may fail after a tool was refused. */
  readonly skippedConnections?: readonly string[];
  readonly stoppedLooking?: true;
  readonly read?: AssistantTaskRead;
}

/**
 * What the Assistant says of a Task as it ends, for the later turns of its
 * conversation: it read the owner's private data (`private`), it read
 * untrusted content (`external`), or it wasn't remembered because memory is
 * paused (`unremembered`). Only `true` counts.
 */
export interface AssistantTaskRead {
  readonly private?: boolean;
  readonly external?: boolean;
  readonly unremembered?: boolean;
}

/** Something the Assistant would send, create or change outside itself. */
export interface AssistantOutboundAction {
  readonly kind: "send" | "create" | "change";
  /** Who or what it acts on, such as an email address or a calendar. */
  readonly target: string;
  /** One line saying what it does. */
  readonly summary: string;
  /** The full content, such as the email's text. */
  readonly body: string;
  /** A GitHub comment or new issue, field by field (ADR-0015): what the gateway posts, exactly, on approval. */
  readonly github?: AssistantGitHubWrite;
  /** A call to an MCP connection's Ask tool with its exact arguments (ADR-0017): what the gateway calls, exactly, on approval. */
  readonly mcp?: AssistantMcpCall;
}

/** A call to one of the owner's MCP connections' tools, as the owner approves it: the connection, the tool and the exact arguments. Twin: McpProposedCall in gateway-protocol.ts. */
export interface AssistantMcpCall {
  readonly connection: string;
  readonly tool: string;
  readonly arguments: { readonly [key: string]: unknown };
}

/** An approved call, under an id the gateway makes it once for (the Inbox item's), for the Task that proposed it. */
export interface AssistantMcpCallRequest {
  readonly callId: string;
  readonly taskId: string;
  readonly call: AssistantMcpCall;
}

/** A comment on a GitHub issue or pull request, or a new issue, as it would be posted. */
export type AssistantGitHubWrite =
  | { readonly op: "comment"; readonly repo: string; readonly number: number; readonly body: string }
  | { readonly op: "open-issue"; readonly repo: string; readonly title: string; readonly body: string };

/** An approved GitHub write, under an id the gateway makes it once for (the Inbox item's). */
export interface AssistantGitHubWriteRequest {
  readonly writeId: string;
  readonly write: AssistantGitHubWrite;
}

/** The Assistant would take an action. It waits for the owner's decision. */
export interface AssistantActionProposal {
  readonly type: "ActionProposed";
  readonly taskId: string;
  /** The Assistant's id for the action, which the decision names. */
  readonly actionId: string;
  readonly action: AssistantOutboundAction;
}

/** An Order the Assistant suggests. Its text is untrusted: only the owner's approval or rewrite makes it an Order. */
export interface AssistantOrderSuggestion {
  readonly request: string;
  /** As `owner/name`, when the Assistant can tell. With several Target Repos, the first of them. */
  readonly targetRepo?: string;
  /** Every Target Repo, first first, only when the suggestion names more than one (a multi-repo Order). */
  readonly targetRepos?: readonly string[];
  /** Why it suggests it, such as the email it read. For the owner's eyes only. */
  readonly reason: string;
}

export interface AssistantOrderSuggestionReport {
  readonly type: "OrderSuggested";
  readonly taskId: string;
  readonly suggestionId: string;
  readonly suggestion: AssistantOrderSuggestion;
}

export interface AssistantActionDecision {
  readonly actionId: string;
  readonly approved: boolean;
}

/** What came of the owner's decision: whether the action was carried out, and what the Assistant says about it. */
export interface AssistantActionOutcome {
  readonly performed: boolean;
  readonly detail: string;
  /** For a GitHub write that was made: the comment's or issue's link on github.com. */
  readonly url?: string;
  /** For a GitHub write or an MCP call: no answer came (in time, or before the gateway stopped), so it may still have been made. */
  readonly unknown?: true;
}
