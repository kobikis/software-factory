import {
  createForeman,
  DEFAULT_MAX_CONCURRENT_RUNS,
  systemClock,
  type AgentRunner,
  type Foreman,
  type Repo,
} from "@software-factory/foreman";
import { CannedGrillingAgentRunner, createFakePorts, InMemoryRepo } from "@software-factory/foreman/fakes";
import {
  localClones,
  sandcastleAgentRunnerFromEnv,
  sandcastleConfigFromEnv,
} from "@software-factory/agent-runner-sandcastle";
import { GitRepo } from "@software-factory/repo-git";

// Composition root: the one Foreman for this process, shared by every route.
// Kept on globalThis so dev-mode module reloads don't fork it.
// Every port except the clock, the agent runner and the repo is still an
// in-memory fake. The agent runner is canned unless FACTORY_AGENT_RUNNER=sandcastle
// selects the real one (Claude Code in Docker), which comes with the real repo
// (git on the same host clones the Runs work in): the canned PM asks two
// grilling rounds, writes a canned spec and cuts canned Tickets, and each
// canned Ticket Run commits to an in-memory repo and finishes after a second.
const holder = globalThis as typeof globalThis & { __softwareFactoryForeman?: Foreman };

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
