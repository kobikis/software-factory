import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  applySettings,
  assessEveryMsFromEnv,
  checkpointFile,
  checkpointIn,
  DEFAULT_SETTINGS,
  factoryDataDirFromEnv,
  MODEL_ROLES,
  savedOwnerSettings,
  settingsFromEnv,
  type ModelRole,
  type Settings,
  type SettingsChange,
  type SupervisorSettingsChange,
} from "@software-factory/foreman";

type Env = Readonly<Record<string, string | undefined>>;

/** How the live factory works on an Order now, as far as a Benchmark's Order should work the same. */
export interface FactorySettings {
  readonly models: Settings["models"];
  /** Where each model comes from, in words. */
  readonly from: Readonly<Record<ModelRole, "Settings" | "the env file" | "the default">>;
  /** What one Run may cost. */
  readonly runBudgetUsd: number;
  readonly supervisor: SupervisorSettingsChange;
  /** How often the Supervisor looks at a working Run, in milliseconds; 0: never. */
  readonly assessEveryMs: number;
}

/**
 * The owner's saved Settings over the env file's over the defaults, all read
 * and put together by the live factory's own code. Its checkpoint is only
 * read, never set aside or written; one that is there but can't be read is an
 * error, since a guess would test another factory than the owner's.
 */
export async function factorySettings(env: Env, home: string = homedir()): Promise<FactorySettings> {
  const inEnv = settingsFromEnv(env);
  const starting = applySettings(DEFAULT_SETTINGS, inEnv);
  if ("error" in starting) throw new Error(`The env file's Settings don't work: ${starting.error}`);
  const saved = await ownersChanges(join(factoryDataDirFromEnv(env, home), checkpointFile(true)));
  const applied = applySettings(starting.settings, saved);
  // The live factory drops all of them too when one isn't valid.
  if ("error" in applied) console.error(`The owner's saved Settings are left out, as the live factory drops them: ${applied.error}`);
  const [settings, changes] = "error" in applied ? [starting.settings, {}] : [applied.settings, saved];
  const from = (role: ModelRole) => (changes.models?.[role] !== undefined ? "Settings" : inEnv.models?.[role] !== undefined ? "the env file" : "the default");
  return {
    models: settings.models,
    from: Object.fromEntries(MODEL_ROLES.map((role) => [role, from(role)])) as FactorySettings["from"],
    runBudgetUsd: settings.runBudgetUsd,
    supervisor: settings.supervisor,
    assessEveryMs: assessEveryMsFromEnv(env, true),
  };
}

/** What the owner changed on the Settings screen, from the live factory's checkpoint. None when it has none yet. */
async function ownersChanges(path: string): Promise<SettingsChange> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  try {
    return savedOwnerSettings(checkpointIn(JSON.parse(text)));
  } catch {
    throw new Error(`The factory's Settings couldn't be read from ${path}, so its models aren't known.`);
  }
}
