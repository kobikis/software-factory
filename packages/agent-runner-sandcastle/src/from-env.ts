import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { SandcastleAgentRunner } from "./sandcastle-agent-runner.ts";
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

/**
 * Host clones of Target Repos, one per `owner/name` under `reposDir`, cloned
 * with `gh` on first use. Sandcastle makes each Run's worktree from the clone,
 * so the owner's own working copies are never touched.
 */
export function localClones(reposDir: string, host: CloneHost = realHost): (targetRepo: string) => Promise<string> {
  return async (targetRepo) => {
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
  readonly imageName?: string;
  readonly models: Readonly<Record<string, string>>;
  readonly agentEnv?: Readonly<Record<string, string>>;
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
    ...(env.FACTORY_SANDBOX_IMAGE && { imageName: env.FACTORY_SANDBOX_IMAGE }),
    models,
    ...(env.CLAUDE_CODE_OAUTH_TOKEN && { agentEnv: { CLAUDE_CODE_OAUTH_TOKEN: env.CLAUDE_CODE_OAUTH_TOKEN } }),
  };
}

/** The real agent runner, configured from the environment. */
export function sandcastleAgentRunnerFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): SandcastleAgentRunner {
  const config = sandcastleConfigFromEnv(env);
  return new SandcastleAgentRunner({
    models: config.models,
    sandbox: sandcastleSandbox({
      repoDir: localClones(config.reposDir),
      ...(config.imageName !== undefined && { imageName: config.imageName }),
      ...(config.agentEnv !== undefined && { agentEnv: config.agentEnv }),
    }),
  });
}
