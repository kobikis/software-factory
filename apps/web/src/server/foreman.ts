import { assistantDataDirFromEnv, ProcessAssistant } from "@software-factory/assistant";
import { GitBrainStore } from "@software-factory/brain-git";
import {
  createForeman,
  FileStateStore,
  SqliteEventLog,
  defaultAssistantHeartbeat,
  defaultCodingHours,
  hostTimeZone,
  systemClock,
  type AgentRunner,
  type BrainStore,
  type Foreman,
  type ForemanOptions,
  type Repo,
  type RepoHost,
  type SecretStore,
  type SettingsChange,
  type SupervisorModel,
  type SupervisorOptions,
  type Tracker,
} from "@software-factory/foreman";
import {
  CannedAgentRunner,
  CannedSupervisor,
  createFakePorts,
  InMemoryBrainStore,
  InMemoryEvidenceStore,
  InMemoryRepo,
  InMemoryRepoHost,
  InMemorySecretStore,
  withFakeWorld,
  type SavableFake,
} from "@software-factory/foreman/fakes";
import { KeychainSecretStore } from "@software-factory/secret-store-keychain";
import {
  DirectoryEvidenceStore,
  evidenceStoreFromEnv,
  localClones,
  sandcastleAgentRunnerFromEnv,
  sandcastleConfigFromEnv,
} from "@software-factory/agent-runner-sandcastle";
import { GitLocalRepos, GitRepo } from "@software-factory/repo-git";
import { agentSdkSupervisorFromEnv } from "@software-factory/supervisor-agent-sdk";
import { GitHubRepoDocs, GitHubRepoHost, GitHubTracker } from "@software-factory/tracker-github";
import { settingsFromEnv } from "./settings-from-env";
import { brainMcpToken } from "./brain-mcp-token";
import { factoryDataDirFromEnv } from "./data-dir";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

// Composition root: the one Foreman for this process, shared by every route.
// Kept on globalThis so dev-mode module reloads don't fork it.
// Every port except the clock, the agent runner, the tracker, the repo, the repo host, the
// secret store (FACTORY_SECRET_STORE) and the Brain is still an in-memory fake.
// With real agents (or FACTORY_TRACKER=github) each Order's spec and Tickets
// live in its Target Repo's GitHub Issues; the canned demo keeps them in memory. The agent runner is canned unless
// FACTORY_AGENT_RUNNER=sandcastle selects the real one (Claude Code in Docker),
// which comes with the real repo (git on the same host clones the Runs work in)
// and the real repo host (GitHub, for Onboarding pull requests):
// the canned PM asks two grilling rounds, writes a canned spec and cuts canned
// Tickets, and each canned Ticket Run commits to an in-memory repo and finishes
// after a second. With fakes, every repo counts as onboarded unless
// FACTORY_FAKE_NEW_REPOS lists it, and exists unless FACTORY_FAKE_MISSING_REPOS
// lists it. The Brain is a git repo at FACTORY_BRAIN_PATH, or in memory if that isn't set. With real agents, search reads each Target
// Repo's glossary and ADRs from GitHub through gh; with canned agents there are none.
// The Settings start from the env file; the owner edits them on the Settings screen.
// The Assistant is always a separate process (ADR-0004), started on the first
// Assistant Task, with its data in ASSISTANT_DATA_DIR: canned unless
// ASSISTANT_RUNTIME=agent-sdk, and never inside the Brain or the Target Repo clones.
const holder = globalThis as typeof globalThis & {
  __softwareFactoryForeman?: Foreman;
  __softwareFactoryBrain?: BrainStore;
  __softwareFactoryEvidence?: DirectoryEvidenceStore | InMemoryEvidenceStore;
};

/** The Brain the Foreman commits to. The Brain browser reads it; only the Foreman writes it. */
export function getBrainStore(): BrainStore {
  const path = process.env.FACTORY_BRAIN_PATH?.trim();
  holder.__softwareFactoryBrain ??= path ? new GitBrainStore({ path }) : new InMemoryBrainStore();
  return holder.__softwareFactoryBrain;
}

/**
 * Where Verifier Runs keep their evidence files, which the evidence route
 * serves: folders under FACTORY_EVIDENCE_DIR that the real runner mounts into
 * each Verifier's sandbox, or in memory, where the canned Verifier saves its files.
 */
export function getEvidenceStore(): DirectoryEvidenceStore | InMemoryEvidenceStore {
  holder.__softwareFactoryEvidence ??=
    process.env.FACTORY_AGENT_RUNNER === "sandcastle" ? evidenceStoreFromEnv(process.env) : new InMemoryEvidenceStore();
  return holder.__softwareFactoryEvidence;
}

function agentRunnerAndRepo(): { agentRunner: AgentRunner; repo: Repo; repoHost: RepoHost } {
  const evidence = getEvidenceStore();
  if (process.env.FACTORY_AGENT_RUNNER === "sandcastle") {
    const repoDir = localClones(sandcastleConfigFromEnv(process.env).reposDir);
    return {
      agentRunner: sandcastleAgentRunnerFromEnv(
        process.env,
        evidence instanceof DirectoryEvidenceStore ? evidence : undefined,
        // Runs waiting on the owner outlive a restart; their secrets don't.
        new FileStateStore({ path: join(factoryDataDirFromEnv(process.env), "runner.json") }),
        brainMcpToken(),
      ),
      repo: new GitRepo({ repoDir }),
      repoHost: new GitHubRepoHost({ repoDir }),
    };
  }
  const repo = new InMemoryRepo();
  return {
    agentRunner: new CannedAgentRunner({
      repo,
      ...(evidence instanceof InMemoryEvidenceStore && { evidenceStore: evidence }),
      // Canned Runs die with the server, so the ones started after a restart need names of their own.
      runIdPrefix: `run-${randomUUID().slice(0, 8)}`,
    }),
    repo,
    repoHost: fakeRepoHost(repo),
  };
}

/** Merging a pull request on the fake host moves the fake repo's main, as GitHub would. */
function fakeRepoHost(repo: InMemoryRepo): RepoHost {
  const host = new InMemoryRepoHost({ repo });
  // Comma-separated owner/name repos the fake world treats as never onboarded, so Onboarding can be tried without GitHub.
  for (const newRepo of (process.env.FACTORY_FAKE_NEW_REPOS ?? "").split(",").map((name) => name.trim())) {
    if (newRepo !== "") host.setFiles(newRepo, []);
  }
  // Comma-separated owner/name repos (or `owner/prefix*`) the fake world treats as not on GitHub until the owner says Create.
  for (const missing of (process.env.FACTORY_FAKE_MISSING_REPOS ?? "").split(",").map((name) => name.trim())) {
    if (missing !== "") host.removeRepo(missing);
  }
  return host;
}

/**
 * The Supervisor's decision model: Claude (Haiku by default, the supervisor
 * model in Settings) on the factory's subscription with real agents, the
 * canned Supervisor with canned ones, which steers one Run in each Order.
 */
function supervisor(): SupervisorModel {
  if (process.env.FACTORY_AGENT_RUNNER === "sandcastle") return agentSdkSupervisorFromEnv(process.env, factoryDataDirFromEnv(process.env));
  return new CannedSupervisor();
}

/**
 * How often the Supervisor assesses a working Run: every
 * FACTORY_SUPERVISOR_EVERY_SECONDS (0 for never). By default every 3 minutes
 * with real agents, and every 0.4 seconds with canned ones, whose Ticket Runs
 * last a second.
 */
function supervisorOptions(): SupervisorOptions {
  const raw = process.env.FACTORY_SUPERVISOR_EVERY_SECONDS?.trim();
  const fallback = process.env.FACTORY_AGENT_RUNNER === "sandcastle" ? 180 : 0.4;
  const seconds = raw ? Number(raw) : fallback;
  if (!Number.isFinite(seconds) || seconds < 0) {
    console.error(`Ignoring FACTORY_SUPERVISOR_EVERY_SECONDS=${raw}: it must be a number of seconds, or 0 for never.`);
    return { assessEveryMs: fallback * 1000 };
  }
  return { assessEveryMs: seconds * 1000 };
}

function assistant(): ProcessAssistant {
  return new ProcessAssistant({
    dataDir: assistantDataDirFromEnv(process.env),
    forbiddenDirs: [
      sandcastleConfigFromEnv(process.env).reposDir,
      ...(process.env.FACTORY_BRAIN_PATH?.trim() ? [process.env.FACTORY_BRAIN_PATH.trim()] : []),
      factoryDataDirFromEnv(process.env),
    ],
    env: process.env,
  });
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

/**
 * The Assistant's heartbeat: every FACTORY_ASSISTANT_HEARTBEAT_MINUTES (30 by
 * default, 0 for none), with the digest at 08:00 on weekdays in the host's time zone.
 */
function assistantHeartbeat(): Pick<ForemanOptions, "assistantHeartbeat"> {
  const raw = process.env.FACTORY_ASSISTANT_HEARTBEAT_MINUTES?.trim();
  const minutes = raw ? Number(raw) : 30;
  if (!Number.isFinite(minutes) || minutes < 0) {
    console.error(`Ignoring FACTORY_ASSISTANT_HEARTBEAT_MINUTES=${raw}: it must be a number of minutes, or 0 for no heartbeat.`);
    return { assistantHeartbeat: defaultAssistantHeartbeat(hostTimeZone()) };
  }
  if (minutes === 0) return {};
  return { assistantHeartbeat: { ...defaultAssistantHeartbeat(hostTimeZone()), everyMinutes: minutes } };
}

/** The env file's Settings, over Coding Hours of weekdays 09:00–19:00 in the host's time zone. */
function startingSettings(): SettingsChange {
  const fromEnv = settingsFromEnv(process.env);
  return { ...fromEnv, codingHours: { ...defaultCodingHours(), ...fromEnv.codingHours } };
}

/**
 * Each Target Repo's GitHub Issues, through gh, with real agents or
 * FACTORY_TRACKER=github; the canned demo keeps the in-memory tracker.
 */
function githubTrackers(): ((targetRepo: string) => Tracker) | undefined {
  const choice = process.env.FACTORY_TRACKER?.trim();
  if (choice && choice !== "github" && choice !== "fake") console.error(`Ignoring FACTORY_TRACKER=${choice}: use github or fake.`);
  const github = choice === "github" || (choice !== "fake" && process.env.FACTORY_AGENT_RUNNER === "sandcastle");
  if (!github) return undefined;
  const trackers = new Map<string, Tracker>();
  return (targetRepo) => {
    if (!trackers.has(targetRepo)) trackers.set(targetRepo, new GitHubTracker({ repo: targetRepo }));
    return trackers.get(targetRepo)!;
  };
}

/**
 * The Foreman's checkpoint (ADR-0009): `foreman.json` in FACTORY_DATA_DIR,
 * never in the Brain or a Target Repo. The ports that are still fakes (the
 * tracker without GitHub; the repo and repo host with canned agents; the Brain without
 * FACTORY_BRAIN_PATH) are saved with it, so a restart finds the same world.
 * The real tracker is never saved: recovery reconciles with GitHub itself.
 * Canned agents keep theirs in `canned-foreman.json`, so a demo's Orders never
 * turn up when the real agents start.
 */
function stateStore(world: Readonly<Record<string, SavableFake>>) {
  const file = process.env.FACTORY_AGENT_RUNNER === "sandcastle" ? "foreman.json" : "canned-foreman.json";
  return withFakeWorld(new FileStateStore({ path: join(factoryDataDirFromEnv(process.env), file) }), world);
}

/**
 * The durable, append-only event log (ADR-0010): `events.sqlite` in
 * FACTORY_DATA_DIR (`canned-events.sqlite` with canned agents), slim rows
 * with each Run's activity. History only; recovery never reads it.
 */
function eventLog(): SqliteEventLog {
  const file = process.env.FACTORY_AGENT_RUNNER === "sandcastle" ? "events.sqlite" : "canned-events.sqlite";
  return new SqliteEventLog({ path: join(factoryDataDirFromEnv(process.env), file) });
}

export function getForeman(): Foreman {
  if (holder.__softwareFactoryForeman) return holder.__softwareFactoryForeman;
  const fakes = createFakePorts();
  const { agentRunner, repo, repoHost } = agentRunnerAndRepo();
  const brainStore = getBrainStore();
  const trackerFor = githubTrackers();
  const world: Record<string, SavableFake> = {};
  if (trackerFor === undefined) world.tracker = fakes.tracker;
  if (repo instanceof InMemoryRepo) world.repo = repo;
  if (repoHost instanceof InMemoryRepoHost) world.repoHost = repoHost;
  if (brainStore instanceof InMemoryBrainStore) world.brain = brainStore;
  holder.__softwareFactoryForeman = createForeman(
    {
      ...fakes,
      agentRunner,
      ...(trackerFor !== undefined && { trackerFor }),
      repo,
      repoHost,
      // A Target Repo typed as a folder path: only inside FACTORY_LOCAL_REPOS_ROOT; unset refuses every path.
      localRepos: new GitLocalRepos({ root: process.env.FACTORY_LOCAL_REPOS_ROOT, home: homedir() }),
      secretStore: secretStore(),
      ...(process.env.FACTORY_AGENT_RUNNER === "sandcastle" && { repoDocs: new GitHubRepoDocs() }),
      brainStore,
      evidenceStore: getEvidenceStore(),
      clock: systemClock,
      assistant: assistant(),
      stateStore: stateStore(world),
      eventLog: eventLog(),
      supervisor: supervisor(),
    },
    { settings: startingSettings(), ...assistantHeartbeat(), supervisor: supervisorOptions() },
  );
  return holder.__softwareFactoryForeman;
}
