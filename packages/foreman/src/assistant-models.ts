/**
 * The Claude models the Assistant may run on, and its per-Task budget
 * (README "Connections", `ASSISTANT_MODEL` and `ASSISTANT_TASK_BUDGET_USD`).
 * The Assistant's process keeps the same ids and bounds in
 * packages/assistant/src/assistant-settings.ts, which can't import the
 * factory (ADR-0004); a test there keeps the two in step.
 */
export const ASSISTANT_MODELS = [
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5", note: "Balanced: good answers at a moderate cost" },
  { id: "claude-opus-5-5", label: "Opus 5.5", note: "Most capable, but slower and the most expensive" },
  { id: "claude-haiku-5-5", label: "Haiku 5.5", note: "Fastest and cheapest, for quick lookups" },
] as const;

export type AssistantModelId = (typeof ASSISTANT_MODELS)[number]["id"];

export const ASSISTANT_MODEL_IDS: readonly AssistantModelId[] = ASSISTANT_MODELS.map((model) => model.id);

export const DEFAULT_ASSISTANT_MODEL: AssistantModelId = "claude-sonnet-5-5";

/** The Task budget's bounds and default, in US dollars: each Task stops at this estimated Cost. */
export const TASK_BUDGET_USD = { min: 0.05, max: 20, default: 1 } as const;

/** The env-file variables that set the model, the budget and where the Assistant runs. Each one alone makes its own field read-only. */
export const ASSISTANT_SETTING_VARIABLES = ["ASSISTANT_MODEL", "ASSISTANT_TASK_BUDGET_USD", "ASSISTANT_ISOLATION"] as const;

export type AssistantSettingVariable = (typeof ASSISTANT_SETTING_VARIABLES)[number];

/**
 * Where the Assistant runs (ADR-0004, amendment): its locked-down Docker
 * container, whose only way out is the Assistant gateway, or a process on the
 * Mac. Set on the model card's "Run the Assistant in", or ASSISTANT_ISOLATION
 * in the env file. A process on the Mac unless chosen; with the container
 * chosen and Docker not running, the Assistant doesn't start, and never
 * falls back to a process. The Assistant's side reads the same word in
 * packages/assistant/src/factory/process-assistant.ts.
 */
export const ASSISTANT_ISOLATIONS = ["docker", "process"] as const;

export type AssistantIsolationChoice = (typeof ASSISTANT_ISOLATIONS)[number];

export const DEFAULT_ASSISTANT_ISOLATION: AssistantIsolationChoice = "process";

/** Each choice as the card names it. */
export const ASSISTANT_ISOLATION_LABELS: Readonly<Record<AssistantIsolationChoice, string>> = {
  docker: "Docker container (recommended)",
  process: "A process on this Mac",
};

export function isAssistantIsolation(value: unknown): value is AssistantIsolationChoice {
  return (ASSISTANT_ISOLATIONS as readonly unknown[]).includes(value);
}

/** Why `value` can't be where the Assistant runs, if it can't. The words never repeat it. */
export function assistantIsolationProblem(value: unknown): string | undefined {
  return isAssistantIsolation(value) ? undefined : "The Assistant runs in docker (its Docker container) or process (a process on this Mac).";
}

export function isAssistantModelId(value: unknown): value is AssistantModelId {
  return (ASSISTANT_MODEL_IDS as readonly unknown[]).includes(value);
}

/** Why `value` can't be the Assistant's model, if it can't: only a listed id. The words never repeat it. */
export function assistantModelProblem(value: unknown): string | undefined {
  if (isAssistantModelId(value)) return undefined;
  return `The Assistant's model is ${ASSISTANT_MODEL_IDS.slice(0, -1).join(", ")} or ${ASSISTANT_MODEL_IDS.at(-1)}.`;
}

const NOT_A_NUMBER = "The Task budget is a number of dollars, like 1 or 2.50.";

/** A Task budget from a form or a request: dollars and whole cents, from 0.05 to 20. */
export function parseTaskBudget(value: unknown): { readonly ok: true; readonly usd: number } | { readonly ok: false; readonly error: string } {
  let usd: number;
  if (typeof value === "number") usd = value;
  else if (typeof value === "string" && /^\s*\d+(\.\d+)?\s*$/.test(value)) usd = Number(value);
  else return { ok: false, error: NOT_A_NUMBER };
  if (!Number.isFinite(usd)) return { ok: false, error: NOT_A_NUMBER };
  if (usd < TASK_BUDGET_USD.min || usd > TASK_BUDGET_USD.max) {
    return { ok: false, error: `The Task budget is from ${dollars(TASK_BUDGET_USD.min)} to ${dollars(TASK_BUDGET_USD.max)}.` };
  }
  if (Math.abs(usd * 100 - Math.round(usd * 100)) > 1e-9) return { ok: false, error: "The Task budget is in whole cents, like 1 or 2.50." };
  return { ok: true, usd };
}

/** A model's name, e.g. "Sonnet 5.5". */
export function assistantModelLabel(id: AssistantModelId): string {
  return ASSISTANT_MODELS.find((model) => model.id === id)!.label;
}

/** The model and budget in use, e.g. "Sonnet 5.5 · up to $1 a Task". */
export function assistantModelWords(model: AssistantModelId, taskBudgetUsd: number): string {
  return `${assistantModelLabel(model)} · up to ${dollars(taskBudgetUsd)} a Task`;
}

/** "$1", "$2.50", "$0.05". */
function dollars(usd: number): string {
  return Number.isInteger(usd) ? `$${usd}` : `$${usd.toFixed(2)}`;
}
