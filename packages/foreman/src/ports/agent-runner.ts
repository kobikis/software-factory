/**
 * Starts Runs: one agent working one Ticket (or one Order phase) in its own
 * isolated workspace. A Run reports back through `onEvent`, which resolves
 * once the Foreman has handled the event.
 *
 * A Run that asks the owner something (`RunAsked`) stops working and waits,
 * for as long as it takes, until `resumeRun` continues the same agent session
 * with the owner's reply. The real runner keeps the captured session for that.
 */
export interface AgentRunner {
  startRun(request: RunRequest, onEvent: (event: RunEvent) => Promise<void>): Promise<RunHandle>;
  /** Continues a Run that is waiting on the owner, in its same agent session, with the owner's reply. */
  resumeRun(runId: string, reply: string): Promise<void>;
  /** Stops a Run, working or waiting. A stopped Run reports nothing more. */
  stopRun(runId: string): Promise<void>;
}

export interface RunRequest {
  /** The Role applied to the agent for this Run, e.g. "pm" or "backend". */
  readonly role: string;
  readonly prompt: string;
  readonly orderId: string;
  readonly ticketId?: string;
}

export interface RunHandle {
  readonly runId: string;
}

/** A question an agent asks the owner, with the answer it would pick itself. */
export interface AgentQuestion {
  readonly question: string;
  readonly recommendedAnswer?: string;
}

export type RunEvent =
  | {
      /** The Run asks the owner these questions, in order, and waits for one reply. */
      readonly type: "RunAsked";
      readonly runId: string;
      readonly questions: readonly AgentQuestion[];
      /** What the agent says before its questions. */
      readonly preamble?: string;
    }
  | {
      readonly type: "RunFinished";
      readonly runId: string;
      /** The agent's last words, if it has any for the owner. */
      readonly summary?: string;
    }
  | { readonly type: "RunFailed"; readonly runId: string; readonly reason: string };
