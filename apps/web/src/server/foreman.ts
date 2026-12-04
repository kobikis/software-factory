import { assistantDataDirFromEnv, ProcessAssistant } from "@software-factory/assistant";
import { GitBrainStore } from "@software-factory/brain-git";
import {
  createForeman,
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
} from "@software-factory/foreman";
import {
  CannedGrillingAgentRunner,
  createFakePorts,
  InMemoryBrainStore,
  InMemoryEvidenceStore,
  InMemoryRepo,
  InMemoryRepoHost,
  InMemorySecretStore,
} from "@software-factory/foreman/fakes";
import { KeychainSecretStore } from "@software-factory/secret-store-keychain";
import {
  DirectoryEvidenceStore,
  evidenceStoreFromEnv,
  localClones,
  sandcastleAgentRunnerFromEnv,
  sandcastleConfigFromEnv,
} from "@software-factory/agent-runner-sandcastle";
import { GitRepo } from "@software-factory/repo-git";
import { GitHubRepoDocs, GitHubRepoHost } from "@software-factory/tracker-github";
import { settingsFromEnv } from "./settings-from-env";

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
// or in memory if that isn't set. With real agents, search reads each Target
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
      ),
      repo: new GitRepo({ repoDir }),
      repoHost: new GitHubRepoHost({ repoDir }),
    };
  }
  const repo = new InMemoryRepo();
  return {
    agentRunner: new CannedGrillingAgentRunner({ repo, ...(evidence instanceof InMemoryEvidenceStore && { evidenceStore: evidence }) }),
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
  return host;
}

function assistant(): ProcessAssistant {
  return new ProcessAssistant({
    dataDir: assistantDataDirFromEnv(process.env),
    forbiddenDirs: [
      sandcastleConfigFromEnv(process.env).reposDir,
      ...(process.env.FACTORY_BRAIN_PATH?.trim() ? [process.env.FACTORY_BRAIN_PATH.trim()] : []),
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

export function getForeman(): Foreman {
  holder.__softwareFactoryForeman ??= createForeman(
    {
      ...createFakePorts(),
      ...agentRunnerAndRepo(),
      secretStore: secretStore(),
      ...(process.env.FACTORY_AGENT_RUNNER === "sandcastle" && { repoDocs: new GitHubRepoDocs() }),
      brainStore: getBrainStore(),
      evidenceStore: getEvidenceStore(),
      clock: systemClock,
      assistant: assistant(),
    },
    { settings: startingSettings(), ...assistantHeartbeat() },
  );
  return holder.__softwareFactoryForeman;
}
