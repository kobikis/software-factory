import { WEEKDAYS, type CodingHours, type ModelRole, type SettingsChange, type Weekday } from "@software-factory/foreman";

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
  ["FACTORY_MODEL_SUPERVISOR", "supervisor"],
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
  const codingHours = readCodingHours(env.FACTORY_CODING_HOURS);
  if (codingHours !== undefined) settings.codingHours = codingHours;
  const supervisor = env.FACTORY_SUPERVISOR?.trim().toLowerCase();
  if (supervisor === "off" || supervisor === "on") settings.supervisor = { enabled: supervisor === "on" };
  else if (supervisor) console.error(`Ignoring FACTORY_SUPERVISOR=${env.FACTORY_SUPERVISOR}: it must be "on" or "off".`);
  return settings;
}

const CODING_HOURS = /^([a-z,-]+)\s+(\d\d:\d\d)-(\d\d:\d\d)$/;

/**
 * FACTORY_CODING_HOURS: "off", or days and times such as "mon-fri 09:00-19:00"
 * or "mon,wed,fri 10:00-16:00", in the host's time zone.
 */
function readCodingHours(raw: string | undefined): Partial<CodingHours> | undefined {
  const value = raw?.trim().toLowerCase();
  if (value === undefined || value === "") return undefined;
  if (value === "off") return { days: [] };
  const match = CODING_HOURS.exec(value);
  const days = match && daysOf(match[1]!);
  if (!match || !days || match[2]! >= match[3]!) {
    console.error(`Ignoring FACTORY_CODING_HOURS=${raw}: it must be "off" or like "mon-fri 09:00-19:00".`);
    return undefined;
  }
  return { days, start: match[2]!, end: match[3]! };
}

/** "mon-wed,sat" as days in week order, or undefined if it names a day that doesn't exist. */
function daysOf(list: string): Weekday[] | undefined {
  const days = new Set<Weekday>();
  for (const part of list.split(",")) {
    const [from, to = from] = part.split("-") as [string, string?];
    const first = WEEKDAYS.indexOf(from as Weekday);
    const last = WEEKDAYS.indexOf(to as Weekday);
    if (first < 0 || last < first) return undefined;
    for (const day of WEEKDAYS.slice(first, last + 1)) days.add(day);
  }
  return WEEKDAYS.filter((day) => days.has(day));
}

function read(env: Env, name: string, valid: (value: number) => boolean, expected: string): number | undefined {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return undefined;
  const value = Number(raw);
  if (Number.isFinite(value) && valid(value)) return value;
  console.error(`Ignoring ${name}=${raw}: it must be ${expected}.`);
  return undefined;
}
