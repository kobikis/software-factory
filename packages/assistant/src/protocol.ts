/**
 * The only messages that cross between the factory and the Assistant's
 * process (ADR-0004). The factory hands over a Task: the owner's words, and
 * where to read the Skills the owner turned on for it (never their content
 * over the channel: the factory writes them read-only on disk). The
 * Assistant answers with its result, a failure or the Task's Cost. The
 * factory's clock also sends heartbeats, which the Assistant answers with the
 * digest or urgent news it read through the owner's MCP connections. Anything it
 * would send, create or change outside itself, and any Order it would start,
 * crosses only as a proposal that waits in the owner's Inbox; the factory
 * hands back the owner's decision on an action. When its process starts it
 * says, in one word each, whether it reads the owner's GitHub, and which
 * runtime answers the owner. Before a scheduled run, the
 * factory may ask it to count the owner's unread mail from a sender or
 * matching some words (a free skip check), and only the number comes back.
 * The owner can review its memory: the factory asks for the entries the
 * owner is viewing (a page, maybe searched), and to forget one, forget
 * everything, or pause new memories; the entries cross only in answer to
 * that ask, and the factory keeps none of them.
 * On request it hands over its access log: the shape of each lookup it
 * made, never what the lookup read.
 * While it works on a Task, it may ask for an Order's status (its
 * `order_status` lookup, spec #175): it names an Order or none, and the
 * factory answers with the status as text only. Nothing it sends can
 * decide or change anything in the factory.
 * Nothing else crosses: no Order views, no Brain, no Target Repo, no credentials.
 * The Assistant's own tokens never reach it either: its Assistant gateway
 * holds them (gateway-protocol.ts).
 *
 * This file imports nothing but gateway-protocol.ts (which imports nothing),
 * so both sides can share it without either reaching into the other.
 */
import { checkMcpProposedCall, checkMcpToolDefinition, isMcpConnectionName, type GitHubWrite, type McpProposedCall, type McpToolDefinition } from "./gateway-protocol.ts";

/** From the factory to the Assistant. */
export interface StartTaskMessage {
  readonly type: "StartTask";
  readonly taskId: string;
  /** The owner's request, in their words. */
  readonly text: string;
  /** The Skills it may load for this Task, when the owner turned any on for it. */
  readonly skills?: TaskSkills;
  /** The owner's MCP connections it may use for this Task, with their pinned tools, when any connection has one On or Ask. */
  readonly mcp?: readonly TaskMcpConnection[];
  /** Files the owner sent with the message (GLOSSARY: Attachment). The zone checks them, and deletes them when the Task ends. */
  readonly attachments?: readonly ChatAttachment[];
  /**
   * Set on a schedule's run only (spec #261), empty when the schedule tracks
   * nothing yet: the values it tracks, each with its latest points. The model
   * is told how to add values only then.
   */
  readonly tracked?: readonly TaskTrackedSeries[];
  /** The earlier turns of the Task's conversation, when it continues one. */
  readonly earlier?: TaskEarlierTurns;
}

/** At most this many earlier turns cross with a Task. Twin: CONVERSATION_TURNS in the Foreman's assistant-conversations.ts. */
export const EARLIER_TURNS_LIMIT = 10;
/** And at most this many characters of each turn's words and of its answer. Twin: CONVERSATION_CHARS. */
export const EARLIER_TURN_CHARS = 24_000;

/**
 * A conversation's earlier turns as a Task gets them (README "Assistant
 * conversations"): oldest first, how many older ones were left out, and
 * whether an earlier Task of it read the owner's private data, so this one
 * starts as having read it (ADR-0017). `external`: what the Task carries was
 * written after reading untrusted content though no turn says so (a Skill's
 * draft of such an answer), so it starts as having read it. Twin:
 * AssistantEarlierTurns in the Foreman's ports/assistant.ts.
 */
export interface TaskEarlierTurns {
  readonly turns: readonly TaskEarlierTurn[];
  readonly leftOut: number;
  readonly readPrivate?: true;
  readonly external?: true;
}

/** One earlier turn: the owner's words, and the answer or why it failed; attachments by name only. `external`: the answer was written after reading untrusted content. */
export interface TaskEarlierTurn {
  readonly text: string;
  readonly answer?: string;
  readonly failure?: string;
  readonly attachments?: readonly string[];
  readonly external?: true;
}

/** What a Task read, said as it ends, for its conversation's later turns: private data, external content, or that memory was paused so it wasn't remembered. */
export interface TaskRead {
  readonly private?: true;
  readonly external?: true;
  readonly unremembered?: true;
}

/**
 * One value a schedule tracks, as its next run gets it: the name and unit an
 * earlier run gave it, and its latest points, oldest first. Twin:
 * TrackedSeries in the Foreman's tracked-values.ts.
 */
export interface TaskTrackedSeries {
  readonly name: string;
  readonly unit?: string;
  readonly points: readonly { readonly date: string; readonly value: number }[];
}

/** How much of a schedule's tracked values a run takes: a mirror of the Foreman's TRACKED_LIMITS, which a test holds the same. */
export const TASK_TRACKED_LIMITS = { name: 60, unit: 10, points: 14, series: 20 } as const;
/** What a tracked name or unit may not hold: control and line-breaking characters, bidi overrides, and anything that could pass for markup. Twin: NOT_TEXT in the Foreman's tracked-values.ts. */
const TRACKED_NOT_TEXT = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069<>]/;
/** An Attachment on the owner's chat message, as it crosses: its name, the type it says it is, and its bytes as base64. Only its name is ever kept. Twin: ChatAttachment in the Foreman's chat-attachments.ts. */
export interface ChatAttachment {
  readonly name: string;
  readonly mimeType: string;
  readonly data: string;
}

/**
 * One of the owner's MCP connections as a Task gets it (ADR-0017): its name
 * and the tools the owner set On or Ask, each as the definition pinned when
 * they did. The Assistant offers the model exactly these, built from the pins
 * (never from what a server says now), and the gateway checks each call
 * again. No URL or credential: the gateway holds those.
 */
export interface TaskMcpConnection {
  readonly name: string;
  /**
   * Who runs its server, as the factory worked it out from its URL (the
   * foreman package's mcp-operator.ts; the zone never sees the URL). An
   * answer from a connection with the same operator doesn't close this one's
   * On tools. Missing: an operator no other connection shares.
   */
  readonly operator?: string;
  /**
   * The owner said it may receive what the Assistant has read: its On tools
   * stay open after a private read. Missing: they close for the rest of the
   * Task once it has read anything private (zone/private-reads.ts).
   */
  readonly mayReceiveReads?: true;
  readonly tools: readonly TaskMcpTool[];
}

/** A tool a Task may use, as pinned, with its switch: On, which the Assistant calls as it works, or Ask, whose calls it only proposes. */
export interface TaskMcpTool extends McpToolDefinition {
  readonly switch: TaskMcpSwitch;
}

/**
 * The switches a Task's tool crosses with: On, which the Assistant calls
 * through the gateway as it works, or Ask, whose every call becomes a
 * proposal for the owner and is never made by the Assistant (ADR-0017).
 */
export type TaskMcpSwitch = "on" | "ask";

/** The longest operator a Task's connection crosses with: a host name, its port and a path's first part. */
const MCP_OPERATOR_LIMIT = 600;

/** The longest tool name the model takes (Anthropic's tool names: letters, digits, _ and -, 1 to 64). Twin: MODEL_TOOL_NAME_LIMIT in the foreman package's mcp-connections.ts. */
export const MODEL_TOOL_NAME_LIMIT = 64;

/** The name the model sees a connection's tool by, on the Assistant's own in-process server: `mcp__assistant__<connection>__<tool>`. */
export function mcpModelToolName(connection: string, tool: string): string {
  return `mcp__assistant__${mcpServerToolName(connection, tool)}`;
}

/** The name a connection's tool has on the Assistant's own in-process server. */
export function mcpServerToolName(connection: string, tool: string): string {
  return `${connection}__${tool}`;
}


/**
 * The Skills a Task may load (the Skill Library, ADR-0004): a local plugin
 * named `library` the factory wrote read-only at `plugin`, an absolute path
 * the Assistant can read wherever it runs, holding these Skills at these
 * versions and nothing that would run. It may read files there and nowhere
 * else on disk.
 */
export interface TaskSkills {
  readonly plugin: string;
  readonly skills: readonly { readonly name: string; readonly version: string }[];
}

/** A Skill's version as the owner reads it: a mirror of the Foreman's `shortSkillVersion`, since this module imports nothing; a test holds the two the same. */
export function shortSkillVersion(version: string): string {
  return version.slice(0, 7);
}

/**
 * The plugin a Task's Skills come in: its Skills are `library:<name>` to
 * Claude Code. The same plugin name a Run's Skills come in, the Foreman's
 * `LIBRARY_PLUGIN`; this module imports nothing, so it keeps a copy, which a
 * test holds the same.
 */
export const LIBRARY_PLUGIN = "library";

/**
 * A Skill's name as the library allows it, so it can name a folder. A copy of
 * the Foreman's `SKILL_NAME`, since this module imports nothing; a test holds
 * the two the same.
 */
export const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * From the factory's clock: time for the Assistant to check the owner's
 * mail and calendar (through their MCP connections) and GitHub. With `digest`, it puts together the morning digest; either way
 * it reports anything urgent it hasn't reported before.
 */
export interface HeartbeatMessage {
  readonly type: "Heartbeat";
  readonly heartbeatId: string;
  /** ISO-8601: when the heartbeat is for. */
  readonly at: string;
  readonly digest: boolean;
  /** The owner's IANA time zone, for "today" and the times in the digest. */
  readonly timeZone: string;
  /** The owner's Active watches (spec #262), each checked with no model; their findings come back as `watched`. */
  readonly watches?: readonly HeartbeatWatch[];
}

/**
 * Where an owner's watch looks (spec #262), written by the factory from the
 * owner's words: a Gmail search query, a GitHub notification reason (and
 * repo), or words in a calendar event's title. A twin of the Foreman's
 * `WatchSource`.
 */
export type HeartbeatWatchSource =
  | { readonly kind: "mail"; readonly query: string }
  | { readonly kind: "github"; readonly reason: string; readonly repo?: string }
  | { readonly kind: "calendar"; readonly words: string };

export interface HeartbeatWatch {
  readonly watchId: string;
  readonly source: HeartbeatWatchSource;
}

/** The most watches one heartbeat carries, and the longest query or words: twins of the Foreman's MAX_WATCHES and WATCH_LIMITS. */
export const HEARTBEAT_WATCHES_MAX = 20;
export const HEARTBEAT_WATCH_QUERY_MAX = 200;

/**
 * One item a watch's check found: its id, and its subject (or title) and
 * sender as read, untrusted. A twin of the Foreman's `WatchedItem`.
 */
export interface HeartbeatWatchedItem {
  readonly id: string;
  readonly title: string;
  readonly from?: string;
  readonly link?: string;
  readonly start?: string;
}

/** What one watch's check came to: the items it found now (seen or not), or why it couldn't look. */
export type HeartbeatWatched = { readonly watchId: string; readonly items: readonly HeartbeatWatchedItem[] } | { readonly watchId: string; readonly failed: string };

/** The owner's decision on an action the Assistant proposed. Only an approval lets it carry the action out. */
export interface DecideActionMessage {
  readonly type: "DecideAction";
  readonly actionId: string;
  readonly approved: boolean;
}

/**
 * The Assistant gateway made (or tried) a call to an Ask tool the owner
 * approved for a Task (ADR-0017): the Assistant writes it in its access log,
 * like its own calls, with the arguments and whether it worked, never the
 * result. The Assistant made no call and is asked to make none.
 */
export interface RecordApprovedMcpCallMessage {
  readonly type: "RecordApprovedMcpCall";
  readonly taskId: string;
  readonly call: McpProposedCall;
  readonly outcome: "succeeded" | "failed";
}

/**
 * The factory asks to read the Assistant's access log (what it looked up,
 * never what it read), or to clear it. The answer carries the same `requestId`.
 */
export type AccessLogRequestMessage =
  | { readonly type: "ReadAccessLog"; readonly requestId: string }
  | { readonly type: "ClearAccessLog"; readonly requestId: string };


/**
 * The Assistant's lookups, by the name the access log (and its own tools)
 * use, each classified once:
 * - `external`: what it returns is untrusted content, so a Task that used it
 *   is remembered "from external content";
 * - `private`: it reads the owner's own data, so on a local model the web
 *   closes for the rest of the Task after one;
 * - `runtime`: the runtime runs it itself (Claude Code's WebSearch), not one
 *   of the Assistant's own tools (zone/tools.ts);
 * - `mcp`: a call to one of the owner's MCP connections' tools, which the
 *   model knows by each connection's and tool's name, not by this one.
 * A public page is external and not private; its own memory is private, and
 * external only when a memory it recalls was (zone/assistant.ts).
 */
export const LOOKUP_TOOLS = {
  // The owner's repos may be private, and anyone can write an issue.
  github_search: { external: true, private: true },
  github_read: { external: true, private: true },
  github_file: { external: true, private: true },
  // Check names come from workflow files, which a pull request can change.
  github_ci: { external: true, private: true },
  github_notifications: { external: true, private: true },
  web_fetch: { external: true, private: false },
  web_search: { external: true, private: false, runtime: true },
  memory_recall: { external: false, private: true },
  // The owner's own Assistant notes (ADR-0021 "only the owner saves an Assistant note"): their words, so not external; but private.
  note_recall: { external: false, private: true },
  // An Order's status, as the factory tells it (spec #175): the factory's own words about the owner's work, which may be on a private repo.
  order_status: { external: false, private: true },
  // A call to one of the owner's MCP connections' On tools (ADR-0017): its answer comes from a third party's server.
  // Private as far as a local model goes (it never gets one); which connections close after which reads is per connection.
  mcp_call: { external: true, private: true, mcp: true },
} as const satisfies Record<string, { readonly external: boolean; readonly private: boolean; readonly runtime?: true; readonly mcp?: true }>;
export type AccessTool = keyof typeof LOOKUP_TOOLS;
/** The lookups the access log records: one entry per call. */
export const ACCESS_TOOLS = Object.keys(LOOKUP_TOOLS) as readonly AccessTool[];

/** The lookups whose classification passes `test`, in the table's order. */
export function lookupsWhere(
  test: (kind: { readonly external: boolean; readonly private: boolean; readonly runtime?: true; readonly mcp?: true }) => boolean,
): readonly AccessTool[] {
  return ACCESS_TOOLS.filter((tool) => test(LOOKUP_TOOLS[tool]));
}
/** What a lookup was for: an owner's Task, a heartbeat's check for urgent news, the morning digest, or a schedule's skip check. */
export const ACCESS_SOURCES = ["task", "heartbeat", "digest", "schedule"] as const;
export type AccessSource = (typeof ACCESS_SOURCES)[number];
/** Why a lookup found nothing: its connector isn't connected, or it failed. A lookup that worked has no outcome. */
export const ACCESS_OUTCOMES = ["not-connected", "failed"] as const;
export type AccessOutcome = (typeof ACCESS_OUTCOMES)[number];
/** The longest query or URL an entry keeps. */
export const ACCESS_QUERY_MAX = 500;

/**
 * One lookup the Assistant made, as its access log records it: the shape of
 * the lookup, never what came back. No message body, subject, file content
 * or page text: only when, what for, which tool, the query or URL as the
 * caller gave it, and how many results.
 */
export interface AccessEntry {
  /** ISO-8601. */
  readonly at: string;
  readonly source: AccessSource;
  /** The Task's id, the heartbeat's, or the skip check's. */
  readonly sourceId: string;
  readonly tool: AccessTool;
  /** The query or URL as given, with any filters; at most ACCESS_QUERY_MAX characters. */
  readonly query: string;
  readonly results: number;
  readonly outcome?: AccessOutcome;
  /** For an MCP call (`mcp_call`): the connection and the tool, by name. Its arguments are the query; its result is never kept. */
  readonly mcp?: AccessMcpCall;
}

/**
 * Which MCP connection's tool a call reached; `approved` when it was an Ask
 * tool's call the owner approved, made by the gateway. No connection when
 * the Assistant gateway never answered which it would use (it wasn't
 * running, or it refused the read).
 */
export interface AccessMcpCall {
  readonly connection?: string;
  readonly tool: string;
  readonly approved?: true;
}

const oneOf = <T extends string>(known: readonly T[], value: unknown): T | undefined => known.find((candidate) => candidate === value);

/**
 * An access entry, checked, with only an entry's fields: anything else it
 * carries is dropped, so nothing but the lookup's shape crosses.
 */
export function parseAccessEntry(value: unknown): AccessEntry | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { at, source, sourceId, tool, query, results, outcome, mcp } = value as Record<string, unknown>;
  const knownSource = oneOf(ACCESS_SOURCES, source);
  const knownTool = oneOf(ACCESS_TOOLS, tool);
  const knownOutcome = oneOf(ACCESS_OUTCOMES, outcome);
  if (typeof at !== "string" || Number.isNaN(Date.parse(at)) || knownSource === undefined || knownTool === undefined) return undefined;
  if (typeof sourceId !== "string" || sourceId === "" || sourceId.length > 200 || typeof query !== "string") return undefined;
  if (typeof results !== "number" || !Number.isInteger(results) || results < 0) return undefined;
  if (outcome !== undefined && knownOutcome === undefined) return undefined;
  const call = knownTool === "mcp_call" ? parseAccessMcpCall(mcp) : undefined;
  if (knownTool === "mcp_call" && call === undefined) return undefined;
  return {
    at: new Date(at).toISOString(),
    source: knownSource,
    sourceId,
    tool: knownTool,
    query: query.slice(0, ACCESS_QUERY_MAX),
    results,
    ...(knownOutcome !== undefined && { outcome: knownOutcome }),
    ...(call !== undefined && { mcp: call }),
  };
}

/** An MCP call's connection (when it reached one) and tool, by names a Task could have been given. */
function parseAccessMcpCall(value: unknown): AccessMcpCall | undefined {
  const { connection, tool, approved } = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  if (connection !== undefined && !isMcpConnectionName(connection)) return undefined;
  if (typeof tool !== "string" || tool.length > MODEL_TOOL_NAME_LIMIT || !/^[A-Za-z0-9_-]+$/.test(tool)) return undefined;
  return { ...(connection !== undefined && { connection }), tool, ...(approved === true && { approved: true as const }) };
}

/**
 * Before a scheduled run: how many unread messages are from `from` (part of
 * the sender) and/or contain `matching`. Counted through the owner's
 * Gmail MCP connection (`search_threads` On), without the model, so it costs nothing.
 */
export interface CountUnreadMailMessage {
  readonly type: "CountUnreadMail";
  readonly countId: string;
  readonly from?: string;
  readonly matching?: string;
}

/**
 * The factory's answer to an `OrderStatusAsked`: the status as text
 * (Now, Waiting on you, Next), or why there is none. Text only.
 */
export interface OrderStatusAnsweredMessage {
  readonly type: "OrderStatusAnswered";
  readonly requestId: string;
  readonly text: string;
}

export type ToAssistant =
  | StartTaskMessage
  | OrderStatusAnsweredMessage
  | HeartbeatMessage
  | DecideActionMessage
  | RecordApprovedMcpCallMessage
  | CountUnreadMailMessage
  | AccessLogRequestMessage
  | MemoryRequestMessage
  | NoteRequestMessage
  | FactRequestMessage;

/** The most facts the owner can keep: every one goes with every Task. */
export const FACTS_MAX = 50;
/** The longest a fact can be, in characters. */
export const FACT_MAX_LENGTH = 300;

/**
 * A fact or standing instruction the owner wrote ("my manager is Dana",
 * "answer in Hebrew"), sent with every Task (spec #266, #260). One line of
 * text; its place in the list is its number.
 */
export interface AssistantFact {
  readonly id: string;
  readonly text: string;
}

/**
 * The owner works on their facts: list them, add one at the end, change one's
 * words, move one to a place in the list (0 is the first), or delete one.
 * Every request is answered with the whole list (FactsAnswered).
 */
export type FactRequestMessage =
  | { readonly type: "ListFacts"; readonly requestId: string }
  | { readonly type: "AddFact"; readonly requestId: string; readonly text: string }
  | { readonly type: "UpdateFact"; readonly requestId: string; readonly factId: string; readonly text: string }
  | { readonly type: "MoveFact"; readonly requestId: string; readonly factId: string; readonly to: number }
  | { readonly type: "DeleteFact"; readonly requestId: string; readonly factId: string };

/** A fact as the zone keeps it: whitespace folded to single spaces, trimmed. */
export function factText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Why a fact's words won't do (empty, or over FACT_MAX_LENGTH characters), or undefined. */
export function factProblem(text: string): string | undefined {
  const folded = factText(text);
  if (folded === "") return "A fact needs some words.";
  if ([...folded].length > FACT_MAX_LENGTH) return `A fact can be at most ${FACT_MAX_LENGTH} characters.`;
  return undefined;
}

/** The most memory entries one ListMemory may ask for: a page the owner views, never the whole store. */
export const MEMORY_PAGE_LIMIT = 100;

/**
 * The owner reviews the Assistant's memory: the newest `limit` entries,
 * those matching every word of `search` if given; forget one entry, or
 * everything; or pause (and resume) new memories.
 */
export type MemoryRequestMessage =
  | { readonly type: "ListMemory"; readonly requestId: string; readonly search?: string; readonly limit: number }
  | { readonly type: "ForgetMemory"; readonly requestId: string; readonly entryId: string }
  | { readonly type: "ForgetAllMemory"; readonly requestId: string }
  | { readonly type: "PauseMemory"; readonly requestId: string; readonly paused: boolean };

/**
 * One thing the Assistant remembers, as the owner reviews it: a Task (the
 * owner's request and the answer or failure), or a digest it wrote on a
 * heartbeat. `external` says it was made while reading untrusted content
 * (mail, GitHub, an MCP tool's answer or the web), which could have steered it.
 */
export interface MemoryEntry {
  /** `task:<taskId>` or `digest:<heartbeatId>`: what ForgetMemory names. */
  readonly id: string;
  readonly kind: "task" | "digest";
  /** The Task it came from. */
  readonly taskId?: string;
  /** ISO-8601. */
  readonly at: string;
  /** The owner's request, for a Task. */
  readonly request?: string;
  /** The answer, the failure's reason, or the digest. */
  readonly content: string;
  /** The Task failed: `content` is why. */
  readonly failed?: true;
  readonly external: boolean;
  /** The names of the files the owner sent with the Task: never the files themselves. */
  readonly attachments?: readonly string[];
}

/** The file types an Attachment may be, by MIME type, each with its kind. */
export const NOTE_ATTACHMENT_TYPES = {
  ...{ "image/png": "image", "image/jpeg": "image", "image/gif": "image", "image/webp": "image" },
  ...{ "audio/mpeg": "audio", "audio/mp4": "audio", "audio/wav": "audio", "audio/ogg": "audio" },
  ...{ "video/mp4": "video", "video/webm": "video", "video/quicktime": "video" },
} as const satisfies Record<string, AttachmentKind>;
export type AttachmentMimeType = keyof typeof NOTE_ATTACHMENT_TYPES;
export type AttachmentKind = "image" | "audio" | "video";
/** The largest Attachment a note takes: 25 MB. */
export const NOTE_ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;
/**
 * The most one chat message's Attachments hold together: 25 MB, so their
 * base64 in the JSON command (about 33.4 MB) fits the web login proxy's 40 MB
 * body cap (apps/web/next.config.ts). A departure from spec #231's "25 MB per
 * file": ADR-0022.
 */
export const CHAT_ATTACHMENTS_MAX_BYTES = NOTE_ATTACHMENT_MAX_BYTES;
/** The most Attachments one chat message may carry. Twin: CHAT_ATTACHMENTS_MAX_COUNT in the Foreman's chat-attachments.ts. */
export const CHAT_ATTACHMENTS_MAX_COUNT = 10;
/** Why one chat message can't carry Attachments of these sizes together, or undefined: too many, or too large together. */
export function chatAttachmentsRefusal(sizes: readonly number[]): string | undefined {
  if (sizes.length > CHAT_ATTACHMENTS_MAX_COUNT) return `A message can carry at most ${CHAT_ATTACHMENTS_MAX_COUNT} files.`;
  const total = sizes.reduce((sum, size) => sum + size, 0);
  return sizes.length > 1 && total > CHAT_ATTACHMENTS_MAX_BYTES ? "The files on one message can be at most 25 MB together." : undefined;
}
/** A chat Attachment's name with each line break or control character made a space, so a name can't pose as lines of the prompt. Twin: the Foreman's `chatAttachmentName`. */
export function chatAttachmentName(name: string): string {
  return name.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ");
}
/** The longest name an Attachment may have. Twin: ATTACHMENT_NAME_MAX_LENGTH in the Foreman's chat-attachments.ts. */
export const ATTACHMENT_NAME_MAX_LENGTH = 255;
/** Which check refuses a file of this name, type and size, with why, or undefined (the zone checks contents too). Name check twin: the Foreman's `attachmentNameProblem`. */
export function attachmentCheck(name: string, mimeType: string, size: number): { readonly failed: "name" | "size" | "type"; readonly refusal: string } | undefined {
  if (name.length > ATTACHMENT_NAME_MAX_LENGTH) return { failed: "name", refusal: `${name.slice(0, 40)}… has too long a name: an attachment's name can be at most ${ATTACHMENT_NAME_MAX_LENGTH} characters.` };
  if (size > NOTE_ATTACHMENT_MAX_BYTES) return { failed: "size", refusal: `${name} is too large: an attachment can be at most 25 MB.` };
  if (!Object.hasOwn(NOTE_ATTACHMENT_TYPES, mimeType)) return { failed: "type", refusal: `${name} is an unsupported type (${mimeType || "unknown"}). Accepted types: ${Object.keys(NOTE_ATTACHMENT_TYPES).join(", ")}.` };
  return undefined;
}
/** Why a note or Task won't take a file of this name, type and size, or undefined (the zone checks contents too). */
export function attachmentRefusal(name: string, mimeType: string, size: number): string | undefined {
  return attachmentCheck(name, mimeType, size)?.refusal;
}
/** The most notes one ListNotes may ask for. */
export const NOTE_PAGE_LIMIT = 100;
/** An image, audio or video file on an Assistant note. Its bytes cross only in answer to ReadNoteAttachment. */
export interface NoteAttachment {
  readonly id: string;
  /** The file's original name. */
  readonly name: string;
  readonly kind: AttachmentKind;
  readonly mimeType: AttachmentMimeType;
  readonly size: number;
  /** Empty until the owner writes one. */
  readonly caption: string;
}
/** Something the owner saved for the Assistant to recall (GLOSSARY: Assistant note). */
export interface AssistantNote {
  readonly id: string;
  readonly title: string;
  /** Markdown. */
  readonly body: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly attachments: readonly NoteAttachment[];
  /** Set on a list (spec #273): its items in the owner's order; its body is then empty. Missing on any other note. */
  readonly items?: readonly ListItem[];
}

/** The most lists the owner can keep. Twin: LISTS_MAX and the rest in the foreman package's lists.ts. */
export const LISTS_MAX = 50;
/** The most items one list holds. */
export const LIST_ITEMS_MAX = 200;
/** The longest an item's text, or an entry's value, can be. */
export const LIST_ITEM_MAX_LENGTH = 200;
/** The longest an entry's key, or a list's name, can be. */
export const LIST_KEY_MAX_LENGTH = 40;
export const LIST_NAME_MAX_LENGTH = 40;

/**
 * One item of a list: plain text the owner ticks, or a `key: value` entry (a key once per list, whatever its case).
 * `by: "assistant"` marks one a Task added: its words may come from mail or a web page, so recalling it marks a Task external.
 */
export type ListItem = ({ readonly id: string; readonly text: string; readonly done: boolean } | { readonly id: string; readonly key: string; readonly value: string }) & { readonly by?: "assistant" };

const characters = (text: string) => [...text].length;
/** A list's name, or a key, as the zone matches it: case and spacing aside. */
export const listWords = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

/** Why a list can't be saved with this name and these items, or undefined when it can: which limit it hits. */
export function listProblem(title: string, items: readonly ListItem[]): string | undefined {
  if (title.trim() === "") return "A list needs a name.";
  if (characters(title) > LIST_NAME_MAX_LENGTH) return `A list's name can be at most ${LIST_NAME_MAX_LENGTH} characters.`;
  if (items.length > LIST_ITEMS_MAX) return `A list holds at most ${LIST_ITEMS_MAX} items (this one has ${items.length}).`;
  const keys = new Set<string>();
  const ids = new Set<string>();
  for (const item of items) {
    if (ids.has(item.id)) return "Each item on a list needs its own id.";
    ids.add(item.id);
    if ("text" in item) {
      if (characters(item.text) > LIST_ITEM_MAX_LENGTH) return `An item can be at most ${LIST_ITEM_MAX_LENGTH} characters (one has ${characters(item.text)}).`;
      continue;
    }
    if (characters(item.key) > LIST_KEY_MAX_LENGTH) return `A key can be at most ${LIST_KEY_MAX_LENGTH} characters (one has ${characters(item.key)}).`;
    if (characters(item.value) > LIST_ITEM_MAX_LENGTH) return `A value can be at most ${LIST_ITEM_MAX_LENGTH} characters (${item.key}'s has ${characters(item.value)}).`;
    if (keys.has(listWords(item.key))) return `A key appears once in a list: ${item.key} is there twice.`;
    keys.add(listWords(item.key));
  }
  return undefined;
}
/**
 * The owner works on their Assistant notes (ADR-0021: only the owner saves
 * one). The zone handles these outside any Task; no tool a runtime reaches
 * sends them. An attachment's bytes cross as base64.
 */
export type NoteRequestMessage =
  /** The newest `limit` notes, or with `search`, the best matches for its words. */
  | { readonly type: "ListNotes"; readonly requestId: string; readonly search?: string; readonly limit: number }
  | { readonly type: "GetNote"; readonly requestId: string; readonly noteId: string }
  | { readonly type: "CreateNote"; readonly requestId: string; readonly title: string; readonly body: string }
  /** Changes the title, the body and any attachment's caption (by attachment id); what is left out stays. */
  | { readonly type: "UpdateNote"; readonly requestId: string; readonly noteId: string; readonly title?: string; readonly body?: string; readonly captions?: { readonly [attachmentId: string]: string } }
  | { readonly type: "AddNoteAttachment"; readonly requestId: string; readonly noteId: string; readonly name: string; readonly mimeType: string; readonly data: string }
  | { readonly type: "RemoveNoteAttachment"; readonly requestId: string; readonly noteId: string; readonly attachmentId: string }
  | { readonly type: "DeleteNote"; readonly requestId: string; readonly noteId: string }
  | { readonly type: "ReadNoteAttachment"; readonly requestId: string; readonly noteId: string; readonly attachmentId: string }
  /** Every list (spec #273), oldest first, answered with NotesListed. */
  | { readonly type: "ListLists"; readonly requestId: string }
  /** Saves a list whole: a new one with no `noteId`, else that list's name and items; answered with NoteAnswered. */
  | { readonly type: "SaveList"; readonly requestId: string; readonly noteId?: string; readonly title: string; readonly items: readonly ListItem[] };

/** The longest step a Task reports: what it is doing, in one line. Twin: ASSISTANT_STEP_LIMIT in the foreman package's assistant-task-progress.ts. */
export const TASK_STEP_LIMIT = 80;

/** How many lookups a Task may make; later calls are refused. Twin: ASSISTANT_LOOKUP_CAP in the foreman package's assistant-task-progress.ts. */
export const TASK_LOOKUP_CAP = 40;

/** Where one item of a Task's checklist is, as Claude Code's TodoWrite has it. */
export type TaskChecklistStatus = "pending" | "in_progress" | "completed";

/** One item of the checklist a Task keeps on a long job (Claude Code's TodoWrite). */
export interface TaskChecklistItem {
  readonly text: string;
  readonly status: TaskChecklistStatus;
}

/**
 * What a Task is doing as it works: a step (a tool's name and arguments in one
 * line of at most TASK_STEP_LIMIT characters, never what it found), or its
 * checklist as it now stands.
 */
export type TaskProgress =
  | { readonly step: string; readonly checklist?: undefined }
  | { readonly checklist: readonly TaskChecklistItem[]; readonly step?: undefined };

/** Tokens and the API-equivalent dollar estimate, as the factory's Cost has them. */
export interface TaskCost {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheCreationInputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly estimatedUsd: number;
}

/** What an outbound action does outside the Assistant. */
export type OutboundActionKind = "send" | "create" | "change";

/** Something the Assistant would send, create or change outside itself, as the owner sees it before deciding. */
export interface OutboundAction {
  readonly kind: OutboundActionKind;
  /** Who or what it acts on, such as an email address or a calendar. */
  readonly target: string;
  /** One line saying what it does. */
  readonly summary: string;
  /** The full content, such as the email's text. */
  readonly body: string;
  /**
   * A GitHub comment or new issue, field by field (ADR-0015). The Assistant
   * never makes it: on approval the factory hands exactly this to the
   * Assistant gateway, which writes it once.
   */
  readonly github?: GitHubWrite;
  /**
   * A call to one of the owner's MCP connections' Ask tools, with its exact
   * arguments (ADR-0017). The Assistant never makes it: on approval the
   * factory hands exactly this to the Assistant gateway, which makes it once.
   */
  readonly mcp?: McpProposedCall;
}

/** An Order the Assistant suggests. Only the owner's approval or rewrite makes it an Order. */
export interface OrderSuggestion {
  /** The request the Order would start with. */
  readonly request: string;
  /** The Target Repo, as `owner/name` or a local folder path, when the Assistant can tell. The Foreman resolves a path on approval. With several, the first. */
  readonly targetRepo?: string;
  /** Every Target Repo, first first, only when the suggestion names more than one (a multi-repo Order). */
  readonly targetRepos?: readonly string[];
  /** Why the Assistant suggests it, such as the email it read. */
  readonly reason: string;
}

/**
 * Whether the Assistant reads one of the owner's sources it holds a token for
 * (GitHub, its notifications): through its own token, from made-up demo data
 * (ASSISTANT_CONNECTORS=demo), or not at all; or the source refused its token
 * (revoked or expired). Only this word crosses, never a credential.
 */
export type AssistantConnectorState = "connected" | "demo" | "not-connected" | "refused";

/**
 * What answers the owner: canned answers, Claude on the Agent SDK, or a local
 * model on Ollama (what it reads goes to no model provider). Only this word
 * crosses, never a credential.
 */
export type AssistantRuntimeName = "canned" | "agent-sdk" | "ollama";

/** From the Assistant to the factory. */
export type FromAssistant =
  /**
   * The Assistant's process is up. `pid` and `cwd` are its own, and `runtime` says what answers the owner. On Claude, `model`
   * and `taskBudgetUsd` say which model it runs on and where each Task stops; on a local model, `model` is its name as Ollama lists it.
   */
  | {
      readonly type: "Ready";
      readonly pid: number;
      readonly cwd: string;
      /** Whether it reads the owner's GitHub, and its notifications, as connector states. */
      readonly github?: AssistantConnectorState;
      readonly githubNotifications?: AssistantConnectorState;
      readonly runtime: AssistantRuntimeName;
      readonly model?: string;
      readonly taskBudgetUsd?: number;
    }
  /** Its GitHub state changed while it ran: GitHub refused its token, or its notifications token. */
  | { readonly type: "GitHubReported"; readonly github: AssistantConnectorState; readonly notifications: AssistantConnectorState }
  /** What the Task has cost so far, in total. */
  | { readonly type: "CostReported"; readonly taskId: string; readonly cost: TaskCost }
  /** What the Task is doing now: a step, or its checklist. The factory shows it as text, cut to fit. */
  | ({ readonly type: "Progressed"; readonly taskId: string } & TaskProgress)
  /**
   * The Task's answer, or why it failed; `skillsUsed` names the Task's Skills it loaded, if any, in the order it first did;
   * `skippedConnections` the MCP connections whose On tools it was refused after a private read, each once (#257);
   * `stoppedLooking` when it made TASK_LOOKUP_CAP lookups and further calls were refused (#265).
   */
  | {
      readonly type: "Answered";
      readonly taskId: string;
      readonly result: string;
      readonly skillsUsed?: readonly string[];
      readonly skippedConnections?: readonly string[];
      readonly stoppedLooking?: true;
      readonly read?: TaskRead;
    }
  | {
      readonly type: "Failed";
      readonly taskId: string;
      readonly reason: string;
      readonly skillsUsed?: readonly string[];
      readonly skippedConnections?: readonly string[];
      readonly stoppedLooking?: true;
      readonly read?: TaskRead;
    }
  /** The heartbeat's outcome: the digest, if one was asked for, and anything urgent, which may be nothing. */
  | {
      readonly type: "HeartbeatReported";
      readonly heartbeatId: string;
      readonly digest?: string;
      readonly urgent: readonly string[];
      /** What each of the heartbeat's watches found (spec #262); none when it carried no watches. */
      readonly watched?: readonly HeartbeatWatched[];
    }
  | { readonly type: "HeartbeatFailed"; readonly heartbeatId: string; readonly reason: string }
  /** The Assistant would do something outside itself. It does nothing until the owner approves. */
  | { readonly type: "ActionProposed"; readonly taskId: string; readonly actionId: string; readonly action: OutboundAction }
  /** The Assistant suggests an Order. The owner approves, rewrites or dismisses it. */
  | { readonly type: "OrderSuggested"; readonly taskId: string; readonly suggestionId: string; readonly suggestion: OrderSuggestion }
  /** What came of the owner's decision on an action: carried out, or not and why. */
  | { readonly type: "ActionSettled"; readonly actionId: string; readonly performed: boolean; readonly detail: string }
  /** The access log, newest first: entries only, never what a lookup read. */
  | { readonly type: "AccessLogRead"; readonly requestId: string; readonly entries: readonly AccessEntry[] }
  /** The access log is empty now; `removed` says how many entries were deleted. */
  | { readonly type: "AccessLogCleared"; readonly requestId: string; readonly removed: number }
  /** The Assistant couldn't read or clear its access log. */
  | { readonly type: "AccessLogFailed"; readonly requestId: string; readonly reason: string }
  /** A skip check's count of unread mail: only the number. */
  | { readonly type: "UnreadMailCounted"; readonly countId: string; readonly count: number }
  | { readonly type: "UnreadMailCountFailed"; readonly countId: string; readonly reason: string }
  /** A page of the Assistant's memory, newest first: `total` entries match in all; `paused` says whether it makes new memories. */
  | { readonly type: "MemoryListed"; readonly requestId: string; readonly entries: readonly MemoryEntry[]; readonly total: number; readonly paused: boolean }
  /** A forget or pause is done: how many entries were forgotten, and whether memory is paused now. */
  | { readonly type: "MemoryChanged"; readonly requestId: string; readonly forgotten: number; readonly paused: boolean }
  | { readonly type: "MemoryRequestFailed"; readonly requestId: string; readonly reason: string }
  /** A page of the owner's notes: newest first, or best match first for a search; `total` match in all. */
  | { readonly type: "NotesListed"; readonly requestId: string; readonly notes: readonly AssistantNote[]; readonly total: number }
  /** The note asked for, or as it is after a create, update, or an attachment added or removed. */
  | { readonly type: "NoteAnswered"; readonly requestId: string; readonly note: AssistantNote }
  /** A note and its files are gone; `deleted` is false when there was no such note. */
  | { readonly type: "NoteDeleted"; readonly requestId: string; readonly deleted: boolean }
  /** An attachment's bytes, as base64. */
  | { readonly type: "NoteAttachmentRead"; readonly requestId: string; readonly attachment: NoteAttachment; readonly data: string }
  /** Why a note request wasn't done: no such note or attachment, or a refused file (too large, an unsupported type, or contents that don't match it). */
  | { readonly type: "NoteRequestFailed"; readonly requestId: string; readonly reason: string }
  /** The owner's facts, in order, after a fact request; `factId` names the fact it added, changed, moved or deleted. */
  | { readonly type: "FactsAnswered"; readonly requestId: string; readonly facts: readonly AssistantFact[]; readonly factId?: string }
  /** Why a fact request wasn't done: no such fact, words that won't do, or the list is full. */
  | { readonly type: "FactRequestFailed"; readonly requestId: string; readonly reason: string }
  /**
   * A message with a `requestId` the zone couldn't read: a type its code doesn't know, or fields it doesn't
   * take, most likely because the factory is newer than the Assistant's image. `requestType` is the message's type, if it had one.
   */
  | { readonly type: "RequestNotUnderstood"; readonly requestId: string; readonly requestType?: string }
  /**
   * The Task's model asked for an Order's status (`order_status`): the Order's id, or its first characters,
   * or none for the latest open Order. The factory answers with OrderStatusAnswered; it only reads.
   */
  | { readonly type: "OrderStatusAsked"; readonly taskId: string; readonly requestId: string; readonly orderId?: string };

/** Why the zone didn't do a note request (NoteRequestFailed): no such note or file, or a refused file; unlike an Assistant that isn't running. */
export class NoteRefusal extends Error {
  override readonly name = "NoteRefusal";
}

/** Whether `error` is the zone's NoteRefusal; by name, so it holds across bundles of this module. */
export const isNoteRefusal = (error: unknown): error is NoteRefusal => error instanceof Error && error.name === "NoteRefusal";

/** Whether a message is one of the owner's note requests. */
/** Every note request's type, named one by one: the type checker refuses a new one left out. */
const NOTE_REQUEST_TYPES: Record<NoteRequestMessage["type"], true> = { ListNotes: true, GetNote: true, CreateNote: true, UpdateNote: true, AddNoteAttachment: true, RemoveNoteAttachment: true, DeleteNote: true, ReadNoteAttachment: true, ListLists: true, SaveList: true };
export const isNoteRequest = (message: ToAssistant): message is NoteRequestMessage => Object.hasOwn(NOTE_REQUEST_TYPES, message.type);

const FACT_REQUEST_TYPES: Record<FactRequestMessage["type"], true> = { ListFacts: true, AddFact: true, UpdateFact: true, MoveFact: true, DeleteFact: true };
/** Whether a message is one of the owner's fact requests. */
export const isFactRequest = (message: ToAssistant): message is FactRequestMessage => Object.hasOwn(FACT_REQUEST_TYPES, message.type);

/** A message from the factory, checked: anything else is refused. */
export function parseToAssistant(message: unknown): ToAssistant | undefined {
  if (typeof message !== "object" || message === null) return undefined;
  if ((message as { type?: unknown }).type === "Heartbeat") return parseHeartbeat(message as Record<string, unknown>);
  if ((message as { type?: unknown }).type === "CountUnreadMail") return parseCount(message as Record<string, unknown>);
  const memoryRequest = parseMemoryRequest(message as Record<string, unknown>);
  if (memoryRequest) return memoryRequest;
  const noteRequest = parseNoteRequest(message as Record<string, unknown>);
  if (noteRequest) return noteRequest;
  const factRequest = parseFactRequest(message as Record<string, unknown>);
  if (factRequest) return factRequest;
  const { type, taskId, text, actionId, approved, requestId } = message as Record<string, unknown>;
  if (type === "OrderStatusAnswered") {
    if (typeof requestId !== "string" || requestId === "" || typeof text !== "string") return undefined;
    return { type, requestId, text };
  }
  if (type === "ReadAccessLog" || type === "ClearAccessLog") {
    if (typeof requestId !== "string" || requestId === "") return undefined;
    return type === "ReadAccessLog" ? { type, requestId } : { type, requestId };
  }
  if (type === "RecordApprovedMcpCall") return parseRecordApprovedMcpCall(message as Record<string, unknown>);
  if (type === "DecideAction") {
    if (typeof actionId !== "string" || actionId === "" || typeof approved !== "boolean") return undefined;
    return { type, actionId, approved };
  }
  if (type !== "StartTask" || typeof taskId !== "string" || taskId === "" || typeof text !== "string") return undefined;
  const { skills, mcp, attachments, earlier, tracked } = message as Record<string, unknown>;
  const connections = parseTaskMcp(mcp);
  const files = parseChatAttachments(attachments);
  if (files === undefined) return undefined;
  const turns = parseEarlierTurns(earlier);
  const withMcp = {
    ...(connections.length > 0 && { mcp: connections }),
    ...(files.length > 0 && { attachments: files }),
    ...(turns !== undefined && { earlier: turns }),
    ...(Array.isArray(tracked) && { tracked: parseTaskTracked(tracked) }),
  };
  if (skills === undefined) return { type, taskId, text, ...withMcp };
  const parsed = parseTaskSkills(skills);
  return parsed === undefined ? undefined : { type, taskId, text, skills: parsed, ...withMcp };
}

/**
 * A Task's earlier turns, field by field: the last 10 well-formed ones, each
 * string cut to 24,000 characters; a malformed turn is dropped, and
 * anything that isn't turns at all means none. A turn left out here counts
 * as left out.
 */
function parseEarlierTurns(value: unknown): TaskEarlierTurns | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { turns, leftOut, readPrivate, external: carriesExternal } = value as Record<string, unknown>;
  if (!Array.isArray(turns)) return undefined;
  const cut = (text: string) => text.slice(0, EARLIER_TURN_CHARS);
  const taken: TaskEarlierTurn[] = [];
  for (const turn of turns as unknown[]) {
    const { text, answer, failure, attachments, external } = (typeof turn === "object" && turn !== null ? turn : {}) as Record<string, unknown>;
    if (typeof text !== "string") continue;
    const names = Array.isArray(attachments) ? (attachments as unknown[]).filter((name): name is string => typeof name === "string").map((name) => chatAttachmentName(name)) : [];
    taken.push({
      text: cut(text),
      ...(typeof answer === "string" && { answer: cut(answer) }),
      ...(typeof answer !== "string" && typeof failure === "string" && { failure: cut(failure) }),
      ...(names.length > 0 && { attachments: names }),
      ...(external === true && { external: true as const }),
    });
  }
  const kept = taken.slice(-EARLIER_TURNS_LIMIT);
  const older = typeof leftOut === "number" && Number.isSafeInteger(leftOut) && leftOut > 0 ? leftOut : 0;
  if (kept.length === 0 && readPrivate !== true && carriesExternal !== true) return undefined;
  return {
    turns: kept,
    leftOut: older + taken.length - kept.length,
    ...(readPrivate === true && { readPrivate: true as const }),
    ...(carriesExternal === true && { external: true as const }),
  };
}

/** A Task's chat attachments, or undefined when any isn't one; only their shape: the zone refuses the rest with a Failed report. Twin: the Foreman's `checkChatAttachments`. */
function parseChatAttachments(value: unknown): ChatAttachment[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  const files: ChatAttachment[] = [];
  for (const entry of value as unknown[]) {
    const { name, mimeType, data } = (entry ?? {}) as Record<string, unknown>;
    if (typeof name !== "string" || chatAttachmentName(name).trim() === "" || typeof mimeType !== "string" || typeof data !== "string") return undefined;
    files.push({ name: chatAttachmentName(name), mimeType, data });
  }
  return files;
}
function parseRecordApprovedMcpCall({ taskId, call, outcome }: Record<string, unknown>): RecordApprovedMcpCallMessage | undefined {
  if (typeof taskId !== "string" || taskId === "" || taskId.length > 200 || (outcome !== "succeeded" && outcome !== "failed")) return undefined;
  const checked = checkMcpProposedCall(call);
  return checked === undefined ? undefined : { type: "RecordApprovedMcpCall", taskId, call: checked, outcome };
}

/**
 * A Task's MCP connections, field by field: a connection the factory could
 * have named, each tool a definition whose combined name the model takes,
 * with a switch a Task knows. Anything else is dropped, never offered.
 */
/** A scheduled run's tracked values: only well-formed series and points count, within TASK_TRACKED_LIMITS. */
function parseTaskTracked(value: readonly unknown[]): TaskTrackedSeries[] {
  const taken: TaskTrackedSeries[] = [];
  for (const entry of value) {
    if (taken.length >= TASK_TRACKED_LIMITS.series) break;
    const { name, unit, points } = (typeof entry === "object" && entry !== null ? entry : {}) as Record<string, unknown>;
    if (typeof name !== "string" || name.trim() === "" || name.length > TASK_TRACKED_LIMITS.name || TRACKED_NOT_TEXT.test(name)) continue;
    if (unit !== undefined && (typeof unit !== "string" || unit.length > TASK_TRACKED_LIMITS.unit || TRACKED_NOT_TEXT.test(unit))) continue;
    if (taken.some((known) => known.name === name)) continue;
    const kept = (Array.isArray(points) ? (points as unknown[]) : []).flatMap((point) => {
      const { date, value } = (typeof point === "object" && point !== null ? point : {}) as Record<string, unknown>;
      return typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) && typeof value === "number" && Number.isFinite(value) ? [{ date, value }] : [];
    });
    taken.push({ name, ...(typeof unit === "string" && unit !== "" && { unit }), points: kept.slice(-TASK_TRACKED_LIMITS.points) });
  }
  return taken;
}

function parseTaskMcp(value: unknown): TaskMcpConnection[] {
  if (!Array.isArray(value)) return [];
  const taken: TaskMcpConnection[] = [];
  for (const entry of value as unknown[]) {
    const { name, tools } = (typeof entry === "object" && entry !== null ? entry : {}) as Record<string, unknown>;
    if (!isMcpConnectionName(name) || taken.some((known) => known.name === name)) continue;
    const given: TaskMcpTool[] = [];
    for (const tool of Array.isArray(tools) ? (tools as unknown[]) : []) {
      const definition = checkMcpToolDefinition(tool);
      const setting = (tool as { switch?: unknown }).switch;
      if (definition === undefined || (setting !== "on" && setting !== "ask")) continue;
      if (!/^[A-Za-z0-9_-]+$/.test(definition.name) || mcpModelToolName(name, definition.name).length > MODEL_TOOL_NAME_LIMIT) continue;
      if (given.some((known) => known.name === definition.name)) continue;
      given.push({ ...definition, switch: setting });
    }
    const mayReceiveReads = (entry as { mayReceiveReads?: unknown }).mayReceiveReads === true;
    const operator = (entry as { operator?: unknown }).operator;
    const known = typeof operator === "string" && operator !== "" && operator.length <= MCP_OPERATOR_LIMIT;
    if (given.length > 0) taken.push({ name, ...(known && { operator }), ...(mayReceiveReads && { mayReceiveReads: true as const }), tools: given });
  }
  return taken;
}

function parseTaskSkills(value: unknown): TaskSkills | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { plugin, skills } = value as Record<string, unknown>;
  if (typeof plugin !== "string" || !plugin.startsWith("/") || plugin.split("/").includes("..") || !Array.isArray(skills)) return undefined;
  const given: { name: string; version: string }[] = [];
  for (const skill of skills as unknown[]) {
    const { name, version } = (typeof skill === "object" && skill !== null ? skill : {}) as Record<string, unknown>;
    if (typeof name !== "string" || !SKILL_NAME.test(name) || typeof version !== "string" || version === "") return undefined;
    given.push({ name, version });
  }
  return { plugin, skills: given };
}

function parseMemoryRequest({ type, requestId, search, limit, entryId, paused }: Record<string, unknown>): MemoryRequestMessage | undefined {
  if (typeof requestId !== "string" || requestId === "") return undefined;
  if (type === "ListMemory") {
    if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > MEMORY_PAGE_LIMIT) return undefined;
    if (search !== undefined && typeof search !== "string") return undefined;
    return { type, requestId, limit, ...(search !== undefined && search.trim() !== "" && { search }) };
  }
  if (type === "ForgetMemory") return typeof entryId === "string" && entryId !== "" ? { type, requestId, entryId } : undefined;
  if (type === "ForgetAllMemory") return { type, requestId };
  if (type === "PauseMemory") return typeof paused === "boolean" ? { type, requestId, paused } : undefined;
  return undefined;
}

const isId = (value: unknown): value is string => typeof value === "string" && value !== "" && value.length <= 200;

function parseNoteRequest(message: Record<string, unknown>): NoteRequestMessage | undefined {
  const { type, requestId, search, limit, noteId, attachmentId, title, body, captions, name, mimeType, data, items } = message;
  if (!isId(requestId)) return undefined;
  if (type === "ListLists") return { type, requestId };
  if (type === "SaveList") {
    const listItems = listItemsOf(items);
    if (typeof title !== "string" || listItems === undefined || (noteId !== undefined && !isId(noteId))) return undefined;
    return { type, requestId, ...(noteId !== undefined && { noteId }), title, items: listItems };
  }
  if (type === "ListNotes") {
    if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > NOTE_PAGE_LIMIT) return undefined;
    if (search !== undefined && typeof search !== "string") return undefined;
    return { type, requestId, limit, ...(search !== undefined && search.trim() !== "" && { search }) };
  }
  if (type === "CreateNote") return typeof title === "string" && typeof body === "string" ? { type, requestId, title, body } : undefined;
  if (!isId(noteId)) return undefined;
  if (type === "GetNote" || type === "DeleteNote") return { type, requestId, noteId };
  if (type === "UpdateNote") {
    if ((title !== undefined && typeof title !== "string") || (body !== undefined && typeof body !== "string")) return undefined;
    let given: Record<string, string> | undefined;
    if (captions !== undefined) {
      if (typeof captions !== "object" || captions === null || Array.isArray(captions)) return undefined;
      given = {};
      for (const [id, caption] of Object.entries(captions)) {
        if (!isId(id) || typeof caption !== "string") return undefined;
        given[id] = caption;
      }
    }
    return { type, requestId, noteId, ...(title !== undefined && { title }), ...(body !== undefined && { body }), ...(given !== undefined && { captions: given }) };
  }
  if (type === "AddNoteAttachment") {
    if (typeof name !== "string" || name === "" || typeof mimeType !== "string" || typeof data !== "string") return undefined;
    return { type, requestId, noteId, name, mimeType, data };
  }
  if (!isId(attachmentId)) return undefined;
  if (type === "RemoveNoteAttachment" || type === "ReadNoteAttachment") return { type, requestId, noteId, attachmentId };
  return undefined;
}

/** A list's items, field by field: each an id with plain text and whether it is ticked, or a key and its value; undefined when any isn't. */
function listItemsOf(items: unknown): ListItem[] | undefined {
  if (!Array.isArray(items)) return undefined;
  const checked: ListItem[] = [];
  for (const item of items as unknown[]) {
    if (typeof item !== "object" || item === null) return undefined;
    const { id, text, done, key, value, by } = item as Record<string, unknown>;
    if (!isId(id) || (by !== undefined && by !== "assistant")) return undefined;
    const added = by === "assistant" ? { by: "assistant" as const } : {};
    if (typeof text === "string" && typeof done === "boolean" && key === undefined && value === undefined) checked.push({ id, text, done, ...added });
    else if (typeof key === "string" && key.trim() !== "" && typeof value === "string" && text === undefined && done === undefined) checked.push({ id, key, value, ...added });
    else return undefined;
  }
  return checked;
}

function parseFactRequest({ type, requestId, factId, text, to }: Record<string, unknown>): FactRequestMessage | undefined {
  if (!isId(requestId)) return undefined;
  if (type === "ListFacts") return { type, requestId };
  if (type === "AddFact") return typeof text === "string" ? { type, requestId, text } : undefined;
  if (!isId(factId)) return undefined;
  if (type === "UpdateFact") return typeof text === "string" ? { type, requestId, factId, text } : undefined;
  if (type === "MoveFact") return typeof to === "number" && Number.isSafeInteger(to) && to >= 0 ? { type, requestId, factId, to } : undefined;
  if (type === "DeleteFact") return { type, requestId, factId };
  return undefined;
}

function parseCount({ countId, from, matching }: Record<string, unknown>): CountUnreadMailMessage | undefined {
  if (typeof countId !== "string" || countId === "") return undefined;
  if ((from !== undefined && typeof from !== "string") || (matching !== undefined && typeof matching !== "string")) return undefined;
  return { type: "CountUnreadMail", countId, ...(from !== undefined && { from }), ...(matching !== undefined && { matching }) };
}

function parseHeartbeat({ heartbeatId, at, digest, timeZone, watches }: Record<string, unknown>): HeartbeatMessage | undefined {
  if (typeof heartbeatId !== "string" || heartbeatId === "" || typeof digest !== "boolean" || typeof timeZone !== "string") return undefined;
  if (typeof at !== "string" || Number.isNaN(Date.parse(at))) return undefined;
  if (watches === undefined) return { type: "Heartbeat", heartbeatId, at: new Date(at).toISOString(), digest, timeZone };
  if (!Array.isArray(watches) || watches.length > HEARTBEAT_WATCHES_MAX) return undefined;
  const parsed = watches.map(parseHeartbeatWatch);
  if (parsed.some((watch) => watch === undefined)) return undefined;
  return { type: "Heartbeat", heartbeatId, at: new Date(at).toISOString(), digest, timeZone, watches: parsed as HeartbeatWatch[] };
}

/** One watch a heartbeat carries, checked strictly: its id and its source, nothing else. */
function parseHeartbeatWatch(value: unknown): HeartbeatWatch | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { watchId, source } = value as Record<string, unknown>;
  if (typeof watchId !== "string" || watchId === "" || watchId.length > 100 || typeof source !== "object" || source === null) return undefined;
  const { kind, query, reason, repo, words } = source as Record<string, unknown>;
  const text = (field: unknown) => typeof field === "string" && field.trim() !== "" && field.length <= HEARTBEAT_WATCH_QUERY_MAX;
  if (kind === "mail" && text(query)) return { watchId, source: { kind, query: query as string } };
  if (kind === "calendar" && text(words)) return { watchId, source: { kind, words: words as string } };
  if (kind === "github" && typeof reason === "string" && /^[a-z_]{1,40}$/.test(reason)) {
    if (repo === undefined) return { watchId, source: { kind, reason } };
    if (typeof repo === "string" && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return { watchId, source: { kind, reason, repo } };
  }
  return undefined;
}
