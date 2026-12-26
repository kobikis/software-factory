import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SETTINGS, MODEL_ROLES, type ModelRole, type Settings, type SupervisorSettingsChange } from "@software-factory/foreman";

type Env = Readonly<Record<string, string | undefined>>;

/** How the live factory works on an Order now, as far as a Benchmark's Order should work the same. */
export interface FactorySettings {
  readonly models: Settings["models"];
  /** Where each model comes from, in words. */
  readonly from: Readonly<Record<ModelRole, "Settings" | "the env file" | "the default">>;
  /** What one Run may cost. */
  readonly runBudgetUsd: number;
  /** What the owner changed about the Supervisor. None: nothing. */
  readonly supervisor?: SupervisorSettingsChange;
  /** How often the Supervisor looks at a working Run, in milliseconds; 0: never. */
  readonly assessEveryMs: number;
}

/** As the live factory's own default with real agents. */
const ASSESS_EVERY_SECONDS = 180;

/**
 * The owner's saved Settings, else the env file's, else the defaults. The
 * live factory's checkpoint is only read, never set aside or written; one
 * that is there but can't be read is an error, since a guess would test
 * another factory than the owner's.
 */
export async function factorySettings(env: Env, home: string = homedir()): Promise<FactorySettings> {
  const saved = await savedSettings(join(env.FACTORY_DATA_DIR?.trim() || join(home, ".local", "share", "software-factory", "state"), "foreman.json"));
  const chosen = MODEL_ROLES.map((role) => {
    const inSettings = saved.models?.[role];
    if (typeof inSettings === "string" && inSettings.trim() !== "") return { role, model: inSettings.trim(), from: "Settings" as const };
    const inEnv = env[`FACTORY_MODEL_${role.toUpperCase()}`]?.trim();
    return inEnv ? { role, model: inEnv, from: "the env file" as const } : { role, model: DEFAULT_SETTINGS.models[role], from: "the default" as const };
  });
  const enabled = { on: true, off: false }[env.FACTORY_SUPERVISOR?.trim().toLowerCase() ?? ""];
  const supervisor = { ...(enabled !== undefined && { enabled }), ...saved.supervisor };
  const every = env.FACTORY_SUPERVISOR_EVERY_SECONDS?.trim();
  return {
    models: Object.fromEntries(chosen.map(({ role, model }) => [role, model])) as Settings["models"],
    from: Object.fromEntries(chosen.map(({ role, from }) => [role, from])) as FactorySettings["from"],
    runBudgetUsd: [saved.runBudgetUsd, Number(env.FACTORY_RUN_BUDGET_USD?.trim())].find(isAmount) ?? DEFAULT_SETTINGS.runBudgetUsd,
    ...(Object.keys(supervisor).length > 0 && { supervisor }),
    assessEveryMs: (every && Number.isFinite(Number(every)) && Number(every) >= 0 ? Number(every) : ASSESS_EVERY_SECONDS) * 1000,
  };
}

function isAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

interface SavedSettings {
  readonly models?: Readonly<Record<string, unknown>>;
  readonly runBudgetUsd?: unknown;
  readonly supervisor?: SupervisorSettingsChange;
}

/** What the owner changed on the Settings screen, from the live factory's checkpoint. */
async function savedSettings(path: string): Promise<SavedSettings> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  let saved: { checkpoint?: unknown } | null;
  try {
    saved = JSON.parse(text) as { checkpoint?: unknown } | null;
  } catch {
    throw new Error(`The factory's Settings couldn't be read from ${path}, so its models aren't known.`);
  }
  // With fakes in the live factory's world the file is `{checkpoint, fakeWorld}`.
  const checkpoint = (saved !== null && typeof saved === "object" && "checkpoint" in saved ? saved.checkpoint : saved) as { budget?: { ownerSettings?: SavedSettings } } | null | undefined;
  return checkpoint?.budget?.ownerSettings ?? {};
}
