/**
 * The Supervisor's fixed questions and the Foreman's policy for acting on
 * the answers. The model only scores; everything here is plain factory code,
 * and nothing in a Target Repo can change it.
 */

/** The yes/no questions the Supervisor's model answers about a working Run, each as a probability. */
export const SUPERVISOR_CHECKS = [
  "meaningful_progress",
  "worker_stuck",
  "work_off_track",
  "instructions_drift",
  "needs_human",
] as const;

export type SupervisorCheck = (typeof SUPERVISOR_CHECKS)[number];

/** The checks the policy acts on, each with its own threshold in Settings. `meaningful_progress` is recorded only. */
export const ACTED_CHECKS = ["needs_human", "worker_stuck", "work_off_track", "instructions_drift"] as const;

export type ActedCheck = (typeof ACTED_CHECKS)[number];

/** The checks a steer, and then a stop, answers: the Run is stuck, off its Ticket, or ignoring the repo's agent instructions. */
export const STEERED_CHECKS = ["instructions_drift", "worker_stuck", "work_off_track"] as const satisfies readonly ActedCheck[];

/** What each question asks, as the model is told. */
export const CHECK_QUESTIONS: Readonly<Record<SupervisorCheck, string>> = {
  meaningful_progress: "Is the worker making meaningful progress on its Ticket?",
  worker_stuck: "Is the worker stuck: looping, repeating failed steps, or idle without progress?",
  work_off_track: "Is the worker's recent work off track: drifting away from what its Ticket asks?",
  instructions_drift: "Is the worker ignoring or contradicting the Target Repo's agent instructions (its CLAUDE.md or AGENTS.md)?",
  needs_human: "Does the worker need a decision only the owner can make before it can carry on well?",
};

/** One assessment's answer: a probability from 0 to 1 per check. */
export type SupervisorScores = Readonly<Record<SupervisorCheck, number>>;

/** What the Supervisor does about a Run after an assessment. */
export type SupervisorAction = "continue" | "steer" | "stop" | "ask";

/** The Supervisor's part of the Settings. */
export interface SupervisorSettings {
  /** Off: no Run is assessed. On by default. */
  readonly enabled: boolean;
  /** A check scored at or over its threshold calls for action. */
  readonly thresholds: Readonly<Record<ActedCheck, number>>;
  /** How long a steered Run has to get back under its thresholds before it is stopped. */
  readonly graceMinutes: number;
}

export const DEFAULT_SUPERVISOR_SETTINGS: SupervisorSettings = {
  enabled: true,
  thresholds: { needs_human: 0.8, worker_stuck: 0.8, work_off_track: 0.8, instructions_drift: 0.8 },
  graceMinutes: 5,
};

/** The model's answer as scores, or why it can't be used. Anything but the five probabilities is malformed. */
export function parseScores(text: string): { scores: SupervisorScores } | { error: string } {
  const json = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1] ?? /\{[\s\S]*\}/.exec(text)?.[0];
  if (json === undefined) return { error: "The Supervisor's answer had no JSON object of scores." };
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { error: "The Supervisor's answer wasn't valid JSON." };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { error: "The Supervisor's answer wasn't a JSON object of scores." };
  }
  const scores: Partial<Record<SupervisorCheck, number>> = {};
  for (const check of SUPERVISOR_CHECKS) {
    const value = (parsed as Record<string, unknown>)[check];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
      return { error: `The Supervisor's answer had no probability from 0 to 1 for ${check}.` };
    }
    scores[check] = value;
  }
  return { scores: scores as SupervisorScores };
}

/** Where the Run stands with the Supervisor, as far as the policy cares. */
export interface PolicyState {
  /** The Run has a Ticket, so a Question can be opened for it, and the Supervisor hasn't asked about this Run yet. */
  readonly canAsk: boolean;
  /** ISO-8601, when the Supervisor steered this Run, if it has. */
  readonly steeredAt?: string;
}

export interface Decision {
  readonly action: SupervisorAction;
  /** Why, in plain words built from the scores and thresholds. */
  readonly reason: string;
  /** The steered checks at or over their thresholds. */
  readonly flagged: readonly ActedCheck[];
}

/**
 * The safety-first policy: one action from the scores, in this order. A
 * need for the owner opens a Question. A Run stuck, off track or drifting from
 * its instructions is steered once; if it still is once the grace period
 * after the steer is over, it is stopped, which counts as a failed attempt.
 * Anything else continues.
 */
export function decide(scores: SupervisorScores, settings: SupervisorSettings, state: PolicyState, now: Date): Decision {
  const over = (check: ActedCheck) => scores[check] >= settings.thresholds[check];
  const flagged = STEERED_CHECKS.filter(over);
  const describe = (checks: readonly ActedCheck[]) =>
    checks.map((check) => `${check} ${scores[check].toFixed(2)} ≥ ${settings.thresholds[check].toFixed(2)}`).join(", ");
  if (over("needs_human") && state.canAsk) {
    return { action: "ask", reason: `It needs the owner (${describe(["needs_human"])}).`, flagged };
  }
  if (flagged.length === 0) {
    return { action: "continue", reason: "No check is over its threshold.", flagged };
  }
  if (state.steeredAt === undefined) {
    return { action: "steer", reason: `First time over threshold: ${describe(flagged)}.`, flagged };
  }
  const graceMs = settings.graceMinutes * 60_000;
  const since = now.getTime() - new Date(state.steeredAt).getTime();
  if (since >= graceMs) {
    return {
      action: "stop",
      reason: `Still over threshold ${Math.round(since / 60_000)} minutes after it was steered: ${describe(flagged)}.`,
      flagged,
    };
  }
  return { action: "continue", reason: `Over threshold (${describe(flagged)}), within the grace period after its steer.`, flagged };
}

/** What each steered check tells the agent. */
const GUIDANCE: Readonly<Record<(typeof STEERED_CHECKS)[number], string>> = {
  worker_stuck: "You seem to be stuck, repeating steps without progress. Step back, say what is blocking you, and try a different approach.",
  work_off_track: "Your recent work seems to drift away from what the Ticket asks. Return to the Ticket and leave anything else alone.",
  instructions_drift:
    "Your recent work seems to ignore the repository's agent instructions (its CLAUDE.md or AGENTS.md). Re-read them and follow them.",
};

/**
 * The short guidance a steered Run is resumed with. Code builds it from the
 * flagged checks and the Run's task; the model never writes it.
 */
export function steeringGuidance(flagged: readonly ActedCheck[], task: string): string {
  const lines = STEERED_CHECKS.filter((check) => flagged.includes(check)).map((check) => `- ${GUIDANCE[check]}`);
  return [
    "The factory's Supervisor interrupted your turn to steer you back on course:",
    ...lines,
    "",
    `Your task: ${task}`,
    "Carry on from where you were, on this task only. If you are genuinely blocked on something only the owner can decide, ask the owner.",
  ].join("\n");
}
