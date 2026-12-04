/**
 * The only messages that cross between the factory and the Assistant's
 * process (ADR-0004). The factory hands over a Task: the owner's words. The
 * Assistant answers with its result, a failure or the Task's Cost. The
 * factory's clock also sends heartbeats, which the Assistant answers with the
 * digest or urgent news it read through its own connectors. Nothing else
 * crosses: no Orders, no Brain, no Target Repo, no credentials.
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

export type ToAssistant = StartTaskMessage | HeartbeatMessage;

/** Tokens and the API-equivalent dollar estimate, as the factory's Cost has them. */
export interface TaskCost {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheCreationInputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly estimatedUsd: number;
}

/** From the Assistant to the factory. */
export type FromAssistant =
  /** The Assistant's process is up. `pid` and `cwd` are its own. */
  | { readonly type: "Ready"; readonly pid: number; readonly cwd: string }
  /** What the Task has cost so far, in total. */
  | { readonly type: "CostReported"; readonly taskId: string; readonly cost: TaskCost }
  | { readonly type: "Answered"; readonly taskId: string; readonly result: string }
  | { readonly type: "Failed"; readonly taskId: string; readonly reason: string }
  /** The heartbeat's outcome: the digest, if one was asked for, and anything urgent, which may be nothing. */
  | { readonly type: "HeartbeatReported"; readonly heartbeatId: string; readonly digest?: string; readonly urgent: readonly string[] }
  | { readonly type: "HeartbeatFailed"; readonly heartbeatId: string; readonly reason: string };

/** A message from the factory, checked: anything else is refused. */
export function parseToAssistant(message: unknown): ToAssistant | undefined {
  if (typeof message !== "object" || message === null) return undefined;
  if ((message as { type?: unknown }).type === "Heartbeat") return parseHeartbeat(message as Record<string, unknown>);
  const { type, taskId, text } = message as Record<string, unknown>;
  if (type !== "StartTask" || typeof taskId !== "string" || taskId === "" || typeof text !== "string") return undefined;
  return { type, taskId, text };
}

function parseHeartbeat({ heartbeatId, at, digest, timeZone }: Record<string, unknown>): HeartbeatMessage | undefined {
  if (typeof heartbeatId !== "string" || heartbeatId === "" || typeof digest !== "boolean" || typeof timeZone !== "string") return undefined;
  if (typeof at !== "string" || Number.isNaN(Date.parse(at))) return undefined;
  return { type: "Heartbeat", heartbeatId, at: new Date(at).toISOString(), digest, timeZone };
}
