import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { isLocalRepo, NO_SECOND_VENDOR_KEY, type StateStore } from "@software-factory/foreman";
import { DirectoryEvidenceStore } from "./directory-evidence-store.ts";
import { dockerCpus, factorySandboxes } from "./factory-sandboxes.ts";
import { SandcastleAgentRunner } from "./sandcastle-agent-runner.ts";
import { DEFAULT_EGRESS_ALLOW, isAllowlistEntry, type GatewayCredentials } from "./sandbox-gateway.ts";
import { hostAgentUser, sandboxLimitsFromEnv, type AgentUser } from "./sandbox-hardening.ts";
import type { GatewayMcp } from "./mcp-route.ts";
import { lockedSandboxNetwork, openMcpGateway, type LockedSandboxNetwork, type OpenMcpGateway } from "./sandbox-network.ts";
import { sandcastleSandbox } from "./sandcastle-sandbox.ts";
import type { ClaudeCredential } from "./sandbox.ts";

const TARGET_REPO = /^[\w-][\w.-]*\/[\w-][\w.-]*$/;

export interface CloneHost {
  exists(path: string): Promise<boolean>;
  exec(command: string, args: readonly string[]): Promise<void>;
}

const realHost: CloneHost = {
  async exists(path) {
    return access(path).then(
      () => true,
      () => false,
    );
  },
  async exec(command, args) {
    await promisify(execFile)(command, [...args], { env: { ...process.env, GH_PROMPT_DISABLED: "1" } });
  },
};

/** The factory's clone of a Local repo (`local/…`), made from the owner's folder on first use. */
export type LocalRepoClones = (targetRepo: string) => Promise<string>;

/**
 * Host clones of Target Repos, one per `owner/name` under `reposDir`, cloned
 * with `gh` on first use. A Local repo (`local/…`) is cloned from the owner's
 * folder by `localRepoClones` instead, never through gh. Sandcastle makes each
 * Run's worktree from the clone, so the owner's own working copies are never touched.
 */
export function localClones(
  reposDir: string,
  host: CloneHost = realHost,
  localRepoClones?: LocalRepoClones,
): (targetRepo: string) => Promise<string> {
  return async (targetRepo) => {
    if (isLocalRepo(targetRepo)) {
      if (localRepoClones === undefined) throw new Error(`${targetRepo} is a Local repo, and this runner has no clones of local repos.`);
      return localRepoClones(targetRepo);
    }
    if (!TARGET_REPO.test(targetRepo) || targetRepo.split("/").some((part) => part === "." || part === "..")) {
      throw new Error(`A Target Repo must look like owner/name, not ${JSON.stringify(targetRepo)}`);
    }
    const dir = join(reposDir, targetRepo);
    // git clone creates the missing parent directories.
    if (!(await host.exists(join(dir, ".git")))) await host.exec("gh", ["repo", "clone", targetRepo, dir]);
    return dir;
  };
}

export interface SandcastleConfig {
  readonly reposDir: string;
  /** Where Verifier Runs keep their evidence files, one folder per Run. */
  readonly evidenceDir: string;
  /** Where each Run with Skills from the Skill Library gets a folder holding them as the `library` plugin, removed once it is over. */
  readonly skillsDir: string;
  readonly models: Readonly<Record<string, string>>;
  readonly agentEnv?: Readonly<Record<string, string>>;
  /** Where agents in their sandboxes reach the Brain's MCP server. */
  readonly brainMcpUrl: string;
}

const MODEL_VAR = /^FACTORY_MODEL_([A-Z0-9_]+)$/;

/** What the sandbox gateway's relay runs on, whatever sandbox images the factory builds (ADR-0018). */
export const RELAY_IMAGE = "node:22-bookworm";

/**
 * FACTORY_SANDBOX_IMAGE: an image every Run uses instead of the ones the
 * factory builds, for debugging (ADR-0018). Undefined when unset.
 */
export function sandboxImageOverrideFromEnv(env: Readonly<Record<string, string | undefined>>): string | undefined {
  const image = env.FACTORY_SANDBOX_IMAGE?.trim();
  return image ? image : undefined;
}

export type { ClaudeCredential } from "./sandbox.ts";

/**
 * The factory's Claude credential from the env file: an Anthropic API key
 * (ANTHROPIC_API_KEY, the recommended method, which wins when both are set),
 * else a Claude subscription token (CLAUDE_CODE_OAUTH_TOKEN, personal use only).
 */
export function claudeCredentialFromEnv(env: Readonly<Record<string, string | undefined>>): ClaudeCredential | undefined {
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  if (apiKey) return { name: "ANTHROPIC_API_KEY", value: apiKey };
  const token = env.CLAUDE_CODE_OAUTH_TOKEN?.trim();
  return token ? { name: "CLAUDE_CODE_OAUTH_TOKEN", value: token } : undefined;
}

/** The env's Claude credentials as a sandbox gateway holds them. */
export function anthropicCredentialsFromEnv(env: Readonly<Record<string, string | undefined>>): Pick<GatewayCredentials, "anthropicApiKey" | "claudeOAuthToken"> {
  const claude = claudeCredentialFromEnv(env);
  return {
    ...(claude?.name === "ANTHROPIC_API_KEY" && { anthropicApiKey: claude.value }),
    // Held too, though never sent while there is an API key, so a Run's secret holding it is still refused.
    ...(env.CLAUDE_CODE_OAUTH_TOKEN?.trim() && { claudeOAuthToken: env.CLAUDE_CODE_OAUTH_TOKEN.trim() }),
  };
}

/**
 * The line the factory logs once at start, from the connection env (the env
 * file's values with the Claude for the factory card's key filled in): when
 * its agents run on a subscription token, which keeps working, and when they
 * have no credential at all, which the factory starts without.
 */
export function claudeCredentialNotice(env: Readonly<Record<string, string | undefined>>): string | undefined {
  const credential = claudeCredentialFromEnv(env);
  if (credential === undefined) {
    return (
      "Claude: the coding agents and the Supervisor have no Claude credential yet, so real Runs are refused. Paste an Anthropic API key on Factory settings → Claude for the factory, " +
      "or set ANTHROPIC_API_KEY in the env file; Runs started after that use it, without a restart."
    );
  }
  if (credential.name !== "CLAUDE_CODE_OAUTH_TOKEN") return undefined;
  return (
    "Claude: the coding agents and the Supervisor are using CLAUDE_CODE_OAUTH_TOKEN, a Claude subscription token, which is for personal use only under Anthropic's terms. " +
    "An Anthropic API key (ANTHROPIC_API_KEY in the env file, made in the Claude Console) is the recommended method (README \"Quick start\")."
  );
}

/** Env for an agent process that holds the real credential (open sandboxes only): the one that wins. */
function claudeAgentEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> | undefined {
  const credential = claudeCredentialFromEnv(env);
  return credential === undefined ? undefined : { [credential.name]: credential.value };
}

/** The real runner's settings, from the factory's env file (see README "Real agent runner"). */
export function sandcastleConfigFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  home: string = homedir(),
): SandcastleConfig {
  const models: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    const role = MODEL_VAR.exec(key)?.[1];
    if (role && value) models[role.toLowerCase()] = value;
  }
  const agentEnv = claudeAgentEnv(env);
  return {
    reposDir: env.FACTORY_REPOS_DIR || join(home, ".local", "share", "software-factory", "repos"),
    evidenceDir: env.FACTORY_EVIDENCE_DIR || join(home, ".local", "share", "software-factory", "evidence"),
    skillsDir: env.FACTORY_RUN_SKILLS_DIR || join(home, ".local", "share", "software-factory", "run-skills"),
    models,
    ...(agentEnv !== undefined && { agentEnv }),
    // Docker Desktop forwards host.docker.internal to this Mac's loopback, where the UI server listens.
    brainMcpUrl: env.FACTORY_BRAIN_MCP_URL || `http://host.docker.internal:${env.FACTORY_PORT || "3000"}/api/mcp`,
  };
}

/** How sandboxes reach the network (README "Sandbox network"): through the sandbox gateway, to the allowlist only, or open as before. */
export type SandboxEgress = { readonly mode: "locked"; readonly allow: readonly string[] } | { readonly mode: "open" };

/**
 * FACTORY_SANDBOX_EGRESS (`locked`, the default, or `open`) and
 * FACTORY_SANDBOX_EGRESS_ALLOW (host names or `*.` wildcards, separated by
 * commas or spaces; replaces DEFAULT_EGRESS_ALLOW). A value that isn't one
 * throws, so the real runner never starts with a network it doesn't mean.
 */
export function sandboxEgressFromEnv(env: Readonly<Record<string, string | undefined>>): SandboxEgress {
  const mode = env.FACTORY_SANDBOX_EGRESS?.trim() || "locked";
  if (mode === "open") return { mode: "open" };
  if (mode !== "locked") throw new Error(`FACTORY_SANDBOX_EGRESS=${JSON.stringify(env.FACTORY_SANDBOX_EGRESS)} is not locked or open`);
  const list = env.FACTORY_SANDBOX_EGRESS_ALLOW?.trim();
  if (list === undefined || list === "") return { mode: "locked", allow: DEFAULT_EGRESS_ALLOW };
  const allow = list
    .split(/[\s,]+/)
    .filter((entry) => entry !== "")
    .map((entry) => entry.toLowerCase());
  const bad = allow.find((entry) => !isAllowlistEntry(entry));
  if (bad !== undefined) {
    throw new Error(`FACTORY_SANDBOX_EGRESS_ALLOW has ${JSON.stringify(bad)}, which is not a host name (example.com) or a wildcard (*.example.com)`);
  }
  return { mode: "locked", allow };
}

/** What the real runner's sandboxes get from the env file's network settings. */
export interface SandboxNetworkSettings {
  /** The locked network, or undefined when open. */
  readonly network: LockedSandboxNetwork | undefined;
  /** Secret env for every agent process: when open, the Claude credential; when locked, nothing (the gateway holds it). */
  readonly agentEnv: Readonly<Record<string, string>>;
  /** Where agents reach the Brain's MCP server. */
  readonly brainMcpUrl: string;
  /** Where the gateway forwards Brain MCP requests when locked: the factory as this machine reaches it. */
  readonly brainMcpUpstream: string;
  /** What the gateway's relay runs on when locked: always RELAY_IMAGE, never a sandbox image. */
  readonly relayImage?: string;
  /** When open, and given Runs' MCP connections: the gateway they still go through (ADR-0023). */
  readonly mcpGateway?: OpenMcpGateway;
}

/**
 * The sandbox network from the env file. Locked (the default), the factory's
 * Claude credential (ANTHROPIC_API_KEY, else CLAUDE_CODE_OAUTH_TOKEN) and
 * GitHub token (GH_TOKEN, else GITHUB_TOKEN) go to the gateway alone, and no
 * agent gets them. Open, the agent gets the Claude credential as before, and a
 * warning is logged.
 */
export function sandboxNetworkFromEnv(env: Readonly<Record<string, string | undefined>>, user: AgentUser = hostAgentUser(), mcp?: GatewayMcp, openAiApiKey?: () => string | undefined): SandboxNetworkSettings {
  const egress = sandboxEgressFromEnv(env);
  const config = sandcastleConfigFromEnv(env);
  const brainMcpUpstream = env.FACTORY_BRAIN_MCP_URL || `http://127.0.0.1:${env.FACTORY_PORT || "3000"}/api/mcp`;
  if (egress.mode === "open") {
    console.warn(
      "FACTORY_SANDBOX_EGRESS=open: agent sandboxes can reach any host and hold the factory's Claude credential. Remove it to lock them to the gateway (README \"Sandbox network\").",
    );
    // Open, Runs' MCP connections still go through a gateway, which serves only them, and never with a credential in the sandbox.
    return {
      network: undefined,
      agentEnv: config.agentEnv ?? {},
      brainMcpUrl: config.brainMcpUrl,
      brainMcpUpstream,
      ...(mcp !== undefined && { mcpGateway: openMcpGateway({ mcp }) }),
    };
  }
  const github = env.GH_TOKEN || env.GITHUB_TOKEN;
  const network = lockedSandboxNetwork({
    allow: egress.allow,
    credentials: {
      ...anthropicCredentialsFromEnv(env),
      ...(github && { github }),
    },
    brainMcpUrl: brainMcpUpstream,
    ...(mcp !== undefined && { mcp }),
    ...(openAiApiKey !== undefined && { openAiApiKey }),
    // The relay needs only Node: plain node:22-bookworm, never a sandbox image, so a new image never needs a restart.
    relayImage: RELAY_IMAGE,
    agentUser: user,
  });
  return { network, agentEnv: {}, brainMcpUrl: network.brainMcpUrl, brainMcpUpstream, relayImage: RELAY_IMAGE };
}

/** Verifier Runs' evidence folders under FACTORY_EVIDENCE_DIR, which the real runner mounts into their sandboxes. */
export function evidenceStoreFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): DirectoryEvidenceStore {
  return new DirectoryEvidenceStore({ root: sandcastleConfigFromEnv(env).evidenceDir });
}

/**
 * The real agent runner, configured from the environment. Its Verifier Runs
 * keep evidence in `evidence`; it keeps Runs waiting on the owner in `store`;
 * its agents call the Brain's MCP server with `brainMcpToken`; Local repos'
 * clones come from `localRepoClones`. Each Run reaches Claude with the credential `claudeCredential`
 * gives when it starts (by default the env file's): the factory passes the
 * connection env's, so a key saved on the Claude for the factory card reaches
 * the Runs that start after, without a restart. It starts without any.
 * Its sandbox containers are marked as this factory's (by its clones
 * folder), removed when the factory is told to stop, and those an earlier
 * process left are stopped at the next start (factory-sandboxes.ts).
 * `openAiApiKey` gives the Second-vendor Reviewer's key when one starts.
 */
export function sandcastleAgentRunnerFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
  evidence: DirectoryEvidenceStore = evidenceStoreFromEnv(env),
  store?: StateStore,
  brainMcpToken?: string,
  localRepoClones?: LocalRepoClones,
  claudeCredential: () => ClaudeCredential | undefined = () => claudeCredentialFromEnv(env),
  mcp?: GatewayMcp,
  openAiApiKey?: () => string | undefined,
): SandcastleAgentRunner {
  const config = sandcastleConfigFromEnv(env);
  // Read only for the real runner, so a bad value stops it from starting but nothing else.
  const limits = sandboxLimitsFromEnv(env);
  const { network, agentEnv, brainMcpUrl, mcpGateway } = sandboxNetworkFromEnv(env, hostAgentUser(), mcp, openAiApiKey);
  return new SandcastleAgentRunner({
    models: config.models,
    claudeCredential,
    evidenceFolder: (runId) => evidence.folderFor(runId),
    skillsDir: config.skillsDir,
    // Its Runs reach their MCP connections when the factory wired the gateway to the Foreman (ADR-0023).
    reachesMcpConnections: mcp !== undefined,
    // Only the locked network's gateway adds the second vendor's key (ADR-0024), as it is when one starts.
    secondVendorProblem: () => {
      if (network === undefined) return "it runs only behind the locked sandbox network, and FACTORY_SANDBOX_EGRESS is open";
      return openAiApiKey?.() ? undefined : NO_SECOND_VENDOR_KEY;
    },
    ...(store !== undefined && { store }),
    sandbox: sandcastleSandbox({
      repoDir: localClones(config.reposDir, realHost, localRepoClones),
      ...(Object.keys(agentEnv).length > 0 && { agentEnv }),
      ...(network !== undefined && { network }),
      ...(mcpGateway !== undefined && { mcpGateway }),
      brainMcpUrl,
      limits,
      dockerCpus: () => dockerCpus(),
      ...(brainMcpToken !== undefined && { brainMcpToken }),
      sandboxes: factorySandboxes({ instance: config.reposDir }),
    }),
  });
}
