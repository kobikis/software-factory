/**
 * The Assistant's Claude model and per-Task budget, as its process reads
 * them from its env (ASSISTANT_MODEL, ASSISTANT_TASK_BUDGET_USD). The
 * Connections page accepts only these models and budgets too; the factory
 * keeps the same list in packages/foreman/src/assistant-models.ts, with a
 * test keeping the two in step.
 *
 * This file imports nothing, so both sides can share it without either
 * reaching into the other (ADR-0004).
 */

export const ASSISTANT_MODEL_IDS = ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"] as const;

export type AssistantModelName = (typeof ASSISTANT_MODEL_IDS)[number];

export const DEFAULT_ASSISTANT_MODEL: AssistantModelName = "claude-sonnet-5-5";

/** In US dollars and whole cents: each Task stops at this estimated Cost. */
export const TASK_BUDGET_BOUNDS_USD = { min: 0.05, max: 20, default: 1 } as const;

export function isAssistantModelName(value: unknown): value is AssistantModelName {
  return (ASSISTANT_MODEL_IDS as readonly unknown[]).includes(value);
}

export function isTaskBudgetUsd(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= TASK_BUDGET_BOUNDS_USD.min &&
    value <= TASK_BUDGET_BOUNDS_USD.max &&
    Math.abs(value * 100 - Math.round(value * 100)) <= 1e-9
  );
}

/**
 * The model and budget the Assistant runs with. Only a listed model and a
 * budget in range count; anything else falls back to the default, and
 * `problems` says why (naming the variable, never its value) for the log.
 */
export function assistantSettingsFromEnv(env: Readonly<Record<string, string | undefined>>): {
  model: AssistantModelName;
  taskBudgetUsd: number;
  problems: string[];
} {
  const problems: string[] = [];
  const modelValue = env.ASSISTANT_MODEL?.trim() || undefined;
  let model = DEFAULT_ASSISTANT_MODEL;
  if (isAssistantModelName(modelValue)) model = modelValue;
  else if (modelValue !== undefined) {
    problems.push(`ASSISTANT_MODEL isn't one of ${ASSISTANT_MODEL_IDS.join(", ")}, so the Assistant runs on ${DEFAULT_ASSISTANT_MODEL}.`);
  }
  const budgetValue = env.ASSISTANT_TASK_BUDGET_USD?.trim() || undefined;
  let taskBudgetUsd: number = TASK_BUDGET_BOUNDS_USD.default;
  const budget = budgetValue === undefined ? undefined : Number(budgetValue);
  if (isTaskBudgetUsd(budget)) taskBudgetUsd = budget;
  else if (budgetValue !== undefined) {
    problems.push(
      `ASSISTANT_TASK_BUDGET_USD isn't dollars and cents from ${TASK_BUDGET_BOUNDS_USD.min} to ${TASK_BUDGET_BOUNDS_USD.max}, so each Task stops at $${TASK_BUDGET_BOUNDS_USD.default}.`,
    );
  }
  return { model, taskBudgetUsd, problems };
}
