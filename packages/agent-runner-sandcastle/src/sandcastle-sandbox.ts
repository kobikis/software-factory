import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  claudeCode,
  createSandbox as sandcastleCreateSandbox,
  run as sandcastleRun,
  type AgentProvider,
  type BindMountSandboxHandle,
  type CreateSandboxOptions,
  type RunOptions,
  type RunResult,
  type Sandbox as SandcastleSandboxHandle,
  type SandboxProvider,
} from "@ai-hero/sandcastle";
import { docker, type DockerOptions } from "@ai-hero/sandcastle/sandboxes/docker";
import {
  errorText,
  type CompanionApp,
  type CompanionBoot,
  EVIDENCE_DIR_VAR,
  FINISH_CHECK_BASE_BRANCH_VAR,
  FINISH_CHECK_COMMAND_VAR,
  FINISH_CHECK_CRITERIA_VAR,
  FINISH_CHECK_DIFF_RULES_VAR,
  FINISH_CHECK_FAILED_FIRST_VAR,
  FINISH_CHECK_LINT_COMMAND_VAR,
  FINISH_CHECK_LINT_TIMEOUT_VAR,
  FINISH_CHECK_PASSED_AT_VAR,
  FINISH_CHECK_PASSED_COMMAND_VAR,
  FINISH_CHECK_PASSED_TREE_VAR,
  FINISH_CHECK_TIMEOUT_VAR,
  passDiffArgs,
  passHistoryArgs,
  readOnlyRepoPath,
  type ReadOnlyRepo,
  type SyncStep,
  timeLimitWords,
} from "@software-factory/foreman";
import { quietGit } from "@software-factory/repo-git";
import { secondVendorAgent } from "./codex-agent.ts";
import { CLONE_LOCKS, type CloneLocks } from "./clone-locks.ts";
import { keepPlainWork, SKILLS_PLUGIN_ID } from "./plain-session.ts";
import type { FactorySandboxes } from "./factory-sandboxes.ts";
import {
  cpusForSandbox,
  DEFAULT_SANDBOX_LIMITS,
  hardenedDockerOptions,
  hostAgentUser,
  NO_NEW_PRIVILEGES,
  refuseForbiddenMounts,
  refusingForbiddenMounts,
  shellQuote,
  withNoNewPrivileges,
  type AgentUser,
  type SandboxLimits,
} from "./sandbox-hardening.ts";
import type { LockedSandboxNetwork, OpenMcpGateway } from "./sandbox-network.ts";
import {
  CompanionDown,
  SandboxRefused,
  SandboxStartFailed,
  SessionLost,
  WorkNotKept,
  type BranchWork,
  type Sandbox,
  type SandboxCommand,
  type SandboxCommandResult,
  type SandboxStep,
  type SandboxStepResult,
  type SandboxInvocation,
} from "./sandbox.ts";
import { useSandcastleGit } from "./sandcastle-git.ts";
import { syncCommand, syncHook } from "./sync-at-start.ts";

export interface SandcastleSandboxOptions {
  /** The host clone of a Target Repo (`owner/name`). Sandcastle makes each Run's worktree from it. */
  readonly repoDir: (targetRepo: string) => Promise<string>;
  /** How many processes, how much memory and how many CPUs each sandbox may use. Default: `DEFAULT_SANDBOX_LIMITS`. */
  readonly limits?: SandboxLimits;
  /** How many CPUs Docker has, for `limits` that name none: asked before a sandbox starts, until it answers. Default: nobody asks. */
  readonly dockerCpus?: () => Promise<number | undefined>;
  /** The uid:gid the agent runs as in the sandbox, never root. Default: the factory's own user. */
  readonly agentUser?: AgentUser;
  /** The owner's home folder, which no sandbox may mount, nor the credentials in it. Default: the OS's. */
  readonly home?: string;
  /** Secret env for the agent process, e.g. `CLAUDE_CODE_OAUTH_TOKEN` for subscription billing. Passed like the Run's secrets. */
  readonly agentEnv?: Readonly<Record<string, string>>;
  /** Where each turn's private secrets folder is made and removed again. Default: the OS temp folder. */
  readonly secretsDir?: string;
  /** Where each turn's read-only copies of other repos are checked out and removed again. Default: the OS temp folder. */
  readonly readOnlyReposDir?: string;
  /** More `claude --print` flags, e.g. `["--plugin-dir", "/opt/skills"]`. */
  readonly extraArgs?: readonly string[];
  /** The Brain's MCP server as the sandbox reaches it, e.g. `http://host.docker.internal:3000/api/mcp`. Agents search the Brain through it. */
  readonly brainMcpUrl?: string;
  /** The MCP server's bearer token; it opens the read-only MCP server and nothing else. */
  readonly brainMcpToken?: string;
  /**
   * The locked sandbox network (ADR-0012): every sandbox joins its internal
   * Docker network, reaches the outside only through the sandbox gateway,
   * and holds the gateway's placeholders instead of the factory's tokens. No
   * sandbox starts while the gateway is down. Without it, sandboxes use
   * Docker's default network, as with FACTORY_SANDBOX_EGRESS=open; the factory
   * always passes it otherwise (`sandcastleAgentRunnerFromEnv`).
   */
  readonly network?: LockedSandboxNetwork;
  /**
   * With FACTORY_SANDBOX_EGRESS=open (no `network`): the gateway a Run's MCP
   * connections are still reached through (ADR-0023). Without it, and
   * without `network`, Runs get no connection.
   */
  readonly mcpGateway?: OpenMcpGateway;
  /** A turn with no output for this long fails (the spec's 20-minute stall). */
  readonly idleTimeoutSeconds?: number;
  /** Sandcastle's `run()`; tests stand in a recording one. */
  readonly run?: (options: RunOptions) => Promise<RunResult>;
  /** Where Claude Code's sessions are kept on the host and copied from a sandbox; tests stand in their own. Default: Sandcastle's. */
  readonly sessions?: Pick<NonNullable<AgentProvider["sessionStorage"]>, "existsOnHost" | "captureToHost">;
  /** Sandcastle's Docker provider; tests stand in a recording one. */
  readonly docker?: (options: DockerOptions) => SandboxProvider;
  /** The files these commits changed in the host clone at `cwd`. Default: `git diff-tree` per commit. */
  readonly changedFiles?: (cwd: string, commits: readonly string[]) => Promise<readonly string[]>;
  /** Runs git in a host folder and returns its stdout; tests stand in a scripted one. */
  readonly git?: (cwd: string, args: readonly string[]) => Promise<string>;
  /** Locks on each clone's worktrees. Default: the process's own `CLONE_LOCKS`, shared by every sandbox. */
  readonly locks?: CloneLocks;
  /** Sandcastle's `createSandbox()`, for commands; tests stand in a recording one. */
  readonly createSandbox?: (options: CreateSandboxOptions) => Promise<SandcastleSandboxHandle>;
  /**
   * Removes a command's throwaway branch from the host clone at `cwd`, and
   * its worktree if Sandcastle kept it. Default: `git worktree remove --force`
   * and `git branch -D`.
   */
  readonly discardBranch?: (cwd: string, branch: string, worktree: string | undefined) => Promise<void>;
  /**
   * The factory's sandbox containers: each one is marked as this factory's,
   * this process's and its Run's when it starts, removed when the factory is
   * told to stop, and `stopLeftovers` stops those an earlier process left.
   * Without it, containers are unmarked and nothing is stopped.
   */
  readonly sandboxes?: FactorySandboxes;
}

/** The most of a Run's diff the Supervisor is ever handed; its own budget trims it further. */
export const MAX_INSPECTED_DIFF = 200_000;

/** The most of a command's output kept: its end. */
export const MAX_COMMAND_OUTPUT = 64_000;

/** The exit status of `timeout` when it stopped the command at its limit. */
const TIMED_OUT = 124;

/** The most of git's output read at once: a pass's whole diff, for the Diff check. Past it, reading fails. */
export const MAX_GIT_OUTPUT = 64 * 1024 * 1024;

/** The factory's own git on the host: never plain `git`, since agents wrote what it reads. */
const hostGit = (cwd: string, args: readonly string[]): Promise<string> => quietGit(cwd, args, { maxBuffer: MAX_GIT_OUTPUT });

/**
 * The host hook a conflict pass's worktree starts with (Sandcastle's
 * `onWorktreeReady`, run by the shell in the worktree before the sandbox and
 * the agent start): `git merge --no-commit` of `branch`, the Order's
 * Integration Branch, with any conflicts left in place for the agent. It
 * succeeds on a clean merge (staged, not committed) and on a conflicted one,
 * leaves a merge already in progress (a kept worktree) alone, and fails when
 * the merge can't start at all, which fails the turn before its agent starts.
 */
export function conflictMergeCommand(branch: string): string {
  const ref = shellQuote(`refs/heads/${branch}`);
  return [
    "git rev-parse -q --verify MERGE_HEAD >/dev/null",
    `git -c user.name='Software Factory' -c user.email=factory@software-factory.invalid merge --no-commit --no-ff ${ref}`,
    'test -n "$(git diff --ignore-submodules=dirty --name-only --diff-filter=U)"',
  ].join(" || ");
}

/**
 * The commits of a conflict pass's turn that are its own: those on `branch`
 * that `merged` (the branch its merge brought in) doesn't have. The merge
 * makes `merged`'s commits reachable from the Run's branch, and Sandcastle
 * lists every commit that became reachable.
 */
async function ownCommits(
  git: (cwd: string, args: readonly string[]) => Promise<string>,
  cwd: string,
  branch: string,
  merged: string,
  commits: readonly string[],
): Promise<readonly string[]> {
  const own = new Set((await git(cwd, ["rev-list", `refs/heads/${branch}`, "--not", `refs/heads/${merged}`, "--"])).split("\n").filter((sha) => sha !== ""));
  return commits.filter((sha) => own.has(sha));
}

/**
 * Removes a closed sandbox's worktree from the host clone, as Sandcastle's
 * own tidy-up would: only when it's clean (Sandcastle keeps uncommitted work).
 * Unlike Sandcastle's, it never fails. While another sandbox runs on the
 * clone, git deletes the worktree's folder but not its git folder
 * (`.git/worktrees/<id>`): Sandcastle 0.18.0 mounts every worktree's git
 * folder into each sandbox it starts, and Docker Desktop won't let the host
 * delete a folder a running container mounts ("failed to delete
 * '…/.git/worktrees/<id>': Permission denied"). That empty folder is left for
 * the next `git worktree prune` (Sandcastle's, at the start of every Run).
 * Sandcastle then finds no worktree to check and leaves it be.
 */
async function removeCleanWorktree(cwd: string, worktree: string): Promise<void> {
  try {
    if ((await hostGit(worktree, ["status", "--porcelain"])).trim() !== "") return;
    await hostGit(cwd, ["worktree", "remove", "--force", worktree]);
  } catch {
    // Left to Sandcastle's own check, or to the next prune.
  }
}

/** Removes a command's throwaway worktree (if kept) and branch from the host clone; whatever is already gone is fine. */
async function discardHostBranch(cwd: string, branch: string, worktree: string | undefined): Promise<void> {
  const git = (args: readonly string[]) => hostGit(cwd, args).catch(() => undefined);
  if (worktree !== undefined) await git(["worktree", "remove", "--force", worktree]);
  await git(["worktree", "prune"]);
  await git(["branch", "-D", branch]);
}

/**
 * A Run's branch's changes against its base, committed or not: read in the
 * branch's Sandcastle worktree if it has one, else from the branch itself.
 */
export async function inspectBranch(
  git: (cwd: string, args: readonly string[]) => Promise<string>,
  cwd: string,
  work: { readonly branch: string; readonly baseBranch?: string },
): Promise<BranchWork> {
  if (work.baseBranch === undefined) return {};
  const worktrees = await git(cwd, ["worktree", "list", "--porcelain"]);
  const worktree = worktrees
    .split("\n\n")
    .map((block) => ({ path: /^worktree (.+)$/m.exec(block)?.[1], branch: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] }))
    .find((candidate) => candidate.branch === work.branch)?.path;
  // In the worktree, the diff against the base covers uncommitted work too; without one, only the branch's commits.
  const range = worktree === undefined ? [`${work.baseBranch}...${work.branch}`] : [work.baseBranch];
  const where = worktree ?? cwd;
  const [names, untracked, diff] = await Promise.all([
    git(where, ["diff", "--name-only", ...range]),
    worktree === undefined ? Promise.resolve("") : git(where, ["ls-files", "--others", "--exclude-standard"]),
    git(where, ["diff", ...range]),
  ]);
  const changedFiles = [...new Set([...names.split("\n"), ...untracked.split("\n")].filter((path) => path !== ""))];
  return { changedFiles, diff: diff.length > MAX_INSPECTED_DIFF ? diff.slice(0, MAX_INSPECTED_DIFF) : diff };
}

/**
 * What the image's finish-check Stop hook reads from Claude Code's
 * environment, none of it secret: an Implementer's test command and time
 * limit (and its failed-first command and its Lint command with Lint's own
 * time limit, if the Run Recipe has them, and the
 * tree an earlier pass of the Ticket passed the tests on, if one did), and for its checks before the tests, the Integration Branch, the
 * Diff check's rules and the Ticket's acceptance criteria count.
 */
export function finishCheckEnv(
  invocation: Pick<SandboxInvocation, "finishCheck" | "baseBranch" | "diffCheck" | "criteriaCount">,
): Record<string, string> {
  return {
    ...(invocation.finishCheck !== undefined && {
      [FINISH_CHECK_COMMAND_VAR]: invocation.finishCheck.command,
      [FINISH_CHECK_TIMEOUT_VAR]: String(invocation.finishCheck.timeoutSeconds),
      ...(invocation.finishCheck.failedFirstCommand !== undefined && { [FINISH_CHECK_FAILED_FIRST_VAR]: invocation.finishCheck.failedFirstCommand }),
      ...(invocation.finishCheck.lint !== undefined && {
        [FINISH_CHECK_LINT_COMMAND_VAR]: invocation.finishCheck.lint.command,
        [FINISH_CHECK_LINT_TIMEOUT_VAR]: String(invocation.finishCheck.lint.timeoutSeconds),
      }),
      ...(invocation.finishCheck.passedTree !== undefined && {
        [FINISH_CHECK_PASSED_TREE_VAR]: invocation.finishCheck.passedTree.tree,
        [FINISH_CHECK_PASSED_COMMAND_VAR]: invocation.finishCheck.passedTree.command,
        [FINISH_CHECK_PASSED_AT_VAR]: invocation.finishCheck.passedTree.at,
      }),
    }),
    ...(invocation.diffCheck !== undefined &&
      invocation.baseBranch !== undefined && {
        [FINISH_CHECK_BASE_BRANCH_VAR]: invocation.baseBranch,
        [FINISH_CHECK_DIFF_RULES_VAR]: JSON.stringify(invocation.diffCheck),
        ...(invocation.criteriaCount !== undefined && invocation.criteriaCount > 0 && { [FINISH_CHECK_CRITERIA_VAR]: String(invocation.criteriaCount) }),
      }),
  };
}

/**
 * Every file the commits changed, by asking git in the host clone. A rename
 * counts as changing both its old and its new path (`--no-renames`, whatever
 * the clone's git config says), as `GitRepo.changedFiles` reads it: moving a
 * file out of a folder a Run may not edit changes that folder.
 */
export async function gitChangedFiles(cwd: string, commits: readonly string[]): Promise<readonly string[]> {
  const files = new Set<string>();
  for (const sha of commits) {
    const stdout = await hostGit(cwd, ["diff-tree", "--no-commit-id", "--name-only", "-r", "--root", "--no-renames", sha]);
    for (const path of stdout.split("\n")) if (path !== "") files.add(path);
  }
  return [...files];
}

/** Where a turn's secrets folder is mounted, read-only, inside the sandbox. */
export const SANDBOX_SECRETS_DIR = "/run/factory-env";

/** Where a Run's evidence folder is mounted inside the sandbox, which EVIDENCE_DIR names for the agent. */
export const SANDBOX_EVIDENCE_DIR = "/home/agent/evidence";

/** Where a Run's Skills from the Skill Library are mounted read-only in its sandbox, as the `library` plugin. */
export const SANDBOX_LIBRARY_DIR = "/opt/library";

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
 * in Docker, in the invocation's image (chosen per Run, ADR-0018), with one iteration, on the Run's named branch (never `head`, which
 * would write to the owner's working copy). Sessions are captured to the host
 * by default, which `resumeSession` needs.
 */
export function sandcastleSandbox(options: SandcastleSandboxOptions): Sandbox {
  const run =
    options.run ??
    (async (runOptions: RunOptions) => {
      await useSandcastleGit();
      return sandcastleRun(runOptions);
    });
  const createSandbox =
    options.createSandbox ??
    (async (createOptions: CreateSandboxOptions) => {
      await useSandcastleGit();
      return sandcastleCreateSandbox(createOptions);
    });
  const dockerProvider = options.docker ?? docker;
  const locks = options.locks ?? CLONE_LOCKS;
  const home = options.home ?? homedir();
  const limits = options.limits ?? DEFAULT_SANDBOX_LIMITS;
  /** How many CPUs Docker said it has. */
  let cpusOfDocker: number | undefined;
  /**
   * Sandcastle's Docker provider for one sandbox with these mounts, hardened
   * (sandbox-hardening.ts): refused straight away when its mounts would expose
   * the owner's home, credentials or the Docker socket, and when it starts if
   * Sandcastle's own mounts would. `refusal` is that refusal, however Sandcastle reports it.
   * `joining` is another container's network (`container:<name>`) the sandbox shares instead of its own.
   */
  async function hardenedDocker(imageName: string, mounts: NonNullable<DockerOptions["mounts"]> = [], runId?: string, joining?: string) {
    if (limits.cpus === undefined) cpusOfDocker ??= await options.dockerCpus?.();
    const hardening = hardenedDockerOptions({ ...limits, cpus: limits.cpus ?? cpusForSandbox(cpusOfDocker) }, options.agentUser ?? hostAgentUser());
    await refuseForbiddenMounts(
      mounts.map((mount) => mount.hostPath),
      home,
    );
    // Listens for the factory being told to stop before Sandcastle's own hook (which its run() adds with the
    // worktree, before the sandbox, and which ends the process once it has removed sandboxes one at a time).
    options.sandboxes?.starting();
    let refusal: SandboxRefused | undefined;
    // `docker run -e`, which `docker inspect` shows, so nothing secret: where each tool reaches the outside when
    // locked, and the marks that say the container is this factory's (factory-sandboxes.ts).
    const env = { ...options.network?.env, ...options.sandboxes?.env(runId) };
    // Locked: the internal network. Beside a Verifier's Companions: theirs, which is on it.
    const network = joining ?? options.network?.name;
    const provider = dockerProvider({
      imageName,
      ...(mounts.length > 0 && { mounts }),
      ...hardening,
      ...(network !== undefined && { network }),
      ...(Object.keys(env).length > 0 && { env }),
    });
    const refusing = refusingForbiddenMounts(lockingWorktree(provider), home, (refused) => (refusal = refused));
    return { provider: options.sandboxes === undefined ? refusing : trackedBy(refusing, options.sandboxes), refusal: () => refusal };
  }
  /**
   * A Second-vendor Reviewer's turn (ADR-0024): Codex with a key of its own
   * at the gateway, and nothing else in its environment. No Brain, Skills,
   * MCP connections, secrets, Companions or other repos: what it reads goes to
   * another company.
   */
  async function secondVendorTurn(invocation: SandboxInvocation, vendor: NonNullable<SandboxInvocation["secondVendor"]>) {
    const cwd = await options.repoDir(invocation.targetRepo);
    await refuseSandcastleEnvFile(cwd);
    if (options.network === undefined) throw new SandboxRefused("A Second-vendor Reviewer runs only behind the locked sandbox network, whose gateway adds its key.");
    const admitted = options.network.admitSecondVendor(vendor, vendor.onCost, invocation.maxBudgetUsd);
    if (admitted === undefined) throw new SandboxRefused("The factory has no OpenAI API key, so the Second-vendor Reviewer was not started.");
    let secretsFolder: string | undefined;
    try {
      secretsFolder = await writeSecretsFolder(admitted.agentEnv, options.secretsDir ?? tmpdir());
      const { runId, targetRepo, image, branch, baseBranch, model, prompt, readOnly, sync, signal, onStreamEvent } = invocation;
      const alone = {
        targetRepo,
        image,
        branch,
        model,
        prompt,
        appendSystemPrompt: "",
        signal,
        onStreamEvent,
        ...(runId !== undefined && { runId }),
        ...(baseBranch !== undefined && { baseBranch }),
        ...(readOnly !== undefined && { readOnly }),
        ...(sync !== undefined && { sync }),
      };
      return await turn(alone, cwd, secretsFolder, undefined, [], [], secondVendorAgent(model, admitted.baseUrl));
    } finally {
      admitted.release();
      if (secretsFolder !== undefined) await rm(secretsFolder, { recursive: true, force: true });
    }
  }

  return {
    async invoke(invocation) {
      // Fails closed: no sandbox starts while the gateway, its only way out, is down.
      await options.network?.ready();
      if (invocation.secondVendor !== undefined) return secondVendorTurn(invocation, invocation.secondVendor);
      refuseUnlockingSecrets(invocation.env ?? {}, options.network);
      const cwd = await options.repoDir(invocation.targetRepo);
      await refuseSandcastleEnvFile(cwd);
      // The Run's own Claude credential (the one it started with): locked, the gateway holds it for a key of this
      // turn's own, released when the turn ends; open, the agent gets it in place of the env file's.
      const claude = invocation.claude;
      const admitted = claude !== undefined ? options.network?.admit(claude, invocation.runId) : undefined;
      let mcp: Awaited<ReturnType<typeof mcpTurn>>;
      let secretsFolder: string | undefined;
      try {
        // Its MCP connections go through the gateway, with this turn's key, which names the Run (ADR-0023).
        // Inside the try: the turn's key is released however setting them up ends.
        mcp = await mcpTurn(invocation, admitted?.agentEnv.FACTORY_GATEWAY_TOKEN);
        // The Run's secrets go to this agent process only (ADR-0007); the factory's own settings win on a clash, and
        // when locked, the gateway's placeholders win over both (ADR-0012).
        const own = options.network === undefined && claude !== undefined ? { ...withoutClaude(options.agentEnv), [claude.name]: claude.value } : options.agentEnv;
        const secrets = { ...invocation.env, ...own, ...(admitted?.agentEnv ?? options.network?.agentEnv) };
        // Locked, the network knows the admitted turn's credential too, so a Run's secret holding it is refused.
        refuseFactoryCredentials(secrets, options.network);
        secretsFolder = Object.keys(secrets).length > 0 ? await writeSecretsFolder(secrets, options.secretsDir ?? tmpdir()) : undefined;
        // Other repos the agent reads are checked out first, and removed once the turn is over, however it ends.
        const readOnly = await checkOutReadOnly(invocation.readOnlyRepos ?? []);
        try {
          // A Verifier's Companion repos come up first, and go once the turn is over, however it ends.
          const companions = await startCompanions(invocation.companions ?? [], invocation.runId);
          try {
            return await turn(invocation, cwd, secretsFolder, companions.network, readOnly.mounts, mcp?.servers);
          } finally {
            await companions.stop();
          }
        } finally {
          await readOnly.remove();
        }
      } finally {
        mcp?.release();
        admitted?.release();
        // Nothing of the turn's secrets stays on disk, production credentials least of all.
        if (secretsFolder !== undefined) await rm(secretsFolder, { recursive: true, force: true });
      }
    },
    async inspect(work) {
      return inspectBranch(options.git ?? hostGit, await options.repoDir(work.targetRepo), work);
    },
    async passDiff(work) {
      const git = options.git ?? hostGit;
      const cwd = await options.repoDir(work.targetRepo);
      const [diff, history] = await Promise.all([git(cwd, passDiffArgs(work)), git(cwd, passHistoryArgs(work))]);
      return { diff, history };
    },
    async stopLeftovers() {
      await options.sandboxes?.stopLeftovers();
    },
    async runCommand(command) {
      await options.network?.ready();
      const cwd = await options.repoDir(command.targetRepo);
      await refuseSandcastleEnvFile(cwd);
      return runCommandIn(command, cwd);
    },
    async startApp(app) {
      await options.network?.ready();
      let up: Awaited<ReturnType<typeof startApp>>;
      try {
        up = await startApp({ ...app, repo: app.targetRepo, called: app.targetRepo });
      } catch (error) {
        if (!(error instanceof AppDown)) throw error;
        return { healthy: false, reason: error.message, ...(error.output !== "" && { output: error.output }) };
      }
      await up.stop().catch((failure: unknown) => console.error(`The factory could not stop ${app.targetRepo}'s sandbox`, failure));
      return { healthy: true };
    },
  };

  /**
   * The turn's MCP connections as Claude Code reaches them: one server each at
   * the gateway's `/mcp/<name>`, with a key of the turn's own for its Run.
   * Locked, the network's admitted key; open, a key of the MCP-only gateway's,
   * released when the turn ends. None when the Run has none, or when the
   * open gateway can't start (the turn then runs without them).
   */
  async function mcpTurn(
    invocation: SandboxInvocation,
    lockedKey: string | undefined,
  ): Promise<{ readonly servers: readonly McpServerEntry[]; release(): void } | undefined> {
    const names = invocation.mcpConnections ?? [];
    if (names.length === 0 || invocation.runId === undefined) return undefined;
    if (options.network !== undefined) {
      if (lockedKey === undefined) return undefined;
      const network = options.network;
      return { servers: names.map((name) => ({ name, url: network.mcpUrl(name), key: lockedKey })), release: () => {} };
    }
    const gateway = options.mcpGateway;
    if (gateway === undefined) return undefined;
    try {
      await gateway.ready();
    } catch (error) {
      console.warn(`The gateway for Runs' MCP connections isn't running, so this turn has none: ${errorText(error)}`);
      return undefined;
    }
    const admitted = gateway.admit(invocation.runId);
    return { servers: names.map((name) => ({ name, url: gateway.mcpUrl(name), key: admitted.key })), release: admitted.release };
  }

  /**
   * One command in a sandbox of `command.image` (the one the repo's Runs start in), with no agent and none of
   * the factory's or a Run's secrets: `exec` gets no environment, and the
   * sandbox no mounts. Its worktree is on a throwaway branch, removed after.
   */
  async function runCommandIn(command: SandboxCommand, cwd: string): Promise<SandboxCommandResult> {
    const sandbox = await hardenedDocker(command.image);
    const lock = cloneLock(locks, cwd, () => false);
    await lock.take();
    let preserved: string | undefined;
    try {
      let handle: SandcastleSandboxHandle;
      try {
        handle = await createSandbox({
          branch: command.branch,
          baseBranch: command.baseBranch,
          sandbox: holdingCloneLock(sandbox.provider, lock),
          cwd,
        });
      } catch (error) {
        const refusal = sandbox.refusal();
        if (refusal !== undefined) throw refusal;
        throw new SandboxStartFailed(`The sandbox failed to start, before the command ran: ${errorText(error)}`, { cause: error });
      }
      try {
        const step = async (run: SandboxStep): Promise<SandboxStepResult> => {
          const limit = Math.max(1, Math.round(run.timeoutSeconds));
          const ran = await handle.exec(`${NO_NEW_PRIVILEGES} timeout --kill-after=10 ${limit} sh -c ${shellQuote(run.command)} 2>&1`);
          const output = `${ran.stdout}${ran.stderr}`.slice(-MAX_COMMAND_OUTPUT);
          return { exitCode: ran.exitCode, output, ...(ran.exitCode === TIMED_OUT && { timedOut: true }) };
        };
        if (command.before === undefined) return await step(command);
        const before = await step(command.before);
        if (before.exitCode !== 0 || before.timedOut === true) return { before };
        return { before, ...(await step(command)) };
      } finally {
        preserved = (await handle.close()).preservedWorktreePath;
      }
    } finally {
      await lock.take();
      try {
        await (options.discardBranch ?? discardHostBranch)(cwd, command.branch, preserved);
      } finally {
        lock.release();
      }
    }
  }

  /**
   * A Verifier turn's Companion repos (#203), each started in turn by
   * `startCompanion`: the first on the sandbox network, the others in its
   * network, which the turn's sandbox then joins too, so every Companion's app
   * is on `localhost:<port>` for the Verifier, as for each other. `network`
   * is that network (none without Companions); `stop` stops them, the last
   * started first. When one doesn't come up, those already up are stopped.
   */
  async function startCompanions(
    companions: readonly CompanionApp[],
    runId: string | undefined,
  ): Promise<{ readonly network: string | undefined; stop(): Promise<void> }> {
    const started: (() => Promise<void>)[] = [];
    const stop = async () => {
      for (const stopOne of started.reverse()) {
        await stopOne().catch((error: unknown) => console.error("The factory could not stop a Companion repo's sandbox", error));
      }
    };
    let network: string | undefined;
    try {
      for (const companion of companions) {
        const app = await startCompanion(companion, runId, network);
        started.push(app.stop);
        network ??= `container:${app.container}`;
      }
    } catch (error) {
      await stop();
      throw error;
    }
    return { network, stop };
  }

  /**
   * One Companion repo's app, as `startApp` starts it, on a throwaway branch
   * cut from `companion.ref` or else its default branch, healthy once
   * something listens on its port too. Rejects with `CompanionDown` (after
   * stopping it) when the app doesn't come up.
   */
  async function startCompanion(
    companion: CompanionApp,
    runId: string | undefined,
    joining: string | undefined,
  ): Promise<{ readonly container: string; stop(): Promise<void> }> {
    const called = `The Companion repo ${companion.repo}`;
    let app: Awaited<ReturnType<typeof startApp>>;
    try {
      app = await startApp({ ...companion, called, branch: `sf-companion/${runId ?? "turn"}-${randomUUID().slice(0, 8)}`, runId, joining });
    } catch (error) {
      if (!(error instanceof AppDown)) throw error;
      throw new CompanionDown(`${called}'s ${error.message}, so the Verifier didn't start.${error.output === "" ? "" : ` The end of its output:\n\n${error.output.slice(-COMPANION_OUTPUT)}`}`);
    }
    const { container, stop } = app;
    if (container === undefined) {
      await stop().catch((failure: unknown) => console.error(`The factory could not stop ${companion.repo}'s sandbox`, failure));
      throw new SandboxStartFailed(`${called}'s sandbox has no name, so the Verifier's sandbox can't share its network.`);
    }
    return { container, stop };
  }

  /**
   * A repo's app, with no agent: a sandbox of its own image on `app.branch`,
   * a throwaway branch of its clone; Boot started in the background, then
   * Seed, then its health check tried until it passes, within its time limit.
   * It gets only its own dev secrets, from a private file only its sandbox
   * mounts. Resolves once the app is up, until `stop`. When it doesn't come
   * up, rejects after stopping it: with `AppDown` when that is the app's
   * doing, with `SandboxStartFailed` when its sandbox didn't start.
   */
  async function startApp(app: AppToStart): Promise<{ readonly container: string | undefined; stop(): Promise<void> }> {
    const secrets = app.secrets ?? {};
    refuseUnlockingSecrets(secrets, options.network);
    refuseFactoryCredentials(secrets, options.network);
    const cwd = await options.repoDir(app.repo);
    await refuseSandcastleEnvFile(cwd);
    let baseBranch: string;
    try {
      const base = await branchBase(options.git ?? hostGit, cwd, app.ref);
      baseBranch = app.commit ?? base;
    } catch (error) {
      throw new SandboxStartFailed(`${app.called}'s default branch couldn't be brought up to date: ${errorText(error)}`, { cause: error });
    }
    const secretsFolder = Object.keys(secrets).length > 0 ? await writeSecretsFolder(secrets, options.secretsDir ?? tmpdir()) : undefined;
    const mounts = secretsFolder === undefined ? [] : [{ hostPath: secretsFolder, sandboxPath: SANDBOX_SECRETS_DIR, readonly: true }];
    const lock = cloneLock(locks, cwd, () => false);
    let handle: SandcastleSandboxHandle | undefined;
    let container: string | undefined;
    const stop = async () => {
      let preserved: string | undefined;
      try {
        if (handle !== undefined) preserved = (await handle.close()).preservedWorktreePath;
      } finally {
        await lock.take();
        try {
          await (options.discardBranch ?? discardHostBranch)(cwd, app.branch, preserved);
        } finally {
          lock.release();
          if (secretsFolder !== undefined) await rm(secretsFolder, { recursive: true, force: true });
        }
      }
    };
    try {
      const sandbox = await hardenedDocker(app.image, mounts, app.runId, app.joining);
      await lock.take();
      try {
        handle = await createSandbox({
          branch: app.branch,
          baseBranch,
          sandbox: holdingCloneLock(naming(sandbox.provider, (name) => (container = name)), lock),
          cwd,
        });
      } catch (error) {
        const refusal = sandbox.refusal();
        if (refusal !== undefined) throw refusal;
        throw new SandboxStartFailed(`${app.called}'s sandbox failed to start: ${errorText(error)}`, { cause: error });
      }
      await bootApp(handle, app, secretsFolder !== undefined);
    } catch (error) {
      await stop().catch((failure: unknown) => console.error(`The factory could not stop ${app.repo}'s sandbox`, failure));
      throw error;
    }
    return { container, stop };
  }

  /**
   * A turn's read-only repos (#204, #208): each checked out on the host as a
   * detached worktree of its clone (under the clone's lock, as Sandcastle
   * makes its own), at its commit, else its branch, else its default branch
   * fetched now, in a folder of its own, and mounted read-only at
   * `readOnlyRepoPath(repo)`. `remove` removes them all. When one can't be
   * checked out, those already are removed and the turn fails to start.
   */
  async function checkOutReadOnly(repos: readonly ReadOnlyRepo[]): Promise<{
    readonly mounts: NonNullable<DockerOptions["mounts"]>;
    remove(): Promise<void>;
  }> {
    const git = options.git ?? hostGit;
    const copies: { readonly cwd: string; readonly folder: string; readonly path: string }[] = [];
    const remove = async () => {
      for (const { cwd, folder, path } of [...copies].reverse()) {
        const lock = cloneLock(locks, cwd, () => false);
        await lock.take();
        try {
          await git(cwd, ["worktree", "remove", "--force", path]).catch((error: unknown) =>
            console.error(`The factory could not remove the read-only copy ${path}`, error),
          );
        } finally {
          lock.release();
          await rm(folder, { recursive: true, force: true });
        }
      }
    };
    try {
      for (const readOnly of repos) {
        const cwd = await options.repoDir(readOnly.repo);
        const folder = await mkdtemp(join(options.readOnlyReposDir ?? tmpdir(), "sf-read-only-"));
        const path = join(folder, "repo");
        const lock = cloneLock(locks, cwd, () => false);
        try {
          const at = readOnly.commit ?? (await branchBase(git, cwd, readOnly.branch));
          await lock.take();
          await git(cwd, ["worktree", "add", "--detach", path, at]);
        } catch (error) {
          await rm(folder, { recursive: true, force: true });
          throw new SandboxStartFailed(`The read-only copy of ${readOnly.repo} couldn't be checked out: ${errorText(error)}`, { cause: error });
        } finally {
          lock.release();
        }
        copies.push({ cwd, folder, path });
      }
    } catch (error) {
      await remove();
      throw error;
    }
    return {
      mounts: repos.map((readOnly, index) => ({ hostPath: copies[index]!.path, sandboxPath: readOnlyRepoPath(readOnly.repo), readonly: true })),
      remove,
    };
  }

  /**
   * Where a Run without a base branch (a PM, Retro or Onboarding Run) starts:
   * its repo's default branch as its host has it now, fetched first. The
   * clone's own checkout stays at the commit it was cloned at, which may be
   * weeks old. A turn that goes on in its session has its branch already.
   * Undefined for a clone without a remote default branch: its HEAD.
   */
  async function freshBase(invocation: SandboxInvocation, cwd: string): Promise<string | undefined> {
    if (invocation.resumeSession !== undefined) return undefined;
    try {
      const base = await branchBase(options.git ?? hostGit, cwd, undefined);
      return base === "HEAD" ? undefined : base;
    } catch (error) {
      throw new SandboxStartFailed(`${invocation.targetRepo}'s default branch couldn't be brought up to date: ${errorText(error)}`, { cause: error });
    }
  }

  async function turn(
    invocation: SandboxInvocation,
    cwd: string,
    secretsFolder: string | undefined,
    joining?: string,
    readOnlyMounts: NonNullable<DockerOptions["mounts"]> = [],
    mcpServers: readonly McpServerEntry[] = [],
    /** Another vendor's agent to run instead of Claude Code. */
    otherAgent?: AgentProvider,
  ) {
    const env = {
      ...(invocation.evidenceDir !== undefined && { [EVIDENCE_DIR_VAR]: SANDBOX_EVIDENCE_DIR }),
      ...finishCheckEnv(invocation),
    };
    const mounts = [
      ...(invocation.evidenceDir !== undefined ? [{ hostPath: invocation.evidenceDir, sandboxPath: SANDBOX_EVIDENCE_DIR }] : []),
      ...(secretsFolder !== undefined ? [{ hostPath: secretsFolder, sandboxPath: SANDBOX_SECRETS_DIR, readonly: true }] : []),
      ...(invocation.pluginDir !== undefined ? [{ hostPath: invocation.pluginDir, sandboxPath: SANDBOX_LIBRARY_DIR, readonly: true }] : []),
      ...readOnlyMounts,
    ];
    const sandbox = await hardenedDocker(invocation.image, mounts, invocation.runId, joining);
    const chosen = otherAgent ?? claudeCode(invocation.model, {
      ...(Object.keys(env).length > 0 && { env }),
      ...(invocation.maxBudgetUsd !== undefined && { maxBudgetUsd: invocation.maxBudgetUsd }),
      // Deny rules hold even with skipped permission prompts. Only the Foreman lands work, on the host.
      config: {
        permissions: {
          deny: [...FORBIDDEN_TO_AGENTS, ...(invocation.readOnly === true ? FORBIDDEN_TO_READ_ONLY_RUNS : []), ...(options.network?.deniedTools ?? [])],
        },
        ...(invocation.plain === true && { enabledPlugins: { [SKILLS_PLUGIN_ID]: false } }),
      },
      extraArgs:
        invocation.plain === true
          ? // No MCP server at all, whatever the image or the repo configures.
            ["--strict-mcp-config"]
          : [
              "--append-system-prompt",
              invocation.appendSystemPrompt,
              // The finish-check hook's reports reach the runner as `hook_response` lines in the stream.
              "--include-hook-events",
              ...(options.brainMcpUrl === undefined && mcpServers.length === 0 ? [] : ["--mcp-config", mcpConfig(options.brainMcpUrl, options.brainMcpToken, mcpServers)]),
              // The Run's Skills from the Skill Library: available by description, never forced into the prompt.
              ...(invocation.pluginDir === undefined ? [] : ["--plugin-dir", SANDBOX_LIBRARY_DIR]),
              ...(options.extraArgs ?? []),
            ],
    });
    const sessions = otherAgent !== undefined ? undefined : (options.sessions ?? chosen.sessionStorage);
    // Told apart from a sandbox that fails to start, which would lose what the turn is resumed with.
    if (invocation.resumeSession !== undefined && sessions !== undefined && !(await sessions.existsOnHost(cwd, invocation.resumeSession))) {
      throw new SessionLost(`Claude Code's session ${invocation.resumeSession} isn't on the host.`);
    }
    const baseBranch = invocation.baseBranch ?? (await freshBase(invocation, cwd));
    // The clone's lock is held from the start of run() until the Run's worktree is registered (the sandbox starts on
    // it), and again from the sandbox's close until run() is over, which covers the worktree's removal.
    const lock = cloneLock(locks, cwd, () => invocation.signal.aborted);
    await lock.take();
    let agentStarted = false;
    // Sourcing the secrets file runs only shell builtins (`export K='v'`), so it may come before no_new_privs.
    const hardened = underNoNewPrivileges(chosen);
    const agent = startingAgent(secretsFolder === undefined ? hardened : sourcingSecrets(hardened), () => (agentStarted = true));
    let result: RunResult;
    let notKept: WorkNotKept | undefined;
    /** A plain session's work goes on its branch, however the session ended. */
    const keep = async (worktree: string) => {
      if (!agentStarted) return;
      try {
        await keepPlainWork({ clone: cwd, worktree, branch: invocation.branch });
      } catch (error) {
        notKept = new WorkNotKept(`What the session did couldn't be put on its branch: ${errorText(error)}`, { cause: error });
      }
    };
    /** The session its agent works in, once it said. */
    let working = invocation.resumeSession;
    /** Sandcastle copies a session out only after a turn that ends by itself: an interrupted one's would go with its sandbox. */
    const captureInterrupted = async (handle: BindMountSandboxHandle) => {
      if (!agentStarted || working === undefined || sessions === undefined || !invocation.signal.aborted || invocation.keepSession?.() !== true) return;
      try {
        await sessions.captureToHost({ hostCwd: cwd, sandboxCwd: handle.worktreePath, sessionId: working, handle });
      } catch (error) {
        console.error(`The session ${working} of an interrupted turn on ${invocation.branch} couldn't be copied out of its sandbox`, error);
      }
    };
    const provider = beforeClosing(invocation.plain === true ? keepingWork(sandbox.provider, keep) : sandbox.provider, captureInterrupted);
    try {
      result = await run({
        agent,
        sandbox: holdingCloneLock(provider, lock),
        cwd,
        prompt: invocation.prompt,
        maxIterations: 1,
        branchStrategy: {
          type: "branch",
          branch: invocation.branch,
          ...(baseBranch !== undefined && { baseBranch }),
        },
        ...(invocation.resumeSession !== undefined && { resumeSession: invocation.resumeSession }),
        ...((invocation.mergeAtStart !== undefined || invocation.sync !== undefined) && {
          hooks: {
            ...(invocation.mergeAtStart !== undefined && { host: { onWorktreeReady: [{ command: conflictMergeCommand(invocation.mergeAtStart) }] } }),
            ...(invocation.sync !== undefined && { sandbox: { onSandboxReady: [syncHook(invocation.sync)] } }),
          },
        }),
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
                working = startedSession(event.line) ?? working;
                return invocation.onStreamEvent({ type: "raw", line: event.line });
            }
          },
        },
      });
      if (notKept !== undefined) throw notKept;
    } catch (error) {
      if (agentStarted || invocation.signal.aborted) throw notKept ?? error;
      const refusal = sandbox.refusal();
      if (refusal !== undefined) throw refusal;
      throw new SandboxStartFailed(`The sandbox failed to start, before the agent started: ${errorText(error)}`, { cause: error });
    } finally {
      lock.release();
    }
    const sessionId = result.iterations.at(-1)?.sessionId;
    const reported = result.commits.map((commit) => commit.sha);
    const commits =
      invocation.mergeAtStart === undefined || reported.length === 0
        ? reported
        : await ownCommits(options.git ?? hostGit, cwd, invocation.branch, invocation.mergeAtStart, reported);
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

/** A repo's app for `startApp` to start: a Companion repo's, or a Target Repo's on its own. */
interface AppToStart {
  /** The repo, as `owner/name` or a Local repo's `local/…`. */
  readonly repo: string;
  /** How a reason names it, e.g. "The Companion repo owner/name". */
  readonly called: string;
  readonly image: string;
  /** The throwaway branch it runs on. */
  readonly branch: string;
  /** The branch of its clone that `branch` is cut from. None: its default branch as its host has it now. */
  readonly ref?: string;
  /** The commit of that branch to cut it from. None: its tip. */
  readonly commit?: string;
  readonly boot: CompanionBoot;
  /** Its Sync step, run first when its branch's packages may not be its image's. */
  readonly sync?: SyncStep;
  /** Where something must listen before it counts as up. None: passing its health check is enough. */
  readonly port?: number;
  readonly secrets?: Readonly<Record<string, string>>;
  /** The Run its sandbox is marked with. */
  readonly runId?: string | undefined;
  /** The network it shares (`container:<name>`). None: its own on the sandbox network. */
  readonly joining?: string | undefined;
}

/** An app didn't come up in its sandbox. The message is what went wrong, to follow "its": "Seed failed (exit 1)". */
class AppDown extends Error {
  /** The end of what it printed, trimmed. */
  readonly output: string;

  constructor(what: string, output: string) {
    super(what);
    this.output = output.trim().slice(-MAX_COMMAND_OUTPUT);
  }
}

/** Where an app writes its output in its sandbox, for the reason it didn't come up. */
const APP_LOG = "/tmp/companion-app.log";

/** How long an app's Seed may run. */
const APP_SEED_SECONDS = 10 * 60;

/** How much of a Companion's output the reason its Verifier didn't start keeps: its end. */
const COMPANION_OUTPUT = 4000;

/** Exits 0 once something accepts a TCP connection on 127.0.0.1 at the port given as its one argument. With Node, which every sandbox image has. */
const PORT_PROBE = 'const s = require("net").connect(Number(process.argv[1]), "127.0.0.1"); s.on("connect", () => process.exit(0)); s.on("error", () => process.exit(1));';

/**
 * Where the throwaway branch of a repo's app (or of a read-only copy, or a
 * Run's that names no base) is cut from: `ref`, a branch of its clone (e.g. the Order's Integration Branch,
 * #212), else its default branch as its host has it now, fetched first. A
 * clone without a remote default branch: its HEAD.
 */
async function branchBase(git: (cwd: string, args: readonly string[]) => Promise<string>, cwd: string, ref: string | undefined): Promise<string> {
  if (ref !== undefined) return `refs/heads/${ref}`;
  let remoteHead: string;
  try {
    remoteHead = (await git(cwd, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"])).trim();
  } catch {
    return "HEAD";
  }
  const name = remoteHead.replace(/^refs\/remotes\/origin\//, "");
  if (remoteHead === "" || name === remoteHead) return "HEAD";
  await git(cwd, ["fetch", "--quiet", "--no-tags", "origin", `+refs/heads/${name}:refs/remotes/origin/${name}`]);
  return remoteHead;
}

/**
 * Brings an app up in its sandbox, as its Run Recipe says: its Sync, if it
 * may need one, then Boot in the
 * background (its output in APP_LOG), then Seed, then its health check tried
 * every 2 seconds until it passes and something listens on its port, if it
 * has one, within its time limit. Each command runs from the repo's root
 * under no_new_privs, after sourcing its secrets file when it has one.
 * Rejects with `AppDown`.
 */
async function bootApp(handle: SandcastleSandboxHandle, app: Pick<AppToStart, "boot" | "port" | "sync">, sourcesSecrets: boolean): Promise<void> {
  const source = sourcesSecrets ? `. ${SANDBOX_SECRETS_DIR}/env && ` : "";
  const { boot, seed, healthCheck, healthCheckSeconds } = app.boot;
  const log = async () => {
    try {
      return (await handle.exec(`tail -c ${MAX_COMMAND_OUTPUT} ${APP_LOG}`)).stdout;
    } catch {
      return "";
    }
  };
  // With none of its secrets, as Sync has none before a Run's agent; a failing one leaves it to the app to come up or not.
  if (app.sync !== undefined) await handle.exec(syncCommand(app.sync));
  const started = await handle.exec(`${NO_NEW_PRIVILEGES} sh -c ${shellQuote(`${source}nohup sh -c ${shellQuote(boot)} > ${APP_LOG} 2>&1 < /dev/null &`)}`);
  if (started.exitCode !== 0) throw new AppDown(`Boot couldn't start (exit ${started.exitCode})`, `${started.stdout}${started.stderr}`);
  if (seed !== undefined) {
    const seeded = await handle.exec(`${NO_NEW_PRIVILEGES} timeout --kill-after=10 ${APP_SEED_SECONDS} sh -c ${shellQuote(`${source}${seed}`)} 2>&1`);
    if (seeded.exitCode !== 0) throw new AppDown(`Seed failed (exit ${seeded.exitCode})`, `${seeded.stdout}${seeded.stderr}`);
  }
  const listening = app.port === undefined ? "" : ` && node -e ${shellQuote(PORT_PROBE)} ${app.port} >/dev/null 2>&1`;
  const seconds = Math.max(1, Math.round(healthCheckSeconds));
  const healthy = await handle.exec(
    `${NO_NEW_PRIVILEGES} timeout --kill-after=10 ${seconds} sh -c ${shellQuote(`until (${source}${healthCheck}) >/dev/null 2>&1${listening}; do sleep 2; done`)} 2>&1`,
  );
  if (healthy.exitCode !== 0) {
    const andListen = app.port === undefined ? "" : ` and listen on port ${app.port}`;
    throw new AppDown(`app didn't pass its health check${andListen} within ${timeLimitWords(seconds)}`, await log());
  }
}

/** The sandbox provider, telling `named` the name Sandcastle gives the container it starts (its `sandboxId`). */
function naming(provider: SandboxProvider, named: (name: string) => void): SandboxProvider {
  type Handle = { readonly sandboxId?: string };
  const inner = provider as unknown as { create(options: unknown): Promise<Handle> };
  const wrapped = {
    ...provider,
    async create(createOptions: unknown): Promise<Handle> {
      const handle = await inner.create(createOptions);
      if (handle.sandboxId !== undefined) named(handle.sandboxId);
      return handle;
    },
  };
  return wrapped as unknown as SandboxProvider;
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

/**
 * Refuses (without a retry) a locked Run whose secrets would undo its routing:
 * point a tool somewhere else, or set the placeholders the gateway checks.
 */
function refuseUnlockingSecrets(secrets: Readonly<Record<string, string>>, network: LockedSandboxNetwork | undefined): void {
  if (network === undefined) return;
  const clashes = Object.keys(secrets).filter((name) => network.reservedNames.has(name));
  if (clashes.length === 0) return;
  throw new SandboxRefused(
    `The Run's secrets set ${clashes.join(", ")}, which the factory sets itself to send the sandbox's traffic through its gateway, so the Run was not started. ` +
      "Rename the secret in the Run Recipe's Required secrets (README \"Sandbox network\").",
  );
}

/** The factory's agent env without a Claude credential, for an open sandbox that gets the Run's own instead. */
function withoutClaude(env: Readonly<Record<string, string>> | undefined): Record<string, string> {
  const { ANTHROPIC_API_KEY: _apiKey, CLAUDE_CODE_OAUTH_TOKEN: _token, ...rest } = env ?? {};
  return rest;
}

/**
 * Refuses (without a retry) a locked Run that would get one of the factory's
 * own credentials as a secret, e.g. a Run Recipe secret holding the GitHub
 * token: only the gateway holds those. Names the secret, never the value.
 */
function refuseFactoryCredentials(secrets: Readonly<Record<string, string>>, network: LockedSandboxNetwork | undefined): void {
  if (network === undefined) return;
  const holding = Object.entries(secrets)
    .filter(([, value]) => network.holdsCredential(value))
    .map(([name]) => name);
  if (holding.length === 0) return;
  throw new SandboxRefused(
    `The Run's secret ${holding.join(", ")} holds one of the factory's own credentials, which only its sandbox gateway may hold, so the Run was not started. ` +
      "Give the Run Recipe a token of its own (README \"Sandbox network\").",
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

/** The agent, with its command run under no_new_privs. */
function underNoNewPrivileges(agent: AgentProvider): AgentProvider {
  return {
    ...agent,
    buildPrintCommand(commandOptions) {
      const command = agent.buildPrintCommand(commandOptions);
      return { ...command, command: withNoNewPrivileges(command.command) };
    },
  };
}

/** A clone's lock as one Run holds it: taken, let go while the Run's agent works, and taken again to tidy up. */
interface HeldCloneLock {
  take(): Promise<void>;
  release(): void;
  /** Counts the Run's sandbox as running on the clone until the returned function is called. */
  sandboxStarted(): Promise<() => void>;
  /** Tidies up after the Run's sandbox closed, with the lock held: see `removeCleanWorktree`. */
  sandboxClosed(worktree: string | undefined): Promise<void>;
}

/** `aborted` says whether the Run was stopped, whose worktree Sandcastle keeps. */
function cloneLock(locks: CloneLocks, cwd: string, aborted: () => boolean): HeldCloneLock {
  let release: (() => void) | undefined;
  return {
    async take() {
      if (release === undefined) release = await locks.acquire(cwd);
    },
    release() {
      release?.();
      release = undefined;
    },
    sandboxStarted: () => locks.sandboxStarted(cwd),
    async sandboxClosed(worktree) {
      // Alone on the clone, Sandcastle removes the worktree itself, as it always has.
      if (worktree === undefined || aborted() || !(await locks.sandboxRunning(cwd))) return;
      await removeCleanWorktree(cwd, worktree);
    },
  };
}

/**
 * The sandbox provider, letting go of the clone's lock when Sandcastle starts
 * the sandbox, which it does only once the Run's worktree is registered, and
 * taking it again before Sandcastle removes the worktree: once the sandbox has
 * closed, or failed to start. While the sandbox runs it counts as running on
 * the clone, and once it has closed the Run's worktree is tidied up with the
 * lock held (`HeldCloneLock.sandboxClosed`). Sandcastle 0.18.0's providers
 * carry `create` at runtime though their public type hides it.
 */
function holdingCloneLock(provider: SandboxProvider, lock: HeldCloneLock): SandboxProvider {
  type Handle = { close(): Promise<void> };
  const inner = provider as unknown as { create(options: unknown): Promise<Handle> };
  const wrapped = {
    ...provider,
    async create(createOptions: unknown): Promise<Handle> {
      lock.release();
      let handle: Handle;
      try {
        handle = await inner.create(createOptions);
      } catch (error) {
        await lock.take();
        throw error;
      }
      const stopped = await lock.sandboxStarted();
      return {
        ...handle,
        async close() {
          try {
            await handle.close();
          } finally {
            stopped();
            await lock.take();
          }
          await lock.sandboxClosed((createOptions as { worktreePath?: string } | undefined)?.worktreePath);
        },
      };
    },
  };
  return wrapped as unknown as SandboxProvider;
}

/**
 * The sandbox provider, keeping each sandbox's worktree locked
 * (`git worktree lock`) while it runs. The clone's sandboxes share its .git
 * but not each other's worktree folders, so to a `git worktree prune` in one of
 * them every other worktree looks stale; git doesn't prune a locked one. It is
 * unlocked once the sandbox has closed, so that it can be removed.
 */
function lockingWorktree(provider: SandboxProvider): SandboxProvider {
  type Handle = { close(): Promise<void> };
  const inner = provider as unknown as { create(options: unknown): Promise<Handle> };
  const wrapped = {
    ...provider,
    async create(createOptions: { readonly worktreePath: string; readonly hostRepoPath: string }): Promise<Handle> {
      const { worktreePath, hostRepoPath } = createOptions;
      // A worktree a factory that went down left locked stays so, and one that can't be locked runs as it is.
      const git = (args: readonly string[]) => hostGit(hostRepoPath, ["worktree", ...args, worktreePath]).catch(() => undefined);
      await git(["lock", "--reason", "a Software Factory sandbox is running on it"]);
      let handle: Handle;
      try {
        handle = await inner.create(createOptions);
      } catch (error) {
        await git(["unlock"]);
        throw error;
      }
      return {
        ...handle,
        async close() {
          try {
            await handle.close();
          } finally {
            await git(["unlock"]);
          }
        },
      };
    },
  };
  return wrapped as unknown as SandboxProvider;
}

/** The sandbox provider, calling `keep` with the host's worktree once the sandbox has closed, before Sandcastle removes the worktree. */
function keepingWork(provider: SandboxProvider, keep: (worktree: string) => Promise<void>): SandboxProvider {
  type Handle = { close(): Promise<void> };
  const inner = provider as unknown as { create(options: unknown): Promise<Handle> };
  const wrapped = {
    ...provider,
    async create(createOptions: { readonly worktreePath: string }): Promise<Handle> {
      const handle = await inner.create(createOptions);
      return {
        ...handle,
        async close() {
          try {
            await handle.close();
          } finally {
            await keep(createOptions.worktreePath);
          }
        },
      };
    },
  };
  return wrapped as unknown as SandboxProvider;
}

/** The provider, doing `first` with each sandbox before it closes, while its files can still be copied out. */
function beforeClosing(provider: SandboxProvider, first: (handle: BindMountSandboxHandle) => Promise<void>): SandboxProvider {
  const inner = provider as unknown as { create(options: unknown): Promise<BindMountSandboxHandle> };
  const wrapped = {
    ...provider,
    async create(createOptions: unknown): Promise<BindMountSandboxHandle> {
      const handle = await inner.create(createOptions);
      return {
        ...handle,
        async close() {
          try {
            await first(handle);
          } finally {
            await handle.close();
          }
        },
      };
    },
  };
  return wrapped as unknown as SandboxProvider;
}

/** The session a stream-json line says Claude Code started or resumed, if it is that line. */
function startedSession(line: string): string | undefined {
  if (!line.includes('"init"')) return undefined;
  try {
    const { type, subtype, session_id } = JSON.parse(line) as Record<string, unknown>;
    return type === "system" && subtype === "init" && typeof session_id === "string" ? session_id : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The sandbox provider, telling the factory's sandboxes about each container
 * it starts and closes, by the name Sandcastle gave it (its `sandboxId`).
 */
function trackedBy(provider: SandboxProvider, sandboxes: FactorySandboxes): SandboxProvider {
  type Handle = { readonly sandboxId?: string; close(): Promise<void> };
  const inner = provider as unknown as { create(options: unknown): Promise<Handle> };
  const wrapped = {
    ...provider,
    async create(createOptions: unknown): Promise<Handle> {
      const handle = await inner.create(createOptions);
      const name = handle.sandboxId;
      if (name === undefined) return handle;
      sandboxes.started(name);
      return {
        ...handle,
        async close() {
          try {
            await handle.close();
          } finally {
            sandboxes.closed(name);
          }
        },
      };
    },
  };
  return wrapped as unknown as SandboxProvider;
}

/** The agent, telling `started` when Sandcastle builds its command, which it does just before it runs it. */
function startingAgent(agent: AgentProvider, started: () => void): AgentProvider {
  return {
    ...agent,
    buildPrintCommand(commandOptions) {
      started();
      return agent.buildPrintCommand(commandOptions);
    },
  };
}


/** One of a Run's MCP connections as its turn's Claude Code reaches it: the gateway's `/mcp/<name>`, and the turn's key. */
interface McpServerEntry {
  readonly name: string;
  readonly url: string;
  readonly key: string;
}

/**
 * Claude Code's `--mcp-config`: the Brain's read-only MCP server, and each
 * of the Run's MCP connections at the gateway with the turn's key (a
 * placeholder, never a credential), all over HTTP. A connection is never
 * named `brain` (mcpConnectionNameProblem).
 */
function mcpConfig(brainUrl: string | undefined, brainToken: string | undefined, connections: readonly McpServerEntry[]): string {
  const servers: Record<string, unknown> = brainUrl === undefined ? {} : JSON.parse(brainMcpConfig(brainUrl, brainToken)).mcpServers;
  for (const { name, url, key } of connections) servers[name] ??= { type: "http", url, headers: { Authorization: `Bearer ${key}` } };
  return JSON.stringify({ mcpServers: servers });
}

/** Claude Code's `--mcp-config` for the Brain's read-only MCP server, over HTTP. */
function brainMcpConfig(url: string, token: string | undefined): string {
  return JSON.stringify({
    mcpServers: { brain: { type: "http", url, ...(token !== undefined && { headers: { Authorization: `Bearer ${token}` } }) } },
  });
}
