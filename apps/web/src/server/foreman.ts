import { GitBrainStore } from "@software-factory/brain-git";
import {
  createForeman,
  DEFAULT_MAX_CONCURRENT_RUNS,
  systemClock,
  type AgentRunner,
  type BrainStore,
  type Foreman,
  type RepoHost,
} from "@software-factory/foreman";
import {
  CannedGrillingAgentRunner,
  createFakePorts,
  InMemoryBrainStore,
  InMemoryRepoHost,
} from "@software-factory/foreman/fakes";
import { localClones, sandcastleAgentRunnerFromEnv, sandcastleConfigFromEnv } from "@software-factory/agent-runner-sandcastle";
import { GitHubRepoHost } from "@software-factory/tracker-github";

// Composition root: the one Foreman for this process, shared by every route.
// Kept on globalThis so dev-mode module reloads don't fork it.
// Every port except the clock, the agent runner, the repo host and the Brain is still an in-memory fake.
// The agent runner is canned unless FACTORY_AGENT_RUNNER=sandcastle selects the
// real one (Claude Code in Docker): the canned PM asks two grilling rounds,
// writes a canned spec and cuts canned Tickets, and each canned Ticket Run
// finishes after a second. The Brain is a git repo at FACTORY_BRAIN_PATH, or in
// memory if that isn't set. Real Runs push their branches and open pull requests
// on GitHub (the repo host), so the real runner comes with the real repo host;
// with fakes, every repo counts as onboarded unless FACTORY_FAKE_NEW_REPOS lists it.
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

function agentRunner(): AgentRunner {
  return process.env.FACTORY_AGENT_RUNNER === "sandcastle"
    ? sandcastleAgentRunnerFromEnv(process.env)
    : new CannedGrillingAgentRunner();
}

function repoHost(): RepoHost {
  if (process.env.FACTORY_AGENT_RUNNER === "sandcastle") {
    return new GitHubRepoHost({ repoDir: localClones(sandcastleConfigFromEnv(process.env).reposDir) });
  }
  const host = new InMemoryRepoHost();
  // Comma-separated owner/name repos the fake world treats as never onboarded, so Onboarding can be tried without GitHub.
  for (const repo of (process.env.FACTORY_FAKE_NEW_REPOS ?? "").split(",").map((name) => name.trim())) {
    if (repo !== "") host.setFiles(repo, []);
  }
  return host;
}

export function getForeman(): Foreman {
  holder.__softwareFactoryForeman ??= createForeman(
    {
      ...createFakePorts(),
      agentRunner: agentRunner(),
      repoHost: repoHost(),
      brainStore: getBrainStore(),
      clock: systemClock,
    },
    { maxConcurrentRuns: maxConcurrentRuns(process.env.FACTORY_MAX_CONCURRENT_RUNS) },
  );
  return holder.__softwareFactoryForeman;
}

/** FACTORY_MAX_CONCURRENT_RUNS: a positive whole number, or the default when unset or invalid. */
function maxConcurrentRuns(value: string | undefined): number {
  if (value === undefined || value.trim() === "") return DEFAULT_MAX_CONCURRENT_RUNS;
  const parsed = Number(value);
  if (Number.isInteger(parsed) && parsed > 0) return parsed;
  console.error(`Ignoring FACTORY_MAX_CONCURRENT_RUNS=${value}: it must be a positive whole number.`);
  return DEFAULT_MAX_CONCURRENT_RUNS;
}
