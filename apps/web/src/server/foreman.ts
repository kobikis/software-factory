import { assistantDataDirFromEnv, ProcessAssistant, type AssistantConnectorReason } from "@software-factory/assistant";
import { GitBrainStore } from "@software-factory/brain-git";
import {
  createForeman,
  sandboxImageProblem,
  FileStateStore,
  isLocalRepo,
  ONBOARDING_FILES,
  SqliteEventLog,
  defaultAssistantHeartbeat,
  defaultCodingHours,
  hostTimeZone,
  systemClock,
  type AgentRunner,
  type BrainStore,
  type ClaudeAccountRefusalKind,
  type Foreman,
  type ForemanOptions,
  type Repo,
  type RepoHost,
  type SecretStore,
  type SettingsChange,
  type SupervisorModel,
  type SupervisorOptions,
  type RepoDocs,
  type SandboxImages,
  type Tracker,
} from "@software-factory/foreman";
import {
  CANNED_REFUSALS,
  CANNED_OLD_FORM_DOCKERFILE,
  CANNED_REPO_DOCKERFILE,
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
  CLONE_LOCKS,
  DirectoryEvidenceStore,
  evidenceStoreFromEnv,
  localClones,
  sandboxImageOverrideFromEnv,
  sandcastleAgentRunnerFromEnv,
  sandcastleConfigFromEnv,
} from "@software-factory/agent-runner-sandcastle";
import { GitLocalRepos, GitRepo, LocalRepoDocs, LocalRepoHost } from "@software-factory/repo-git";
import { FileTracker } from "@software-factory/tracker-file";
import { GitHubRepoDocs, GitHubRepoHost, GitHubTracker } from "@software-factory/tracker-github";
import { settingsFromEnv } from "./settings-from-env";
import { skillSourceFromEnv } from "./skill-source";
import { brainMcpToken } from "./brain-mcp-token";
import { localOrGitHubRepoDocs, localOrGitHubRepoHost } from "./local-repos";
import { factoryDataDirFromEnv } from "./data-dir";
import { connectionEnv } from "./connection-env";
import type { AssistantRunning } from "./connections";
import { assistantLaunchEnv } from "./assistant-launch-env";
import { getConnectionSecrets } from "./connection-secrets";
import { mcpHostResolver } from "./mcp-connections";
import { sandboxImagesFromEnv } from "./sandbox-images";
import { mcpOAuthHttp } from "./mcp-oauth-http";
import { assistantContainersFromEnv } from "./assistant-containers";
import { realAgents } from "./factory-agents";
import { factoryClaudeAccountCheckFromEnv } from "./factory-claude-account-check";
import { carriedAgentSettings } from "./agent-mode";
import { drainExitFromEnv } from "./agent-mode-changes";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

// Composition root: the one Foreman for this process, shared by every route.
// Kept on globalThis so dev-mode module reloads don't fork it.
// Every port except the clock, the agent runner, the tracker, the repo, the repo host, the
// secret store (FACTORY_SECRET_STORE) and the Brain is still an in-memory fake.
// With real agents (or FACTORY_TRACKER=github) each Order's spec and Tickets
// live in its Target Repo's GitHub Issues; the canned demo keeps them in memory. The agent runner is canned unless
// FACTORY_AGENT_RUNNER=sandcastle selects the real one (Claude Code in Docker); the env file sets it, or
// the server does at start from the agent mode saved in Settings (`startAgentMode`, README "Agents"),
// which comes with the real repo (git on the same host clones the Runs work in)
// and the real repo host (GitHub, for Onboarding pull requests):
// the canned PM asks two grilling rounds, writes a canned spec and cuts canned
// Tickets, and each canned Ticket Run commits to an in-memory repo and finishes
// after a second. With fakes, every repo counts as onboarded unless
// FACTORY_FAKE_NEW_REPOS lists it, and exists unless FACTORY_FAKE_MISSING_REPOS
// lists it. The Brain is a git repo at FACTORY_BRAIN_PATH, or in memory if that isn't set. With real agents, search reads each Target
// Repo's glossary and ADRs from GitHub through gh; with canned agents there are none.
// A Local repo (`local/…`, a folder under FACTORY_LOCAL_REPOS_ROOT with no GitHub
// origin) always keeps its spec and Tickets as Markdown files in FACTORY_DATA_DIR;
// with real agents its clone, files and docs come from the folder's committed default branch.
// The Settings start from the env file; the owner edits them on the Settings screen.
// The Assistant is always a separate process (ADR-0004), started on the first
// Assistant Task, with its data in ASSISTANT_DATA_DIR: canned unless
// ASSISTANT_RUNTIME=agent-sdk, and never inside the Brain or the Target Repo clones.
const holder = globalThis as typeof globalThis & {
  __softwareFactoryForeman?: Foreman;
  __softwareFactoryBrain?: BrainStore;
  __softwareFactoryEvidence?: DirectoryEvidenceStore | InMemoryEvidenceStore;
  __softwareFactorySandboxImages?: SandboxImages;
  __softwareFactoryAssistant?: ProcessAssistant;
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

/**
 * The sandbox images the Foreman builds and Runs start in (ADR-0018): the
 * Target Repo page's build log link reads each image's last build log from them.
 */
export function getSandboxImages(): SandboxImages {
  holder.__softwareFactorySandboxImages ??= sandboxImagesFromEnv(process.env, factoryDataDirFromEnv(process.env));
  return holder.__softwareFactorySandboxImages;
}

/**
 * The owner's repo folders under FACTORY_LOCAL_REPOS_ROOT (unset refuses
 * every path). With real agents, the factory's clones of Local repos live
 * under FACTORY_REPOS_DIR at `local/<path>`; canned agents make none.
 */
function localRepos(): GitLocalRepos {
  return new GitLocalRepos({
    root: process.env.FACTORY_LOCAL_REPOS_ROOT,
    home: homedir(),
    ...(process.env.FACTORY_AGENT_RUNNER === "sandcastle" && { reposDir: sandcastleConfigFromEnv(process.env).reposDir }),
  });
}

function agentRunnerAndRepo(local: GitLocalRepos): { agentRunner: AgentRunner; supervisor: SupervisorModel; repo: Repo; repoHost: RepoHost; repoDocs?: RepoDocs } {
  const evidence = getEvidenceStore();
  if (process.env.FACTORY_AGENT_RUNNER === "sandcastle") {
    const localRepoClones = (targetRepo: string) => local.clone(targetRepo);
    const repoDir = localClones(sandcastleConfigFromEnv(process.env).reposDir, undefined, localRepoClones);
    // The coding agents and the Supervisor on the factory's Claude credential as the connection env has it when each
    // Run starts (the env file's, else the Claude for the factory card's), so a key saved there needs no restart.
    const { agentRunner, supervisor, notice } = realAgents({
      env: process.env,
      connectionEnv,
      dataDir: factoryDataDirFromEnv(process.env),
      runner: (claude) =>
        sandcastleAgentRunnerFromEnv(
          process.env,
          evidence instanceof DirectoryEvidenceStore ? evidence : undefined,
          // Runs waiting on the owner outlive a restart; their secrets don't.
          new FileStateStore({ path: join(factoryDataDirFromEnv(process.env), "runner.json") }),
          brainMcpToken(),
          localRepoClones,
          claude,
        ),
    });
    // Once at start: with no credential yet, or a setup on the subscription token, which keeps working.
    if (notice !== undefined) console.warn(notice);
    return {
      agentRunner,
      supervisor,
      // Deleting an Order's worktrees and branches waits for Runs making or removing theirs in the same clone.
      repo: new GitRepo({ repoDir, locks: CLONE_LOCKS }),
      repoHost: localOrGitHubRepoHost(new GitHubRepoHost({ repoDir }), new LocalRepoHost({ repoDir, localRepos: local })),
      repoDocs: localOrGitHubRepoDocs(new GitHubRepoDocs(), new LocalRepoDocs({ repoDir, localRepos: local })),
    };
  }
  const repo = new InMemoryRepo();
  return {
    supervisor: new CannedSupervisor(),
    agentRunner: new CannedAgentRunner({
      repo,
      ...(evidence instanceof InMemoryEvidenceStore && { evidenceStore: evidence }),
      // Canned Runs die with the server, so the ones started after a restart need names of their own.
      runIdPrefix: `run-${randomUUID().slice(0, 8)}`,
      refusals: cannedRefusals(process.env.FACTORY_FAKE_CLAUDE_REFUSALS),
    }),
    repo,
    repoHost: fakeRepoHost(repo, local),
  };
}

/**
 * FACTORY_FAKE_CLAUDE_REFUSALS: comma-separated `credit` or `credential`, one
 * per canned Run Claude's account refuses, the first Runs started; to try the
 * Claude account hold without spending anything. Anything else is ignored.
 */
function cannedRefusals(value: string | undefined): ClaudeAccountRefusalKind[] {
  return (value ?? "")
    .split(",")
    .map((kind) => kind.trim())
    .filter((kind): kind is ClaudeAccountRefusalKind => Object.hasOwn(CANNED_REFUSALS, kind));
}

/**
 * Merging a pull request on the fake host moves the fake repo's main, as GitHub would.
 * A Local repo's branches are "delivered" in memory, naming the owner's real folder;
 * nothing is pushed into it. FACTORY_FAKE_NEW_REPOS may list `local/…` names too.
 */
function fakeRepoHost(repo: InMemoryRepo, localRepos: GitLocalRepos): RepoHost {
  const host = new InMemoryRepoHost({ repo, localRepos });
  // Comma-separated owner/name repos the fake world treats as never onboarded, so Onboarding can be tried without GitHub.
  // A new Local repo keeps a Run Recipe on main: in memory, Done on its Delivered Onboarding merges nothing,
  // so the canned Verifier would otherwise never find how to boot the app.
  for (const newRepo of (process.env.FACTORY_FAKE_NEW_REPOS ?? "").split(",").map((name) => name.trim())) {
    if (newRepo !== "") host.setFiles(newRepo, isLocalRepo(newRepo) ? [ONBOARDING_FILES.runRecipe] : []);
  }
  // Comma-separated repos the fake world gives a short .sandcastle/Dockerfile on main, so a Repo image can be tried without Docker.
  for (const withToolchain of (process.env.FACTORY_FAKE_REPO_DOCKERFILES ?? "").split(",").map((name) => name.trim())) {
    if (withToolchain !== "") host.writeFile(withToolchain, ONBOARDING_FILES.sandboxImage, CANNED_REPO_DOCKERFILE);
  }
  // Comma-separated repos the fake world gives a .sandcastle/Dockerfile still in the old full-template form, which the factory refuses.
  for (const oldForm of (process.env.FACTORY_FAKE_OLD_FORM_DOCKERFILES ?? "").split(",").map((name) => name.trim())) {
    if (oldForm !== "") host.writeFile(oldForm, ONBOARDING_FILES.sandboxImage, CANNED_OLD_FORM_DOCKERFILE);
  }
  // Comma-separated owner/name repos (or `owner/prefix*`) the fake world treats as not on GitHub until the owner says Create.
  for (const missing of (process.env.FACTORY_FAKE_MISSING_REPOS ?? "").split(",").map((name) => name.trim())) {
    if (missing !== "") host.removeRepo(missing);
  }
  return host;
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

/**
 * Restarts the Assistant's process, which starts again with the connection
 * env as it is now: how a change on the Connections page reaches it. Then
 * asks it again whether it reads Gmail, Calendar and Drive, so the Google
 * card and the Assistant page show what the new process says.
 */
export async function restartAssistant(): Promise<void> {
  const foreman = getForeman();
  await holder.__softwareFactoryAssistant?.restart();
  await foreman.refreshAssistantConnectors();
}

/** What answers the owner in the running Assistant (on Claude, with its model and budget), as its process said: what the model card shows. */
export async function assistantRunning(): Promise<AssistantRunning | undefined> {
  return holder.__softwareFactoryAssistant?.running();
}

/** Where the Assistant last started (its Docker container or a process on this Mac), and in its container why it couldn't. */
export function assistantIsolation(): { readonly mode: "docker" | "process"; readonly problem?: string } | undefined {
  return holder.__softwareFactoryAssistant?.isolation();
}

/** Hears where the Assistant runs change, or its container's problem start or clear. */
export function onAssistantIsolationChanged(listener: () => void): void {
  holder.__softwareFactoryAssistant?.onIsolationChanged(listener);
}

/** Why the running Assistant says it isn't connected although it has Google access (its Assistant gateway is down), if it said so. */
export function assistantConnectorsReason(): AssistantConnectorReason | undefined {
  return holder.__softwareFactoryAssistant?.connectorsReason();
}

function assistant(): ProcessAssistant {
  holder.__softwareFactoryAssistant = new ProcessAssistant({
    dataDir: assistantDataDirFromEnv(process.env),
    forbiddenDirs: [
      sandcastleConfigFromEnv(process.env).reposDir,
      ...(process.env.FACTORY_BRAIN_PATH?.trim() ? [process.env.FACTORY_BRAIN_PATH.trim()] : []),
      factoryDataDirFromEnv(process.env),
    ],
    // Read when its process starts: the env file's values, with the Assistant's Keychain values filled in
    // (and the fake Google's address only while the factory runs with it). Its tokens go only to the
    // Assistant gateway it starts beside the Assistant; the Assistant gets the gateway's address and key.
    env: () => assistantLaunchEnv(connectionEnv()),
    // In its locked-down container when "Run the Assistant in" says so (ASSISTANT_ISOLATION=docker); never a process instead.
    containers: assistantContainersFromEnv(process.env),
  });
  return holder.__softwareFactoryAssistant;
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

/** True when GitHub repos' Tickets are their GitHub Issues: with real agents or FACTORY_TRACKER=github. */
function githubTracker(): boolean {
  const choice = process.env.FACTORY_TRACKER?.trim();
  if (choice && choice !== "github" && choice !== "fake") console.error(`Ignoring FACTORY_TRACKER=${choice}: use github or fake.`);
  return choice === "github" || (choice !== "fake" && process.env.FACTORY_AGENT_RUNNER === "sandcastle");
}

/**
 * Each Target Repo's tracker. A Local repo's is a FileTracker: one Markdown
 * file per Ticket under FACTORY_DATA_DIR/trackers/local/<path>
 * (`canned-trackers` with canned agents, so a demo's Tickets stay apart).
 * A GitHub repo's is its GitHub Issues through gh when `github`, else `fake`.
 */
function trackers(github: boolean, fake: Tracker): (targetRepo: string) => Tracker {
  const folder = join(factoryDataDirFromEnv(process.env), process.env.FACTORY_AGENT_RUNNER === "sandcastle" ? "trackers" : "canned-trackers");
  const made = new Map<string, Tracker>();
  const trackerFor = (targetRepo: string): Tracker => {
    if (!isLocalRepo(targetRepo) && !github) return fake;
    if (!made.has(targetRepo)) {
      made.set(
        targetRepo,
        isLocalRepo(targetRepo)
          ? // A blocker in another of the Order's Local repos (`local/name#n`) is read from that repo's files.
            new FileTracker({ dir: join(folder, ...targetRepo.split("/")), repos: (repo) => (isLocalRepo(repo) ? trackerFor(repo) : undefined) })
          : new GitHubTracker({ repo: targetRepo }),
      );
    }
    return made.get(targetRepo)!;
  };
  return trackerFor;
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

/** FACTORY_SANDBOX_IMAGE, as the start settled it: a name Docker wouldn't take is ignored (agent-mode.ts). */
function sandboxImageOverride(): string | undefined {
  const image = sandboxImageOverrideFromEnv(process.env);
  return image !== undefined && sandboxImageProblem(image) === undefined ? image : undefined;
}

export function getForeman(): Foreman {
  if (holder.__softwareFactoryForeman) return holder.__softwareFactoryForeman;
  const fakes = createFakePorts();
  const local = localRepos();
  // The Supervisor's decision model: Claude (Haiku by default, the supervisor model in Settings) on the factory's
  // Claude credential with real agents; the canned Supervisor, which steers one Run in each Order, with canned ones.
  const { agentRunner, supervisor, repo, repoHost, repoDocs } = agentRunnerAndRepo(local);
  const brainStore = getBrainStore();
  const github = githubTracker();
  const world: Record<string, SavableFake> = {};
  // A Local repo's FileTracker is never saved: its files are the record, which recovery reconciles with.
  if (!github) world.tracker = fakes.tracker;
  if (repo instanceof InMemoryRepo) world.repo = repo;
  if (repoHost instanceof InMemoryRepoHost) world.repoHost = repoHost;
  if (brainStore instanceof InMemoryBrainStore) world.brain = brainStore;
  const carried = carriedAgentSettings();
  const imageOverride = sandboxImageOverride();
  // Restart when idle: under the always-on service a drain ends with an exit launchd restarts on; elsewhere it is refused.
  const exitForRestart = drainExitFromEnv(process.env);
  holder.__softwareFactoryForeman = createForeman(
    {
      ...fakes,
      agentRunner,
      trackerFor: trackers(github, fakes.tracker),
      repo,
      repoHost,
      // A Target Repo typed as a folder path (or local/…): only inside FACTORY_LOCAL_REPOS_ROOT; unset refuses every path.
      localRepos: local,
      secretStore: secretStore(),
      ...(repoDocs !== undefined && { repoDocs }),
      brainStore,
      evidenceStore: getEvidenceStore(),
      clock: systemClock,
      assistant: assistant(),
      stateStore: stateStore(world),
      eventLog: eventLog(),
      supervisor,
      // Add skill (Factory settings, Assistant settings) fetches from GitHub with the factory's gh, or a made-up GitHub for the e2e tests.
      skillSource: skillSourceFromEnv(process.env),
      // An MCP connection's URL is checked after DNS when the owner saves it; the e2e tests' fake looks nothing up.
      hostResolver: mcpHostResolver(process.env),
      connectionSecrets: getConnectionSecrets(),
      oauthHttp: mcpOAuthHttp(process.env),
      // Resume on a Claude account item checks the credential a new Run would take, as the connection env has it then.
      claudeAccountCheck: factoryClaudeAccountCheckFromEnv(process.env, connectionEnv),
      // The sandbox image each Run starts in: built by the factory with real agents (ADR-0018), the fake's otherwise.
      sandboxImages: getSandboxImages(),
    },
    // Schedules keep the owner's time: the host's time zone, which TZ sets.
    // The owner's latest agent mode, saved in either agents' checkpoint (README "Agents").
    // FACTORY_SANDBOX_IMAGE, when the env file sets it, is the image every Run uses instead.
    {
      settings: startingSettings(),
      ...(imageOverride !== undefined && { sandboxImage: imageOverride }),
      ...assistantHeartbeat(),
      supervisor: supervisorOptions(),
      timeZone: hostTimeZone(),
      ...(carried !== undefined && { carriedSettings: carried }),
      ...(exitForRestart !== undefined && { exitForRestart }),
    },
  );
  return holder.__softwareFactoryForeman;
}
