import { homedir } from "node:os";
import { join } from "node:path";

/**
 * The factory's own data folder (FACTORY_DATA_DIR): the Foreman's checkpoint
 * and the agent runner's waiting Runs. Never inside the Brain or a Target Repo,
 * and out of the Assistant's reach (ADR-0004, ADR-0009).
 */
export function factoryDataDirFromEnv(env: Readonly<Record<string, string | undefined>>): string {
  return env.FACTORY_DATA_DIR?.trim() || join(homedir(), ".local", "share", "software-factory", "state");
}
