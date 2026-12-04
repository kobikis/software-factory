import type { Cost } from "./agent-runner.ts";

/**
 * The Assistant, as the factory reaches it: a separate process in its own
 * trust zone (ADR-0004). The factory hands it the owner's Assistant Task and
 * hears back only the result and its Cost. The Assistant can't reach the
 * Foreman, the Brain, a Target Repo or a factory sandbox.
 */
export interface AssistantPort {
  /** Hands the Assistant a Task. It reports back through `onReport`, which resolves once the Foreman has handled the report. */
  startTask(request: AssistantTaskRequest, onReport: (report: AssistantReport) => Promise<void>): Promise<void>;
  /**
   * Asks the Assistant to check the owner's connectors: for the digest when
   * `digest` is set, and for anything urgent. It reports back once through `onReport`.
   */
  heartbeat(request: AssistantHeartbeatRequest, onReport: (report: AssistantHeartbeatReport) => Promise<void>): Promise<void>;
}

export interface AssistantHeartbeatRequest {
  readonly heartbeatId: string;
  /** ISO-8601: when the heartbeat is for. */
  readonly at: string;
  /** Whether this is the morning digest. */
  readonly digest: boolean;
  /** The owner's IANA time zone. */
  readonly timeZone: string;
}

/** What a heartbeat found: the digest when one was asked for, and urgent news, which is usually none. */
export type AssistantHeartbeatReport =
  | {
      readonly type: "HeartbeatReported";
      readonly heartbeatId: string;
      readonly digest?: string;
      readonly urgent: readonly string[];
    }
  | { readonly type: "HeartbeatFailed"; readonly heartbeatId: string; readonly reason: string };

export interface AssistantTaskRequest {
  /** Chosen by the Foreman, so it knows the Task before the Assistant answers. */
  readonly taskId: string;
  /** The owner's request, in their words. */
  readonly text: string;
}

export type AssistantReport = AssistantCostReport | AssistantAnswer | AssistantFailure;

/** What the Task has cost so far, in total. Reports are cumulative. */
export interface AssistantCostReport {
  readonly type: "CostReported";
  readonly taskId: string;
  readonly cost: Cost;
}

/** The Task is done; `result` is the Assistant's answer for the owner. */
export interface AssistantAnswer {
  readonly type: "Answered";
  readonly taskId: string;
  readonly result: string;
}

export interface AssistantFailure {
  readonly type: "Failed";
  readonly taskId: string;
  readonly reason: string;
}
