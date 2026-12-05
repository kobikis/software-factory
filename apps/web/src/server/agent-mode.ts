import {
  DEFAULT_SANDBOX_IMAGE,
  latestOwnerSettings,
  sandboxImageProblem,
  type AgentMode,
  type AgentModeSource,
  type CarriedSettings,
  type RunningAgentMode,
} from "@software-factory/foreman";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

type Env = Readonly<Record<string, string | undefined>>;

/** The Settings the agent mode is made of. */
export const AGENT_SETTINGS = ["agentMode", "sandboxImage"] as const;

/** How the factory runs its agents from this start on, and why. */
export interface AgentModeAtStart extends RunningAgentMode {
  /** Started with `next dev` (make dev, make demo*, make real), which never takes the saved agent mode. */
  readonly devRun: boolean;
  /** What to set in the server's env so everything that reads it (the tracker, data folders, Supervisor, owner login) follows. */
  readonly env: Readonly<Record<string, string>>;
}

/**
 * The agent mode the factory starts in (README "Agents"): the env file's
 * FACTORY_AGENT_RUNNER and FACTORY_SANDBOX_IMAGE win, each on its own; else
 * the saved Settings; else pretend agents on software-factory-sandbox. Under
 * `next dev` the saved mode is never taken, so a saved "real" can't make a
 * dev run spend money.
 */
export function agentModeAtStart({ env, saved }: { env: Env; saved: CarriedSettings }): AgentModeAtStart {
  const devRun = env.NODE_ENV === "development";
  const envRunner = env.FACTORY_AGENT_RUNNER?.trim();
  const envImage = env.FACTORY_SANDBOX_IMAGE?.trim();
  const savedMode = saved.change.agentMode === "real" || saved.change.agentMode === "pretend" ? saved.change.agentMode : undefined;
  const savedImage = sandboxImageProblem(saved.change.sandboxImage) === undefined ? saved.change.sandboxImage!.trim() : undefined;

  const [mode, modeSource]: [AgentMode, AgentModeSource] = envRunner
    ? [envRunner === "sandcastle" ? "real" : "pretend", "env"]
    : devRun
      ? ["pretend", "dev"]
      : savedMode !== undefined
        ? [savedMode, "settings"]
        : ["pretend", "default"];
  const [sandboxImage, imageSource]: [string, AgentModeAtStart["sources"]["sandboxImage"]] = envImage
    ? [envImage, "env"]
    : savedImage !== undefined
      ? [savedImage, "settings"]
      : [DEFAULT_SANDBOX_IMAGE, "default"];

  return {
    mode,
    sandboxImage,
    sources: { mode: modeSource, sandboxImage: imageSource },
    devRun,
    env: {
      ...(modeSource !== "env" && mode === "real" && { FACTORY_AGENT_RUNNER: "sandcastle" }),
      ...(imageSource !== "env" && { FACTORY_SANDBOX_IMAGE: sandboxImage }),
    },
  };
}

// What this process started with, on globalThis like the Foreman, so dev-mode module reloads keep it.
const holder = globalThis as typeof globalThis & { __softwareFactoryAgentMode?: { readonly atStart: AgentModeAtStart; readonly saved: CarriedSettings } };

const MODE_WORDS: Record<AgentMode, string> = { pretend: "pretend agents", real: "real agents (Claude Code in Docker)" };
const SOURCE_WORDS: Record<AgentModeSource, string> = { env: "the env file", settings: "Settings", default: "the default", dev: "next dev, which always uses pretend agents" };

/**
 * Settles the agent mode once, before anything reads the env: the saved
 * Settings from the data folder's checkpoints, under the env file's values.
 * Sets FACTORY_AGENT_RUNNER and FACTORY_SANDBOX_IMAGE in `env` (the
 * process's) to match, so every part of the server that reads them follows.
 */
export async function startAgentMode(env: Record<string, string | undefined>, dataDir: string): Promise<AgentModeAtStart> {
  const saved = await readSavedAgentSettings(dataDir);
  const atStart = agentModeAtStart({ env, saved });
  Object.assign(env, atStart.env);
  holder.__softwareFactoryAgentMode = { atStart, saved };
  console.log(
    `software-factory: ${MODE_WORDS[atStart.mode]} (from ${SOURCE_WORDS[atStart.sources.mode]}), sandbox image ${atStart.sandboxImage} (from ${SOURCE_WORDS[atStart.sources.sandboxImage]}).`,
  );
  return atStart;
}

/** The agent mode this process started with; from the env alone if the agent mode wasn't settled at start. */
export function runningAgentMode(): AgentModeAtStart {
  return holder.__softwareFactoryAgentMode?.atStart ?? agentModeAtStart({ env: process.env, saved: { change: {}, at: {} } });
}

/** The owner's latest agent Settings, found at start in either checkpoint, for the Foreman to take over its own when newer. */
export function carriedAgentSettings(): CarriedSettings | undefined {
  return holder.__softwareFactoryAgentMode?.saved;
}

/**
 * The owner's latest agent mode and sandbox image across canned and real
 * agents' checkpoints (`canned-foreman.json`, `foreman.json`) in the data
 * folder, which each keep their own Settings. Read only: a checkpoint that
 * can't be read is left for the Foreman to set aside.
 */
export async function readSavedAgentSettings(dataDir: string): Promise<CarriedSettings> {
  const checkpoints = await Promise.all(
    ["canned-foreman.json", "foreman.json"].map(async (file) => {
      try {
        const saved = JSON.parse(await readFile(join(dataDir, file), "utf8")) as unknown;
        // With fakes in the world (canned agents, the fake tracker…) the file is `{checkpoint, fakeWorld}`.
        const wrapped = typeof saved === "object" && saved !== null && "checkpoint" in saved;
        return wrapped ? (saved as { checkpoint: unknown }).checkpoint : saved;
      } catch {
        return undefined;
      }
    }),
  );
  return latestOwnerSettings(checkpoints, AGENT_SETTINGS);
}
