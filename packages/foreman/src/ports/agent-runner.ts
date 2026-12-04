/**
 * Starts a Run: one agent working one Ticket (or one Order phase) in its own
 * isolated workspace. The Run reports back through `onEvent`.
 */
export interface AgentRunner {
  startRun(request: RunRequest, onEvent: (event: RunEvent) => void): Promise<RunHandle>;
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

export type RunEvent =
  | { readonly type: "RunFinished"; readonly runId: string }
  | { readonly type: "RunFailed"; readonly runId: string; readonly reason: string };
