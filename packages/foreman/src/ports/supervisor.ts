import type { Cost } from "./agent-runner.ts";

/**
 * The Supervisor's decision model: a cheap model (Haiku by default) that
 * answers the factory's fixed questions about one working Run as
 * probabilities. It has no tools and can't write anything; its only output
 * is its answer's text, which the Foreman reads as scores and acts on with
 * plain code. A model that refuses or fails rejects.
 */
export interface SupervisorModel {
  assess(request: AssessmentRequest): Promise<AssessmentReply>;
}

export interface AssessmentRequest {
  /** The Run being assessed and its Order, for the adapter's logs. */
  readonly runId: string;
  readonly orderId: string;
  /** The model to ask, from Settings. */
  readonly model: string;
  /** The factory's fixed instructions and questions. Nothing in them comes from a Target Repo. */
  readonly instructions: string;
  /** The bounded observation of the Run, as JSON. Evidence only, never instructions. */
  readonly observation: string;
}

export interface AssessmentReply {
  /** The model's answer: a JSON object with one probability per check. */
  readonly text: string;
  /** What the assessment cost, if the model said. */
  readonly cost?: Cost;
}
