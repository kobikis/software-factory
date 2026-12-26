import { join, resolve, sep } from "node:path";
import { isLocalRepo, type StateStore } from "@software-factory/foreman";
import { DirectoryEvidenceStore } from "./directory-evidence-store.ts";
import { factorySandboxes } from "./factory-sandboxes.ts";
import { anthropicCredentialsFromEnv, claudeCredentialFromEnv, RELAY_IMAGE, sandcastleConfigFromEnv, type LocalRepoClones } from "./from-env.ts";
import { BENCHMARK_EGRESS_ALLOW } from "./sandbox-gateway.ts";
import { hostAgentUser, sandboxLimitsFromEnv } from "./sandbox-hardening.ts";
import { BENCHMARK_IMAGE_REPOSITORIES, DockerSandboxImages } from "./sandbox-images.ts";
import { lockedSandboxNetwork, SANDBOX_NETWORK, type DockerCli, type LockedSandboxNetworkOptions } from "./sandbox-network.ts";
import type { ClaudeCredential, Sandbox } from "./sandbox.ts";
import { SandcastleAgentRunner } from "./sandcastle-agent-runner.ts";
import { sandcastleSandbox, type SandcastleSandboxOptions } from "./sandcastle-sandbox.ts";

/** The Docker network a Benchmark's sandboxes join, unless it is given another name. */
export const BENCHMARK_NETWORK = "sf-benchmark";

export interface BenchmarkSandboxesOptions {
  /**
   * The factory's env, for its Claude credential, models and sandbox limits
   * only. Its egress settings, GitHub token, folders and Brain are the live
   * factory's, and never used here.
   */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The Benchmark's own state folder: its clones, evidence, Runs' Skills and image build logs go in it. Refused if they would be in the live factory's. */
  readonly dataDir: string;
  /** The clone of a Local repo. A Benchmark works on no other kind: a clone from GitHub would hold the finished change. */
  readonly localRepoClones: LocalRepoClones;
  /** The Benchmark's own Brain MCP server, as this machine reaches it, and its token. Without it, agents have no Brain: never the live factory's. */
  readonly brain?: { readonly mcpUrl: string; readonly token?: string };
  /** Where Runs waiting on the owner are kept (`SandcastleAgentRunnerOptions.store`). */
  readonly store?: StateStore;
  /** The Claude credential each Run starts with. Default: the env's. */
  readonly claudeCredential?: () => ClaudeCredential | undefined;
  /** Its Docker network. Default: BENCHMARK_NETWORK. Two at work at once need two names. */
  readonly networkName?: string;
  /** Docker's CLI; tests stand in a scripted one. */
  readonly docker?: DockerCli;
  /** Starts the gateway; tests stand in a fake. */
  readonly startGateway?: LockedSandboxNetworkOptions["startGateway"];
  /** Sandcastle itself; tests stand in a recording one. */
  readonly sandcastle?: Pick<SandcastleSandboxOptions, "run" | "docker" | "createSandbox" | "discardBranch">;
}

export interface BenchmarkSandboxes {
  /** The agent runner, for a Foreman of the Benchmark's own, or for test runs. */
  readonly runner: SandcastleAgentRunner;
  /** The sandbox the runner works in, for one agent session without the runner's protocol. */
  readonly sandbox: Sandbox;
  /** Its sandbox images, in repositories of their own. */
  readonly images: DockerSandboxImages;
  readonly evidence: DirectoryEvidenceStore;
  /** Stops the gateway, which otherwise keeps the process alive, and removes the relay and networks. Call it when the Benchmark's sandboxes are done. */
  close(): Promise<void>;
}

/**
 * The real agent runner for a Benchmark, which can work while the live
 * factory does on the same Docker: with a sandbox network, relay, images,
 * clones and container marks of its own. Its sandboxes can't look up the
 * finished change: their gateway is always locked and `sealed` (no GitHub, no
 * web search), whatever the env says, and they reach no MCP connection.
 */
export function benchmarkSandboxes(options: BenchmarkSandboxesOptions): BenchmarkSandboxes {
  const { env, brain } = options;
  const live = sandcastleConfigFromEnv(env);
  const own = { repos: join(options.dataDir, "repos"), evidence: join(options.dataDir, "evidence"), skills: join(options.dataDir, "run-skills") };
  for (const folder of Object.values(own)) {
    const shared = [live.reposDir, live.evidenceDir, live.skillsDir].find((theirs) => within(folder, theirs) || within(theirs, folder));
    if (shared !== undefined) throw new Error(`A Benchmark can't keep its state in ${options.dataDir}: ${folder} would share the live factory's ${shared}. Give it a folder of its own.`);
  }
  const name = options.networkName ?? BENCHMARK_NETWORK;
  if (name === SANDBOX_NETWORK) throw new Error(`A Benchmark can't use the live factory's sandbox network ${SANDBOX_NETWORK}: starting its relay would cut off the live factory's sandboxes.`);

  const network = lockedSandboxNetwork({
    name,
    sealed: true,
    allow: BENCHMARK_EGRESS_ALLOW,
    credentials: anthropicCredentialsFromEnv(env),
    ...(brain !== undefined && { brainMcpUrl: brain.mcpUrl }),
    relayImage: RELAY_IMAGE,
    agentUser: hostAgentUser(),
    ...(options.docker !== undefined && { docker: options.docker }),
    ...(options.startGateway !== undefined && { startGateway: options.startGateway }),
  });
  const sandbox = sandcastleSandbox({
    ...options.sandcastle,
    async repoDir(targetRepo) {
      if (!isLocalRepo(targetRepo)) throw new Error(`${targetRepo} isn't a Local repo, and a Benchmark works on no other: a clone from GitHub would hold the finished change.`);
      return options.localRepoClones(targetRepo);
    },
    network,
    ...(brain !== undefined && { brainMcpUrl: network.brainMcpUrl, ...(brain.token !== undefined && { brainMcpToken: brain.token }) }),
    limits: sandboxLimitsFromEnv(env),
    sandboxes: factorySandboxes({ instance: own.repos, unmarked: "leave", ...(options.docker !== undefined && { docker: options.docker }) }),
  });
  const evidence = new DirectoryEvidenceStore({ root: own.evidence });
  return {
    sandbox,
    runner: new SandcastleAgentRunner({
      sandbox,
      models: live.models,
      claudeCredential: options.claudeCredential ?? (() => claudeCredentialFromEnv(env)),
      evidenceFolder: (runId) => evidence.folderFor(runId),
      skillsDir: own.skills,
      ...(options.store !== undefined && { store: options.store }),
    }),
    images: new DockerSandboxImages({ dataDir: options.dataDir, env, repositories: BENCHMARK_IMAGE_REPOSITORIES }),
    evidence,
    close: () => network.close(),
  };
}

/** Whether `path` is `folder` or in it. */
function within(path: string, folder: string): boolean {
  return `${resolve(path)}${sep}`.startsWith(`${resolve(folder)}${sep}`);
}
