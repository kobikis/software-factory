import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SETTINGS, MODEL_ROLES, type ModelRole, type Settings } from "@software-factory/foreman";

type Env = Readonly<Record<string, string | undefined>>;

export interface FactoryModels {
  readonly models: Settings["models"];
  /** Where each one comes from, in words. */
  readonly from: Readonly<Record<ModelRole, "Settings" | "the env file" | "the default">>;
}

/**
 * The models the live factory's Runs use now: the owner's saved Settings,
 * else the env file's `FACTORY_MODEL_*`, else the defaults. The live
 * factory's checkpoint is only read, never set aside or written; one that is
 * there but can't be read is an error, since a guess would test the wrong model.
 */
export async function factoryModels(env: Env, home: string = homedir()): Promise<FactoryModels> {
  const saved = await savedModels(join(env.FACTORY_DATA_DIR?.trim() || join(home, ".local", "share", "software-factory", "state"), "foreman.json"));
  const chosen = MODEL_ROLES.map((role) => {
    const inSettings = saved[role];
    if (typeof inSettings === "string" && inSettings.trim() !== "") return { role, model: inSettings.trim(), from: "Settings" as const };
    const inEnv = env[`FACTORY_MODEL_${role.toUpperCase()}`]?.trim();
    return inEnv ? { role, model: inEnv, from: "the env file" as const } : { role, model: DEFAULT_SETTINGS.models[role], from: "the default" as const };
  });
  return {
    models: Object.fromEntries(chosen.map(({ role, model }) => [role, model])) as Settings["models"],
    from: Object.fromEntries(chosen.map(({ role, from }) => [role, from])) as FactoryModels["from"],
  };
}

/** The models the owner chose on the Settings screen, from the live factory's checkpoint. */
async function savedModels(path: string): Promise<Readonly<Record<string, unknown>>> {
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
    throw new Error(`The factory's Settings couldn't be read from ${path}, so the Implementer's model isn't known.`);
  }
  // With fakes in the live factory's world the file is `{checkpoint, fakeWorld}`.
  const checkpoint = (saved !== null && typeof saved === "object" && "checkpoint" in saved ? saved.checkpoint : saved) as { budget?: { ownerSettings?: { models?: object } } } | null | undefined;
  return { ...checkpoint?.budget?.ownerSettings?.models };
}
