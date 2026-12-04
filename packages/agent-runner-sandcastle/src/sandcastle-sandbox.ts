import { execFile } from "node:child_process";
import { chmod, lstat, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  claudeCode,
  run as sandcastleRun,
  type AgentProvider,
  type RunOptions,
  type RunResult,
  type SandboxProvider,
} from "@ai-hero/sandcastle";
import { docker, type DockerOptions } from "@ai-hero/sandcastle/sandboxes/docker";
import { EVIDENCE_DIR_VAR, FINISH_CHECK_COMMAND_VAR, FINISH_CHECK_TIMEOUT_VAR } from "@software-factory/foreman";
import { SandboxRefused, type Sandbox, type SandboxInvocation } from "./sandbox.ts";

export interface SandcastleSandboxOptions {
  /** The host clone of a Target Repo (`owner/name`). Sandcastle makes each Run's worktree from it. */
  readonly repoDir: (targetRepo: string) => Promise<string>;
  /** The Docker image with git, gh, Claude Code and Matt Pocock's skills. Default: Sandcastle's `sandcastle:<repo-dir-name>`. */
  readonly imageName?: string;
  /** Secret env for the agent process, e.g. `CLAUDE_CODE_OAUTH_TOKEN` for subscription billing. Passed like the Run's secrets. */
  readonly agentEnv?: Readonly<Record<string, string>>;
  /** Where each turn's private secrets folder is made and removed again. Default: the OS temp folder. */
  readonly secretsDir?: string;
  /** More `claude --print` flags, e.g. `["--plugin-dir", "/opt/skills"]`. */
  readonly extraArgs?: readonly string[];
  /** The Brain's MCP server as the sandbox reaches it, e.g. `http://host.docker.internal:3000/api/mcp`. Agents search the Brain through it. */
  readonly brainMcpUrl?: string;
  /** The MCP server's bearer token; it opens the read-only MCP server and nothing else. */
  readonly brainMcpToken?: string;
  /** A turn with no output for this long fails (the spec's 20-minute stall). */
  readonly idleTimeoutSeconds?: number;
  /** Sandcastle's `run()`; tests stand in a recording one. */
  readonly run?: (options: RunOptions) => Promise<RunResult>;
  /** Sandcastle's Docker provider; tests stand in a recording one. */
  readonly docker?: (options: DockerOptions) => SandboxProvider;
  /** The files these commits changed in the host clone at `cwd`. Default: `git diff-tree` per commit. */
  readonly changedFiles?: (cwd: string, commits: readonly string[]) => Promise<readonly string[]>;
}

/** Every file the commits changed, by asking git in the host clone. */
async function gitChangedFiles(cwd: string, commits: readonly string[]): Promise<readonly string[]> {
  const files = new Set<string>();
  for (const sha of commits) {
    const { stdout } = await promisify(execFile)("git", ["diff-tree", "--no-commit-id", "--name-only", "-r", "--root", sha], { cwd });
    for (const path of stdout.split("\n")) if (path !== "") files.add(path);
  }
  return [...files];
}

/** Where a turn's secrets folder is mounted, read-only, inside the sandbox. */
export const SANDBOX_SECRETS_DIR = "/run/factory-env";

/** Where a Run's evidence folder is mounted inside the sandbox, which EVIDENCE_DIR names for the agent. */
export const SANDBOX_EVIDENCE_DIR = "/home/agent/evidence";

/**
 * What no agent may do: push anywhere (so no Run can push to main) or merge a
 * pull request. A Run's commits stay on its branch in the host clone, and the
 * Foreman lands them on the Order's Integration Branch.
 */
export const FORBIDDEN_TO_AGENTS = ["Bash(git push:*)", "Bash(gh pr merge:*)"] as const;

/**
 * What a read-only Run, such as a Reviewer's, may not do on top of that:
 * edit files with Claude Code's tools, or make commits with git. The runner
 * also fails a read-only Run that commits anyway.
 */
export const FORBIDDEN_TO_READ_ONLY_RUNS = [
  "Edit",
  "Write",
  "NotebookEdit",
  "Bash(git commit:*)",
  "Bash(git merge:*)",
  "Bash(git rebase:*)",
  "Bash(git cherry-pick:*)",
  "Bash(git revert:*)",
  "Bash(git am:*)",
  "Bash(git stash:*)",
  "Bash(git reset:*)",
  "Bash(git checkout:*)",
  "Bash(git switch:*)",
  "Bash(git restore:*)",
] as const;

/**
 * The real Sandbox: each invocation is one Sandcastle `run()` of Claude Code
 * in Docker, with one iteration, on the Run's named branch (never `head`, which
 * would write to the owner's working copy). Sessions are captured to the host
 * by default, which `resumeSession` needs.
 */
export function sandcastleSandbox(options: SandcastleSandboxOptions): Sandbox {
  const run = options.run ?? sandcastleRun;
  const dockerProvider = options.docker ?? docker;
  return {
    async invoke(invocation) {
      const cwd = await options.repoDir(invocation.targetRepo);
      await refuseSandcastleEnvFile(cwd);
      // The Run's secrets go to this agent process only (ADR-0007); the factory's own settings win on a clash.
      const secrets = { ...invocation.env, ...options.agentEnv };
      const secretsFolder = Object.keys(secrets).length > 0 ? await writeSecretsFolder(secrets, options.secretsDir ?? tmpdir()) : undefined;
      try {
        return await turn(invocation, cwd, secretsFolder);
      } finally {
        // Nothing of the turn's secrets stays on disk, production credentials least of all.
        if (secretsFolder !== undefined) await rm(secretsFolder, { recursive: true, force: true });
      }
    },
  };

  async function turn(invocation: SandboxInvocation, cwd: string, secretsFolder: string | undefined) {
    const env = {
      ...(invocation.evidenceDir !== undefined && { [EVIDENCE_DIR_VAR]: SANDBOX_EVIDENCE_DIR }),
      // Not secret: the image's finish-check Stop hook reads the Implementer's test command from Claude Code's environment.
      ...(invocation.finishCheck !== undefined && {
        [FINISH_CHECK_COMMAND_VAR]: invocation.finishCheck.command,
        [FINISH_CHECK_TIMEOUT_VAR]: String(invocation.finishCheck.timeoutSeconds),
      }),
    };
    const mounts = [
      ...(invocation.evidenceDir !== undefined ? [{ hostPath: invocation.evidenceDir, sandboxPath: SANDBOX_EVIDENCE_DIR }] : []),
      ...(secretsFolder !== undefined ? [{ hostPath: secretsFolder, sandboxPath: SANDBOX_SECRETS_DIR, readonly: true }] : []),
    ];
    const sandbox = dockerProvider({
      ...(options.imageName !== undefined && { imageName: options.imageName }),
      ...(mounts.length > 0 && { mounts }),
    });
    const claude = claudeCode(invocation.model, {
      ...(Object.keys(env).length > 0 && { env }),
      ...(invocation.maxBudgetUsd !== undefined && { maxBudgetUsd: invocation.maxBudgetUsd }),
      // Deny rules hold even with skipped permission prompts. Only the Foreman lands work, on the host.
      config: {
        permissions: {
          deny: [...FORBIDDEN_TO_AGENTS, ...(invocation.readOnly === true ? FORBIDDEN_TO_READ_ONLY_RUNS : [])],
        },
      },
      extraArgs: [
        "--append-system-prompt",
        invocation.appendSystemPrompt,
        // The finish-check hook's reports reach the runner as `hook_response` lines in the stream.
        "--include-hook-events",
        ...(options.brainMcpUrl === undefined ? [] : ["--mcp-config", brainMcpConfig(options.brainMcpUrl, options.brainMcpToken)]),
        ...(options.extraArgs ?? []),
      ],
    });
    const result = await run({
      agent: secretsFolder === undefined ? claude : sourcingSecrets(claude),
      sandbox,
      cwd,
      prompt: invocation.prompt,
      maxIterations: 1,
      branchStrategy: {
        type: "branch",
        branch: invocation.branch,
        ...(invocation.baseBranch !== undefined && { baseBranch: invocation.baseBranch }),
      },
      ...(invocation.resumeSession !== undefined && { resumeSession: invocation.resumeSession }),
      idleTimeoutSeconds: options.idleTimeoutSeconds ?? 20 * 60,
      signal: invocation.signal,
      name: invocation.branch,
      logging: {
        type: "file",
        path: join(cwd, ".sandcastle", "logs", `${invocation.branch.replaceAll("/", "-")}-${Date.now()}.log`),
        onAgentStreamEvent: (event) => {
          switch (event.type) {
            case "text":
              return invocation.onStreamEvent({ type: "text", message: event.message });
            case "toolCall":
              return invocation.onStreamEvent({ type: "toolCall", name: event.name, formattedArgs: event.formattedArgs });
            case "raw":
              return invocation.onStreamEvent({ type: "raw", line: event.line });
          }
        },
      },
    });
    const sessionId = result.iterations.at(-1)?.sessionId;
    const commits = result.commits.map((commit) => commit.sha);
    // A Run kept to some paths is judged on what its commits changed.
    const changedFiles =
      invocation.editablePaths === undefined ? undefined : commits.length === 0 ? [] : await (options.changedFiles ?? gitChangedFiles)(cwd, commits);
    return {
      branch: result.branch,
      commits,
      ...(sessionId !== undefined && { sessionId }),
      ...(changedFiles !== undefined && { changedFiles }),
    };
  }
}

/**
 * Sandcastle 0.18.0 reads `<clone>/.sandcastle/.env` on every `run()` and fills
 * each key listed there with an empty value from the host's environment, which
 * here is the factory's own (its OAuth token, GitHub and Slack tokens), then
 * passes the result into the sandbox. So a Target Repo, or anything else that
 * puts that file in the clone, could pull the factory's secrets into a Run.
 * The factory passes a Run's secrets itself (ADR-0007), so the Run is refused
 * while the file exists, whatever it is. Its contents are never read.
 */
async function refuseSandcastleEnvFile(cwd: string): Promise<void> {
  const path = join(cwd, ".sandcastle", ".env");
  try {
    await lstat(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return;
    throw new SandboxRefused(`The factory could not check that ${path} is absent (${code ?? "unknown error"}), so the Run was not started.`);
  }
  throw new SandboxRefused(
    `The Target Repo's clone has ${path}, so the Run was not started: Sandcastle would fill its empty keys from the factory's own environment and pass them into the sandbox. ` +
      "The factory passes a Run's secrets itself, from the Run Recipe's Required secrets and the secret store, never through .sandcastle/.env. " +
      "Remove the file from the clone (and from the repo, if it is committed), then retry the Ticket.",
  );
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Writes a turn's secrets as `export K='v'` lines to `env` in a new private
 * folder (0700, file 0600). Sandcastle would otherwise pass them as
 * `docker run -e K=V`, where `ps` and `docker inspect` show them.
 */
async function writeSecretsFolder(secrets: Readonly<Record<string, string>>, parent: string): Promise<string> {
  for (const name of Object.keys(secrets)) {
    if (!ENV_NAME.test(name)) throw new Error(`${JSON.stringify(name)} is not a valid environment variable name for a secret`);
  }
  const folder = await mkdtemp(join(parent, "sf-run-env-"));
  await chmod(folder, 0o700);
  const lines = Object.entries(secrets).map(([name, value]) => `export ${name}='${value.replaceAll("'", `'\\''`)}'`);
  await writeFile(join(folder, "env"), `${lines.join("\n")}\n`, { mode: 0o600 });
  return folder;
}

/** The agent, with its command first sourcing the mounted secrets file, so the values never reach any argv. */
function sourcingSecrets(agent: AgentProvider): AgentProvider {
  return {
    ...agent,
    buildPrintCommand(commandOptions) {
      const command = agent.buildPrintCommand(commandOptions);
      return { ...command, command: `. ${SANDBOX_SECRETS_DIR}/env && ${command.command}` };
    },
  };
}

/** Claude Code's `--mcp-config` for the Brain's read-only MCP server, over HTTP. */
function brainMcpConfig(url: string, token: string | undefined): string {
  return JSON.stringify({
    mcpServers: { brain: { type: "http", url, ...(token !== undefined && { headers: { Authorization: `Bearer ${token}` } }) } },
  });
}
