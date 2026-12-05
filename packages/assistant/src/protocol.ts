/**
 * The only messages that cross between the factory and the Assistant's
 * process (ADR-0004). The factory hands over a Task: the owner's words. The
 * Assistant answers with its result, a failure or the Task's Cost. The
 * factory's clock also sends heartbeats, which the Assistant answers with the
 * digest or urgent news it read through its own connectors. Anything it
 * would send, create or change outside itself, and any Order it would start,
 * crosses only as a proposal that waits in the owner's Inbox; the factory
 * hands back the owner's decision on an action. When its process starts it
 * says, in one word each, whether it reads the owner's Gmail, Calendar and
 * Drive, and which runtime answers the owner. Before a scheduled run, the
 * factory may ask it to count the owner's unread mail from a sender or
 * matching some words (a free skip check), and only the number comes back.
 * The owner can review its memory: the factory asks for the entries the
 * owner is viewing (a page, maybe searched), and to forget one, forget
 * everything, or pause new memories; the entries cross only in answer to
 * that ask, and the factory keeps none of them.
 * Nothing else crosses: no Orders, no Brain, no Target Repo, no credentials.
 * The Assistant's own tokens never reach it either: its credential gateway
 * holds them (gateway-protocol.ts).
 *
 * This file imports nothing, so both sides can share it without either
 * reaching into the other.
 */

/** From the factory to the Assistant. */
export interface StartTaskMessage {
  readonly type: "StartTask";
  readonly taskId: string;
  /** The owner's request, in their words. */
  readonly text: string;
}

/**
 * From the factory's clock: time for the Assistant to check the owner's
 * connectors. With `digest`, it puts together the morning digest; either way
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
}

/** The owner's decision on an action the Assistant proposed. Only an approval lets it carry the action out. */
export interface DecideActionMessage {
  readonly type: "DecideAction";
  readonly actionId: string;
  readonly approved: boolean;
}

/**
 * Before a scheduled run: how many unread messages are from `from` (part of
 * the sender) and/or contain `matching`. Counted through the connectors,
 * without the model, so it costs nothing.
 */
export interface CountUnreadMailMessage {
  readonly type: "CountUnreadMail";
  readonly countId: string;
  readonly from?: string;
  readonly matching?: string;
}

export type ToAssistant = StartTaskMessage | HeartbeatMessage | DecideActionMessage | CountUnreadMailMessage | MemoryRequestMessage;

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
 * (mail, the calendar, Drive or the web), which could have steered it.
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
}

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
}

/** An Order the Assistant suggests. Only the owner's approval or rewrite makes it an Order. */
export interface OrderSuggestion {
  /** The request the Order would start with. */
  readonly request: string;
  /** The Target Repo, as `owner/name` or a local folder path, when the Assistant can tell. The Foreman resolves a path on approval. */
  readonly targetRepo?: string;
  /** Why the Assistant suggests it, such as the email it read. */
  readonly reason: string;
}

/**
 * Whether the Assistant reads the owner's Gmail, Calendar and Drive: through
 * its own Google access, from made-up demo data, or not at all; or Google
 * refused its token (the grant was revoked or has expired). Only this word
 * crosses, never a credential.
 */
export type AssistantConnectorState = "connected" | "demo" | "not-connected" | "refused";

/**
 * Why the Assistant isn't connected although it has Google access, in one
 * word: its credential gateway (which holds its token) isn't running or
 * isn't answering. Nothing falls back to handing the Assistant the token.
 */
export type AssistantConnectorReason = "gateway-down";

/** What answers the owner: canned answers, or Claude on the Agent SDK. Only this word crosses, never a credential. */
export type AssistantRuntimeName = "canned" | "agent-sdk";

/** From the Assistant to the factory. */
export type FromAssistant =
  /**
   * The Assistant's process is up. `pid` and `cwd` are its own; `connectors` says whether it reads the owner's Google account
   * (with `connectorsReason` when it can't although it has access), and `runtime` what answers the owner. On Claude, `model`
   * and `taskBudgetUsd` say which model it runs on and where each Task stops.
   */
  | {
      readonly type: "Ready";
      readonly pid: number;
      readonly cwd: string;
      readonly connectors: AssistantConnectorState;
      readonly connectorsReason?: AssistantConnectorReason;
      readonly runtime: AssistantRuntimeName;
      readonly model?: string;
      readonly taskBudgetUsd?: number;
    }
  /** Its connector state changed while it ran: Google refused its token, or its credential gateway stopped answering (or answers again). */
  | { readonly type: "ConnectorsReported"; readonly connectors: AssistantConnectorState; readonly reason?: AssistantConnectorReason }
  /** What the Task has cost so far, in total. */
  | { readonly type: "CostReported"; readonly taskId: string; readonly cost: TaskCost }
  | { readonly type: "Answered"; readonly taskId: string; readonly result: string }
  | { readonly type: "Failed"; readonly taskId: string; readonly reason: string }
  /** The heartbeat's outcome: the digest, if one was asked for, and anything urgent, which may be nothing. */
  | { readonly type: "HeartbeatReported"; readonly heartbeatId: string; readonly digest?: string; readonly urgent: readonly string[] }
  | { readonly type: "HeartbeatFailed"; readonly heartbeatId: string; readonly reason: string }
  /** The Assistant would do something outside itself. It does nothing until the owner approves. */
  | { readonly type: "ActionProposed"; readonly taskId: string; readonly actionId: string; readonly action: OutboundAction }
  /** The Assistant suggests an Order. The owner approves, rewrites or dismisses it. */
  | { readonly type: "OrderSuggested"; readonly taskId: string; readonly suggestionId: string; readonly suggestion: OrderSuggestion }
  /** What came of the owner's decision on an action: carried out, or not and why. */
  | { readonly type: "ActionSettled"; readonly actionId: string; readonly performed: boolean; readonly detail: string }
  /** A skip check's count of unread mail: only the number. */
  | { readonly type: "UnreadMailCounted"; readonly countId: string; readonly count: number }
  | { readonly type: "UnreadMailCountFailed"; readonly countId: string; readonly reason: string }
  /** A page of the Assistant's memory, newest first: `total` entries match in all; `paused` says whether it makes new memories. */
  | { readonly type: "MemoryListed"; readonly requestId: string; readonly entries: readonly MemoryEntry[]; readonly total: number; readonly paused: boolean }
  /** A forget or pause is done: how many entries were forgotten, and whether memory is paused now. */
  | { readonly type: "MemoryChanged"; readonly requestId: string; readonly forgotten: number; readonly paused: boolean }
  | { readonly type: "MemoryRequestFailed"; readonly requestId: string; readonly reason: string };

/** A message from the factory, checked: anything else is refused. */
export function parseToAssistant(message: unknown): ToAssistant | undefined {
  if (typeof message !== "object" || message === null) return undefined;
  if ((message as { type?: unknown }).type === "Heartbeat") return parseHeartbeat(message as Record<string, unknown>);
  if ((message as { type?: unknown }).type === "CountUnreadMail") return parseCount(message as Record<string, unknown>);
  const memoryRequest = parseMemoryRequest(message as Record<string, unknown>);
  if (memoryRequest) return memoryRequest;
  const { type, taskId, text, actionId, approved } = message as Record<string, unknown>;
  if (type === "DecideAction") {
    if (typeof actionId !== "string" || actionId === "" || typeof approved !== "boolean") return undefined;
    return { type, actionId, approved };
  }
  if (type !== "StartTask" || typeof taskId !== "string" || taskId === "" || typeof text !== "string") return undefined;
  return { type, taskId, text };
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

function parseCount({ countId, from, matching }: Record<string, unknown>): CountUnreadMailMessage | undefined {
  if (typeof countId !== "string" || countId === "") return undefined;
  if ((from !== undefined && typeof from !== "string") || (matching !== undefined && typeof matching !== "string")) return undefined;
  return { type: "CountUnreadMail", countId, ...(from !== undefined && { from }), ...(matching !== undefined && { matching }) };
}

function parseHeartbeat({ heartbeatId, at, digest, timeZone }: Record<string, unknown>): HeartbeatMessage | undefined {
  if (typeof heartbeatId !== "string" || heartbeatId === "" || typeof digest !== "boolean" || typeof timeZone !== "string") return undefined;
  if (typeof at !== "string" || Number.isNaN(Date.parse(at))) return undefined;
  return { type: "Heartbeat", heartbeatId, at: new Date(at).toISOString(), digest, timeZone };
}
