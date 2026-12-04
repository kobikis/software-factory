import type { ModelRole, SettingsChange } from "@software-factory/foreman";

type Env = Readonly<Record<string, string | undefined>>;

const AMOUNTS = [
  ["FACTORY_RUN_BUDGET_USD", "runBudgetUsd"],
  ["FACTORY_ORDER_CAP_USD", "orderCapUsd"],
  ["FACTORY_MONTHLY_CEILING_USD", "monthlyCeilingUsd"],
] as const;

const MODELS: readonly (readonly [string, ModelRole])[] = [
  ["FACTORY_MODEL_PM", "pm"],
  ["FACTORY_MODEL_IMPLEMENTER", "implementer"],
  ["FACTORY_MODEL_REVIEWER", "reviewer"],
  ["FACTORY_MODEL_VERIFIER", "verifier"],
];

/**
 * The Settings the Foreman starts with, from the env file (see README). Unset
 * values keep the Foreman's defaults; invalid ones are reported and ignored.
 * The owner changes them later on the Settings screen.
 */
export function settingsFromEnv(env: Env): SettingsChange {
  const settings: { -readonly [K in keyof SettingsChange]: SettingsChange[K] } = {};
  for (const [name, key] of AMOUNTS) {
    const value = read(env, name, (number) => number > 0, "a positive dollar amount");
    if (value !== undefined) settings[key] = value;
  }
  const limit = read(env, "FACTORY_MAX_CONCURRENT_RUNS", (number) => Number.isInteger(number) && number > 0, "a positive whole number");
  if (limit !== undefined) settings.maxConcurrentRuns = limit;
  const perRepo = read(
    env,
    "FACTORY_MAX_OPEN_ORDERS_PER_REPO",
    (number) => Number.isInteger(number) && number > 0,
    "a positive whole number",
  );
  if (perRepo !== undefined) settings.maxOpenOrdersPerRepo = perRepo;
  const models: Partial<Record<ModelRole, string>> = {};
  for (const [name, role] of MODELS) {
    const model = env[name]?.trim();
    if (model) models[role] = model;
  }
  if (Object.keys(models).length > 0) settings.models = models;
  return settings;
}

function read(env: Env, name: string, valid: (value: number) => boolean, expected: string): number | undefined {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return undefined;
  const value = Number(raw);
  if (Number.isFinite(value) && valid(value)) return value;
  console.error(`Ignoring ${name}=${raw}: it must be ${expected}.`);
  return undefined;
}
