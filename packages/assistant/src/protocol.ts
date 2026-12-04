/**
 * The only messages that cross between the factory and the Assistant's
 * process (ADR-0004). The factory hands over a Task: the owner's words. The
 * Assistant answers with its result, a failure or the Task's Cost. Anything it
 * would send, create or change outside itself, and any Order it would start,
 * crosses only as a proposal that waits in the owner's Inbox; the factory
 * hands back the owner's decision on an action. Nothing else crosses: no
 * Orders, no Brain, no Target Repo, no credentials.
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

/** The owner's decision on an action the Assistant proposed. Only an approval lets it carry the action out. */
export interface DecideActionMessage {
  readonly type: "DecideAction";
  readonly actionId: string;
  readonly approved: boolean;
}

export type ToAssistant = StartTaskMessage | DecideActionMessage;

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
  /** The Target Repo, as `owner/name`, when the Assistant can tell. */
  readonly targetRepo?: string;
  /** Why the Assistant suggests it, such as the email it read. */
  readonly reason: string;
}

/** From the Assistant to the factory. */
export type FromAssistant =
  /** The Assistant's process is up. `pid` and `cwd` are its own. */
  | { readonly type: "Ready"; readonly pid: number; readonly cwd: string }
  /** What the Task has cost so far, in total. */
  | { readonly type: "CostReported"; readonly taskId: string; readonly cost: TaskCost }
  | { readonly type: "Answered"; readonly taskId: string; readonly result: string }
  | { readonly type: "Failed"; readonly taskId: string; readonly reason: string }
  /** The Assistant would do something outside itself. It does nothing until the owner approves. */
  | { readonly type: "ActionProposed"; readonly taskId: string; readonly actionId: string; readonly action: OutboundAction }
  /** The Assistant suggests an Order. The owner approves, rewrites or dismisses it. */
  | { readonly type: "OrderSuggested"; readonly taskId: string; readonly suggestionId: string; readonly suggestion: OrderSuggestion }
  /** What came of the owner's decision on an action: carried out, or not and why. */
  | { readonly type: "ActionSettled"; readonly actionId: string; readonly performed: boolean; readonly detail: string };

/** A message from the factory, checked: anything else is refused. */
export function parseToAssistant(message: unknown): ToAssistant | undefined {
  if (typeof message !== "object" || message === null) return undefined;
  const { type, taskId, text, actionId, approved } = message as Record<string, unknown>;
  if (type === "DecideAction") {
    if (typeof actionId !== "string" || actionId === "" || typeof approved !== "boolean") return undefined;
    return { type, actionId, approved };
  }
  if (type !== "StartTask" || typeof taskId !== "string" || taskId === "" || typeof text !== "string") return undefined;
  return { type, taskId, text };
}
