import { GitBrainStore } from "@software-factory/brain-git";
import { createForeman, systemClock, type AgentRunner, type BrainStore, type Foreman, type Repo } from "@software-factory/foreman";
import { CannedGrillingAgentRunner, createFakePorts, InMemoryBrainStore, InMemoryRepo } from "@software-factory/foreman/fakes";
import {
  localClones,
  sandcastleAgentRunnerFromEnv,
  sandcastleConfigFromEnv,
} from "@software-factory/agent-runner-sandcastle";
import { GitRepo } from "@software-factory/repo-git";
import { settingsFromEnv } from "./settings-from-env";

// Composition root: the one Foreman for this process, shared by every route.
// Kept on globalThis so dev-mode module reloads don't fork it.
// Every port except the clock, the agent runner, the repo and the Brain is
// still an in-memory fake. The agent runner is canned unless
// FACTORY_AGENT_RUNNER=sandcastle selects the real one (Claude Code in Docker),
// which comes with the real repo (git on the same host clones the Runs work in):
// the canned PM asks two grilling rounds, writes a canned spec and cuts canned
// Tickets, and each canned Ticket Run commits to an in-memory repo and finishes
// after a second. The Brain is a git repo at FACTORY_BRAIN_PATH, or in memory
// if that isn't set. The Settings start from the env file; the owner edits
// them on the Settings screen.
const holder = globalThis as typeof globalThis & {
  __softwareFactoryForeman?: Foreman;
  __softwareFactoryBrain?: BrainStore;
};

/** The Brain the Foreman commits to. The Brain browser reads it; only the Foreman writes it. */
export function getBrainStore(): BrainStore {
  const path = process.env.FACTORY_BRAIN_PATH?.trim();
  holder.__softwareFactoryBrain ??= path ? new GitBrainStore({ path }) : new InMemoryBrainStore();
  return holder.__softwareFactoryBrain;
}

function agentRunnerAndRepo(): { agentRunner: AgentRunner; repo: Repo } {
  if (process.env.FACTORY_AGENT_RUNNER === "sandcastle") {
    return {
      agentRunner: sandcastleAgentRunnerFromEnv(process.env),
      repo: new GitRepo({ repoDir: localClones(sandcastleConfigFromEnv(process.env).reposDir) }),
    };
  }
  const repo = new InMemoryRepo();
  return { agentRunner: new CannedGrillingAgentRunner({ repo }), repo };
}

export function getForeman(): Foreman {
  holder.__softwareFactoryForeman ??= createForeman(
    {
      ...createFakePorts(),
      ...agentRunnerAndRepo(),
      brainStore: getBrainStore(),
      clock: systemClock,
    },
    { settings: settingsFromEnv(process.env) },
  );
  return holder.__softwareFactoryForeman;
}
