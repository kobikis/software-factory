import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { isLocalRepo, type StateStore } from "@software-factory/foreman";
import { DirectoryEvidenceStore } from "./directory-evidence-store.ts";
import { SandcastleAgentRunner } from "./sandcastle-agent-runner.ts";
import { sandboxLimitsFromEnv } from "./sandbox-hardening.ts";
import { sandcastleSandbox } from "./sandcastle-sandbox.ts";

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
  readonly imageName?: string;
  readonly models: Readonly<Record<string, string>>;
  readonly agentEnv?: Readonly<Record<string, string>>;
  /** Where agents in their sandboxes reach the Brain's MCP server. */
  readonly brainMcpUrl: string;
}

const MODEL_VAR = /^FACTORY_MODEL_([A-Z0-9_]+)$/;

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
  return {
    reposDir: env.FACTORY_REPOS_DIR || join(home, ".local", "share", "software-factory", "repos"),
    evidenceDir: env.FACTORY_EVIDENCE_DIR || join(home, ".local", "share", "software-factory", "evidence"),
    ...(env.FACTORY_SANDBOX_IMAGE && { imageName: env.FACTORY_SANDBOX_IMAGE }),
    models,
    ...(env.CLAUDE_CODE_OAUTH_TOKEN && { agentEnv: { CLAUDE_CODE_OAUTH_TOKEN: env.CLAUDE_CODE_OAUTH_TOKEN } }),
    // Docker Desktop forwards host.docker.internal to this Mac's loopback, where the UI server listens.
    brainMcpUrl: env.FACTORY_BRAIN_MCP_URL || `http://host.docker.internal:${env.FACTORY_PORT || "3000"}/api/mcp`,
  };
}

/** Verifier Runs' evidence folders under FACTORY_EVIDENCE_DIR, which the real runner mounts into their sandboxes. */
export function evidenceStoreFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): DirectoryEvidenceStore {
  return new DirectoryEvidenceStore({ root: sandcastleConfigFromEnv(env).evidenceDir });
}

/**
 * The real agent runner, configured from the environment. Its Verifier Runs
 * keep evidence in `evidence`; it keeps Runs waiting on the owner in `store`;
 * its agents call the Brain's MCP server with `brainMcpToken`; Local repos'
 * clones come from `localRepoClones`.
 */
export function sandcastleAgentRunnerFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
  evidence: DirectoryEvidenceStore = evidenceStoreFromEnv(env),
  store?: StateStore,
  brainMcpToken?: string,
  localRepoClones?: LocalRepoClones,
): SandcastleAgentRunner {
  const config = sandcastleConfigFromEnv(env);
  return new SandcastleAgentRunner({
    models: config.models,
    evidenceFolder: (runId) => evidence.folderFor(runId),
    ...(store !== undefined && { store }),
    sandbox: sandcastleSandbox({
      repoDir: localClones(config.reposDir, realHost, localRepoClones),
      ...(config.imageName !== undefined && { imageName: config.imageName }),
      ...(config.agentEnv !== undefined && { agentEnv: config.agentEnv }),
      brainMcpUrl: config.brainMcpUrl,
      // Read only for the real runner, so a bad value stops it from starting but nothing else.
      limits: sandboxLimitsFromEnv(env),
      ...(brainMcpToken !== undefined && { brainMcpToken }),
    }),
  });
}
