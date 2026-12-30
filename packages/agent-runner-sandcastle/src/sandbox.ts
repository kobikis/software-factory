import type { CompanionApp, CompanionBoot, Cost, DiffCheckRules, FinishCheckRequest, ReadOnlyRepo, SecondVendorRequest, SyncStep } from "@software-factory/foreman";

/**
 * One `claude --print` invocation inside a sandbox: the boundary between the
 * runner and Sandcastle. The real one is `sandcastleSandbox`; tests stand in a
 * scripted one, so default tests need no Docker and spend no tokens.
 */
export interface Sandbox {
  /** Resolves when the agent process exits; rejects when Sandcastle fails the invocation. */
  invoke(invocation: SandboxInvocation): Promise<SandboxResult>;
  /**
   * What a Run's branch has changed so far against `baseBranch`, committed or
   * not, for the Supervisor: read on the host, changing nothing. Without it,
   * the runner reports no changed files or diff.
   */
  inspect?(work: { readonly targetRepo: string; readonly branch: string; readonly baseBranch?: string }): Promise<BranchWork>;
  /**
   * The commits on `branch` since it left `baseBranch`, as the Diff check
   * scans them after an Implementer's turn: read on the host, changing
   * nothing. Uncommitted work never lands, so it isn't in them. Without it,
   * a Run with Diff check rules fails.
   */
  passDiff?(work: PassWork): Promise<PassChanges>;
  /**
   * Runs one shell command, not an agent, in a sandbox of `command.image`
   * on `branch`, a throwaway branch cut from `baseBranch`, and then
   * removes that branch and its worktree. The sandbox gets no secrets and no
   * mounts. Resolves with how the command ended; rejects when the sandbox
   * couldn't run it. Without it, the runner can't run tests.
   */
  runCommand?(command: SandboxCommand): Promise<SandboxCommandResult>;
  /**
   * Starts a repo's app on its own, not an agent, as a Verifier's Companion
   * is started: in a sandbox of `app.image` on `app.branch`, a throwaway
   * branch of its default branch as its host has it now, with its Boot, Seed
   * and health check. Then it stops the app and removes the branch,
   * however that went. Resolves with whether the app got healthy; rejects when
   * its sandbox couldn't start it. Without it, the runner can't start apps.
   */
  startApp?(app: SandboxApp): Promise<SandboxAppResult>;
  /**
   * At the factory's start, before any Run works again: stops and removes
   * the sandboxes an earlier process of this factory left running (it was
   * killed with its Runs at work), and only those. Never rejects. Without it,
   * nothing is stopped.
   */
  stopLeftovers?(): Promise<void>;
}

/** A shell command to run in a sandbox, such as a Target Repo's tests. */
export interface SandboxCommand {
  readonly targetRepo: string;
  /** The Docker image the sandbox runs: the one the Target Repo's Runs start in now. */
  readonly image: string;
  /** The throwaway branch the sandbox's worktree is on. */
  readonly branch: string;
  /** Where `branch` is cut from: the branch under test. */
  readonly baseBranch: string;
  /** Run with `sh -c` from the repo's root. */
  readonly command: string;
  /** Past this, the command is killed. */
  readonly timeoutSeconds: number;
  /**
   * A command run first, in the same sandbox, with its own time limit, such
   * as the Run Recipe's Lint: when it exits non-zero or is killed, `command`
   * doesn't run.
   */
  readonly before?: SandboxStep;
}

/** One shell command and its own time limit. */
export interface SandboxStep {
  /** Run with `sh -c` from the repo's root. */
  readonly command: string;
  /** Past this, the command is killed. */
  readonly timeoutSeconds: number;
}

/** How one command ended. */
export interface SandboxStepResult {
  readonly exitCode: number;
  /** Its stdout and stderr, interleaved, maybe only their end. */
  readonly output: string;
  /** It was killed at its time limit. */
  readonly timedOut?: boolean;
}

/**
 * How a SandboxCommand ended: `command`'s result, with `before`'s when it had
 * one; or `before`'s alone when it failed, so `command` never ran.
 */
export type SandboxCommandResult =
  | (SandboxStepResult & { readonly before?: SandboxStepResult })
  | { readonly before: SandboxStepResult; readonly exitCode?: undefined; readonly output?: undefined; readonly timedOut?: undefined };

export interface SandboxApp {
  readonly targetRepo: string;
  /** The Docker image the sandbox runs: the one the Target Repo's Runs start in now. */
  readonly image: string;
  /** The throwaway branch the sandbox's worktree is on. */
  readonly branch: string;
  /** The commit of the default branch that `branch` is cut from. None: its tip. */
  readonly commit?: string;
  /** How the app is started, from its Run Recipe. */
  readonly boot: CompanionBoot;
  /** The dev values of its Run Recipe's Required secrets, by name: for the app's process only. */
  readonly secrets?: Readonly<Record<string, string>>;
}

export type SandboxAppResult =
  | { readonly healthy: true }
  | {
      readonly healthy: false;
      /** What went wrong, to follow "its": "Seed failed (exit 1)". */
      readonly reason: string;
      /** The end of what the app, or the command that failed, printed. None: it printed nothing. */
      readonly output?: string;
    };

/** A pass's branch and the branch it started from. */
export interface PassWork {
  readonly targetRepo: string;
  readonly branch: string;
  readonly baseBranch: string;
}

/** A pass's changes, for its Diff check. */
export interface PassChanges {
  /** The unified diff of all of them together (`git diff -M -U0`). */
  readonly diff: string;
  /** Each commit's own diff, after a `commit <sha>` line, where credentials are looked for. Without it, they are looked for in `diff`. */
  readonly history?: string;
}

/** A Run's branch's changes so far. */
export interface BranchWork {
  readonly changedFiles?: readonly string[];
  readonly diff?: string;
}

/** The credential the factory's agents (and the Supervisor) reach Claude with, by its env-file name. A secret. */
export interface ClaudeCredential {
  readonly name: "ANTHROPIC_API_KEY" | "CLAUDE_CODE_OAUTH_TOKEN";
  readonly value: string;
}

export interface SandboxInvocation {
  /** The Run the turn is for, which its sandbox container is marked with. */
  readonly runId?: string;
  /**
   * The Run's MCP connections, by name (ADR-0023): Claude Code gets one HTTP
   * MCP server for each at the sandbox gateway's `/mcp/<name>`, with the
   * turn's key, which names the Run. None: only the Brain's.
   */
  readonly mcpConnections?: readonly string[];
  /** The Target Repo, as `owner/name`, whose clone the sandbox works in. */
  readonly targetRepo: string;
  /** The Docker image the sandbox runs: the one the Run started in, every turn (ADR-0018). */
  readonly image: string;
  /** The named branch the agent's commits land on. */
  readonly branch: string;
  /** Where `branch` starts if it doesn't exist yet, e.g. the Order's Integration Branch. Default: the clone's HEAD. */
  readonly baseBranch?: string;
  readonly model: string;
  /** Sent to Claude Code verbatim, so a leading slash command is expanded as a skill. */
  readonly prompt: string;
  /** Appended to Claude Code's system prompt: how to ask the owner and how to say it's done. Empty: nothing is. */
  readonly appendSystemPrompt: string;
  /**
   * Environment variables for this one agent process: the Run's secrets.
   * Passed at run time only; never written to the repo or baked into an image.
   */
  readonly env?: Readonly<Record<string, string>>;
  /**
   * The factory's Claude credential the Run started with. Locked, only the
   * sandbox gateway holds it, for this turn's placeholder; open, the agent
   * process gets it like the Run's secrets.
   */
  readonly claude?: ClaudeCredential;
  /** Claude Code stops the turn once its estimate reaches this many dollars (`--max-budget-usd`). */
  readonly maxBudgetUsd?: number;
  /** The agent may read the clone but not edit it or commit, e.g. a Reviewer. */
  readonly readOnly?: boolean;
  /** Globs of the only files the agent's commits may change; the sandbox then reports `changedFiles`. */
  readonly editablePaths?: readonly string[];
  /**
   * An Implementer's finish check: the test command and time limit the
   * sandbox image's Stop hook runs before the agent may finish. None: no check.
   */
  readonly finishCheck?: FinishCheckRequest;
  /**
   * An Implementer's Diff check rules, which the Stop hook checks the branch
   * against `baseBranch` with before the tests, as the runner does after the
   * turn. None: the hook makes no checks before the tests.
   */
  readonly diffCheck?: DiffCheckRules;
  /** How many acceptance criteria the Ticket has: the hook checks the evidence map covers them. None or 0: no evidence check. */
  readonly criteriaCount?: number;
  /**
   * The host folder where the agent keeps evidence files, e.g. a Verifier's
   * screenshots: mounted into the sandbox and named by EVIDENCE_DIR there.
   */
  readonly evidenceDir?: string;
  /**
   * The host folder holding the Run's Skills from the Skill Library as the
   * local plugin `library`: mounted read-only into the sandbox and passed to
   * Claude Code with `--plugin-dir`. None: the Run has no library Skills.
   */
  readonly pluginDir?: string;
  /**
   * A conflict pass's first turn: the branch merged into the Run's branch with
   * `git merge --no-commit` once the worktree is made, before the agent
   * starts, conflicts left in place. Commits only that branch brings aren't
   * reported as the turn's.
   */
  readonly mergeAtStart?: string;
  /**
   * The Run Recipe's Sync, run in the sandbox before the agent starts when a
   * Warm input on the branch isn't the one its image was built from (#361).
   * Every turn's, as each turn has a sandbox of its own. It never fails the turn.
   */
  readonly sync?: SyncStep;
  /**
   * A Verifier's Companion repos (#203): each is started in a sandbox of its
   * own before the turn, from its branch (its default branch when it names
   * none), in its own image, booted with its own Run Recipe's commands, and
   * stopped when the turn ends. The turn's sandbox shares their network, so
   * each Companion's app is on `localhost:<port>` there. One that doesn't
   * come up fails the turn with `CompanionDown`, before the agent starts.
   */
  readonly companions?: readonly CompanionApp[];
  /**
   * Other repos the agent may read but never change (#204): before the turn,
   * each is checked out on the host from its clone, at its commit, else its
   * branch, else its default branch as its host has it now, and mounted
   * read-only at `readOnlyRepoPath(repo)`; the copy is removed when the turn
   * ends. One that can't be checked out fails the turn with
   * `SandboxStartFailed`, before the agent starts.
   */
  readonly readOnlyRepos?: readonly ReadOnlyRepo[];
  /**
   * A plain session (`RunRequest.plainSession`): Claude Code starts with the
   * image's skills plugin off and no MCP server. When its sandbox closes,
   * however the session ended, `branch` is moved to where the agent left its
   * worktree, with whatever it left uncommitted committed; if that fails,
   * the invocation rejects with `WorkNotKept`.
   */
  readonly plain?: true;
  /**
   * A Second-vendor Reviewer's turn (`RunRequest.secondVendor`): the vendor's
   * agent instead of Claude Code, with its key added by the locked network's
   * gateway and nothing else of the factory's. `onCost` gets what the turn has
   * spent so far after each of its requests, however the turn ends, and the
   * gateway refuses its next one once that reaches `maxBudgetUsd`. Refused
   * without a locked network.
   */
  readonly secondVendor?: SecondVendorRequest & { readonly onCost: (cost: Cost) => void };
  /** Continue this captured Claude Code session instead of starting a new one. */
  readonly resumeSession?: string;
  /** Aborting kills the agent process. */
  readonly signal: AbortSignal;
  /**
   * Asked once an aborted turn's agent is gone: whether its session is resumed
   * later, so it must be copied out before the sandbox closes. A turn that
   * ends by itself always keeps its session.
   */
  readonly keepSession?: () => boolean;
  /** Every stream event, as Sandcastle's `onAgentStreamEvent` delivers them. */
  readonly onStreamEvent: (event: AgentStreamEvent) => void;
}

/** The subset of Sandcastle's `AgentStreamEvent` the runner reads. */
export type AgentStreamEvent =
  | { readonly type: "text"; readonly message: string }
  | { readonly type: "toolCall"; readonly name: string; readonly formattedArgs: string }
  | { readonly type: "raw"; readonly line: string };

export interface SandboxResult {
  readonly branch: string;
  /** Commits the invocation made, oldest first, by sha. */
  readonly commits: readonly string[];
  /** Every file those commits changed, relative to the repo root, when the invocation had `editablePaths`. */
  readonly changedFiles?: readonly string[];
  /** The captured Claude Code session, if Sandcastle reported it. */
  readonly sessionId?: string;
}

/**
 * The sandbox refused to start the invocation for a reason a retry can't fix,
 * e.g. an unsafe Target Repo clone. The runner fails the Run without a retry.
 */
export class SandboxRefused extends Error {
  override readonly name = "SandboxRefused";
}

/**
 * The sandbox network is locked (FACTORY_SANDBOX_EGRESS isn't `open`) and the
 * sandbox gateway, a sandbox's only way out, isn't running, so the
 * invocation wasn't started (fails closed). The message says why and how to
 * fix it. The runner reports it with `RunFailed.gatewayDown`, and the
 * Foreman opens an Inbox item for it.
 */
export class SandboxGatewayDown extends Error {
  override readonly name = "SandboxGatewayDown";
}

/**
 * The invocation failed before its agent started: while its worktree was made
 * or its sandbox started. That is never the agent's doing, so the runner
 * reports it as a sandbox start failure, which the Foreman retries without counting
 * it as a failed attempt. The message says so and gives the underlying
 * error's, e.g. git's.
 */
export class SandboxStartFailed extends Error {
  override readonly name = "SandboxStartFailed";
}

/**
 * The session a turn should resume isn't on the host, so its agent wasn't
 * started: copying it out of its last sandbox failed. The runner goes on in a
 * new session, told what the lost one was about.
 */
export class SessionLost extends Error {
  override readonly name = "SessionLost";
}

/**
 * What a plain session did couldn't be put on its branch when it ended, so
 * the branch doesn't show its work. Never the agent's doing.
 */
export class WorkNotKept extends Error {
  override readonly name = "WorkNotKept";
}

/**
 * A Companion repo's app didn't come up for a Verifier's turn (#203): its Boot
 * or Seed failed, or it didn't pass its health check and listen on its port
 * in time. The turn never started its agent. The message names the Companion
 * repo and ends with the end of its output. The runner fails the Run with it,
 * as a failed attempt of the Verifying round.
 */
export class CompanionDown extends Error {
  override readonly name = "CompanionDown";
}
