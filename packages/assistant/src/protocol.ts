/**
 * The only messages that cross between the factory and the Assistant's
 * process (ADR-0004). The factory hands over a Task: the owner's words. The
 * Assistant answers with its result, a failure or the Task's Cost. Nothing
 * else crosses: no Orders, no Brain, no Target Repo, no credentials.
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

export type ToAssistant = StartTaskMessage;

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
  | { readonly type: "Failed"; readonly taskId: string; readonly reason: string };

/** A message from the factory, checked: anything else is refused. */
export function parseToAssistant(message: unknown): ToAssistant | undefined {
  if (typeof message !== "object" || message === null) return undefined;
  const { type, taskId, text } = message as Record<string, unknown>;
  if (type !== "StartTask" || typeof taskId !== "string" || taskId === "" || typeof text !== "string") return undefined;
  return { type, taskId, text };
}
