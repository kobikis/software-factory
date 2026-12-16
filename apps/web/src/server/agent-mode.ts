import {
  latestOwnerSettings,
  sandboxImageOverrideText,
  sandboxImageProblem,
  type AgentMode,
  type AgentModeSource,
  type CarriedSettings,
  type RunningAgentMode,
} from "@software-factory/foreman";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

type Env = Readonly<Record<string, string | undefined>>;

/** The Settings the agent mode is made of. The sandbox image is none: the factory picks it per Run (ADR-0018). */
export const AGENT_SETTINGS = ["agentMode"] as const;

/** How the factory runs its agents from this start on, and why. */
export interface AgentModeAtStart extends RunningAgentMode {
  /** Started with `next dev` (make dev, make demo*, make real), which never takes the saved agent mode. */
  readonly devRun: boolean;
  /** What to set in the server's env so everything that reads it (the tracker, data folders, Supervisor, owner login) follows. */
  readonly env: Readonly<Record<string, string>>;
}

/**
 * The agent mode the factory starts in (README "Agents"): the env file's
 * FACTORY_AGENT_RUNNER wins; else the saved Settings; else pretend agents.
 * Under `next dev` the saved mode is never taken, so a saved "real" can't
 * make a dev run spend money. FACTORY_SANDBOX_IMAGE, set in the env file
 * only, is the image every Run then uses instead of the ones the factory
 * builds; a name Docker wouldn't take is ignored.
 */
export function agentModeAtStart({ env, saved }: { env: Env; saved: CarriedSettings }): AgentModeAtStart {
  const devRun = env.NODE_ENV === "development";
  const envRunner = env.FACTORY_AGENT_RUNNER?.trim();
  const envImage = env.FACTORY_SANDBOX_IMAGE?.trim();
  const savedMode = saved.change.agentMode === "real" || saved.change.agentMode === "pretend" ? saved.change.agentMode : undefined;

  const [mode, modeSource]: [AgentMode, AgentModeSource] = envRunner
    ? [envRunner === "sandcastle" ? "real" : "pretend", "env"]
    : devRun
      ? ["pretend", "dev"]
      : savedMode !== undefined
        ? [savedMode, "settings"]
        : ["pretend", "default"];
  const imageOverride = envImage && sandboxImageProblem(envImage) === undefined ? envImage : undefined;

  return {
    mode,
    sources: { mode: modeSource },
    ...(imageOverride !== undefined && { imageOverride }),
    devRun,
    env: modeSource !== "env" && mode === "real" ? { FACTORY_AGENT_RUNNER: "sandcastle" } : {},
  };
}

// What this process started with, on globalThis like the Foreman, so dev-mode module reloads keep it.
const holder = globalThis as typeof globalThis & { __softwareFactoryAgentMode?: { readonly atStart: AgentModeAtStart; readonly saved: CarriedSettings } };

const MODE_WORDS: Record<AgentMode, string> = { pretend: "pretend agents", real: "real agents (Claude Code in Docker)" };
const SOURCE_WORDS: Record<AgentModeSource, string> = { env: "the env file", settings: "Settings", default: "the default", dev: "next dev, which always uses pretend agents" };

/**
 * Settles the agent mode once, before anything reads the env: the saved
 * Settings from the data folder's checkpoints, under the env file's value.
 * Sets FACTORY_AGENT_RUNNER in `env` (the process's) to match, so every part
 * of the server that reads it follows.
 */
export async function startAgentMode(env: Record<string, string | undefined>, dataDir: string): Promise<AgentModeAtStart> {
  const saved = await readSavedAgentSettings(dataDir);
  const atStart = agentModeAtStart({ env, saved });
  Object.assign(env, atStart.env);
  holder.__softwareFactoryAgentMode = { atStart, saved };
  console.log(`software-factory: ${MODE_WORDS[atStart.mode]} (from ${SOURCE_WORDS[atStart.sources.mode]}), ${startImageWords(atStart, env)}`);
  return atStart;
}

/** What the start-up line says of the sandbox image: the one FACTORY_SANDBOX_IMAGE forces, or that the factory builds its own. */
function startImageWords(atStart: AgentModeAtStart, env: Env): string {
  if (atStart.imageOverride !== undefined) return sandboxImageOverrideText(atStart.imageOverride);
  const ignored = env.FACTORY_SANDBOX_IMAGE?.trim();
  const note = ignored ? ` FACTORY_SANDBOX_IMAGE=${JSON.stringify(ignored)} is ignored: it isn't a Docker image name.` : "";
  return `${atStart.mode === "real" ? "in sandbox images the factory builds itself (its base image for every repo)." : "with no sandbox images."}${note}`;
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
 * The owner's latest agent mode across canned and real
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
