import { join } from "node:path";
import { claudeCode, run as sandcastleRun, type RunOptions, type RunResult, type SandboxProvider } from "@ai-hero/sandcastle";
import { docker, type DockerOptions } from "@ai-hero/sandcastle/sandboxes/docker";
import { EVIDENCE_DIR_VAR } from "@software-factory/foreman";
import type { Sandbox } from "./sandbox.ts";

export interface SandcastleSandboxOptions {
  /** The host clone of a Target Repo (`owner/name`). Sandcastle makes each Run's worktree from it. */
  readonly repoDir: (targetRepo: string) => Promise<string>;
  /** The Docker image with git, gh, Claude Code and Matt Pocock's skills. Default: Sandcastle's `sandcastle:<repo-dir-name>`. */
  readonly imageName?: string;
  /** Env for the agent process, e.g. `CLAUDE_CODE_OAUTH_TOKEN` for subscription billing. */
  readonly agentEnv?: Readonly<Record<string, string>>;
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
}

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
      // The Run's secrets go to this agent process only (ADR-0007); the factory's own settings win on a clash.
      const env = {
        ...invocation.env,
        ...(invocation.evidenceDir !== undefined && { [EVIDENCE_DIR_VAR]: SANDBOX_EVIDENCE_DIR }),
        ...options.agentEnv,
      };
      const sandbox = dockerProvider({
        ...(options.imageName !== undefined && { imageName: options.imageName }),
        ...(invocation.evidenceDir !== undefined && {
          mounts: [{ hostPath: invocation.evidenceDir, sandboxPath: SANDBOX_EVIDENCE_DIR }],
        }),
      });
      const result = await run({
        agent: claudeCode(invocation.model, {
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
            ...(options.brainMcpUrl === undefined ? [] : ["--mcp-config", brainMcpConfig(options.brainMcpUrl, options.brainMcpToken)]),
            ...(options.extraArgs ?? []),
          ],
        }),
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
      return {
        branch: result.branch,
        commits: result.commits.map((commit) => commit.sha),
        ...(sessionId !== undefined && { sessionId }),
      };
    },
  };
}

/** Claude Code's `--mcp-config` for the Brain's read-only MCP server, over HTTP. */
function brainMcpConfig(url: string, token: string | undefined): string {
  return JSON.stringify({
    mcpServers: { brain: { type: "http", url, ...(token !== undefined && { headers: { Authorization: `Bearer ${token}` } }) } },
  });
}
