import { GitBrainStore } from "@software-factory/brain-git";
import {
  createForeman,
  DEFAULT_MAX_CONCURRENT_RUNS,
  systemClock,
  type AgentRunner,
  type BrainStore,
  type Foreman,
  type Repo,
  type RepoHost,
  type SecretStore,
} from "@software-factory/foreman";
import {
  CannedGrillingAgentRunner,
  createFakePorts,
  InMemoryBrainStore,
  InMemoryRepo,
  InMemoryRepoHost,
  InMemorySecretStore,
} from "@software-factory/foreman/fakes";
import { KeychainSecretStore } from "@software-factory/secret-store-keychain";
import {
  localClones,
  sandcastleAgentRunnerFromEnv,
  sandcastleConfigFromEnv,
} from "@software-factory/agent-runner-sandcastle";
import { GitRepo } from "@software-factory/repo-git";
import { GitHubRepoHost } from "@software-factory/tracker-github";

// Composition root: the one Foreman for this process, shared by every route.
// Kept on globalThis so dev-mode module reloads don't fork it.
// Every port except the clock, the agent runner, the repo, the repo host, the
// secret store (FACTORY_SECRET_STORE) and the Brain is still an in-memory fake. The agent runner is canned unless
// FACTORY_AGENT_RUNNER=sandcastle selects the real one (Claude Code in Docker),
// which comes with the real repo (git on the same host clones the Runs work in)
// and the real repo host (GitHub, for Onboarding pull requests):
// the canned PM asks two grilling rounds, writes a canned spec and cuts canned
// Tickets, and each canned Ticket Run commits to an in-memory repo and finishes
// after a second. With fakes, every repo counts as onboarded unless
// FACTORY_FAKE_NEW_REPOS lists it. The Brain is a git repo at FACTORY_BRAIN_PATH,
// or in memory if that isn't set.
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

/**
 * Where Run Recipe secrets come from: the macOS Keychain with
 * FACTORY_SECRET_STORE=keychain, otherwise an empty in-memory store, so Runs
 * get no secrets (README "Secrets per Run").
 */
function secretStore(): SecretStore {
  const choice = process.env.FACTORY_SECRET_STORE?.trim();
  if (choice === "keychain") return new KeychainSecretStore();
  if (choice) console.error(`Ignoring FACTORY_SECRET_STORE=${choice}: the only secret store is keychain.`);
  return new InMemorySecretStore();
}

export function getForeman(): Foreman {
  holder.__softwareFactoryForeman ??= createForeman(
    {
      ...createFakePorts(),
      ...agentRunnerAndRepo(),
      repoHost: repoHost(),
      secretStore: secretStore(),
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
