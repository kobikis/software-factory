import type { DiffCheckResult, DiffCheckRules } from "../diff-check.ts";
import type { LessonArea, LessonAudience, UnknownLessonTags } from "../lesson-tags.ts";
import type { DeliveredSkill } from "../skill-library.ts";
import type { SecondVendorRequest } from "../second-vendor.ts";

/** One MCP call as a Run's activity and its view keep it: never a token or the result. */
export interface McpCallOutcome {
  readonly connection: string;
  readonly tool: string;
  /** Its arguments as JSON, shortened. */
  readonly args: string;
  /**
   * `called`: the server answered; `asked`: a call to an Ask tool, put to the
   * owner in the Inbox; `refused`: the gateway (or the owner) didn't let it be
   * made; `failed`: the server couldn't be reached or failed.
   */
  readonly outcome: "called" | "asked" | "refused" | "failed";
  /** Why it was refused or failed, in words; for an approved call, that the owner approved it. */
  readonly reason?: string;
}

/**
 * Starts Runs: one agent working one Ticket (or one Order phase) in its own
 * isolated workspace. A Run reports back through `onEvent`, which resolves
 * once the Foreman has handled the event.
 *
 * A Run that asks the owner something (`RunAsked`) stops working and waits,
 * for as long as it takes, until `resumeRun` continues the same agent session
 * with the owner's reply. The real runner keeps the captured session for that.
 */
export interface AgentRunner {
  startRun(request: RunRequest, onEvent: (event: RunEvent) => Promise<void>): Promise<RunHandle>;
  /**
   * Continues a Run that is waiting on the owner, in its same agent session,
   * with the owner's reply. `turn.secrets` join the Run's environment for that
   * one resumed turn only; the runner keeps nothing of them afterwards.
   */
  resumeRun(runId: string, reply: string, turn?: ResumedTurn): Promise<void>;
  /**
   * Continues a Run that finished, in its same agent session, with `prompt`:
   * the Foreman found its work not done yet (an Onboarding whose sandbox
   * image didn't build, or whose tests failed in it). The Run works again on
   * the same branch and reports as before. Refused for a Run that hasn't
   * finished, or whose session the runner no longer has (e.g. after a restart).
   */
  continueRun(runId: string, prompt: string): Promise<void>;
  /** Stops a Run, working or waiting. A stopped Run reports nothing more. */
  stopRun(runId: string): Promise<void>;
  /**
   * Steers a working Run (the Supervisor's one steer): headless Claude can't
   * take input mid-turn, so the runner ends the current turn, as stopping
   * would, and at once resumes the same agent session, as an owner's reply
   * would, with `guidance` as the next prompt. The Run keeps working and
   * reports as before; nothing about the interrupted turn is reported as an
   * outcome. Refused for a Run that isn't working.
   */
  steerRun(runId: string, guidance: string): Promise<void>;
  /**
   * Ends a working Run's current turn and keeps its session waiting on the
   * owner, as if the agent had asked: the Supervisor's Question for it is in
   * the Inbox, and a later `resumeRun` continues the same session with the
   * owner's answer. Refused for a Run that isn't working.
   */
  holdRun(runId: string): Promise<void>;
  /**
   * What a working Run has done so far, for the Supervisor's observation: the
   * files it changed and its diff against the branch it started from
   * (committed or not), and the latest test output and output tail the
   * runner can find. Whatever the runner can't tell is left out. It changes nothing.
   */
  workInProgress(runId: string): Promise<WorkInProgress>;
  /**
   * After the factory restarts: hands a Run the Foreman still counts as
   * working or waiting back to it, reporting through the new `onEvent`.
   * "working" if the agent is still at it, "waiting" if its saved session
   * waits on the owner (a later `resumeRun` continues it), and "lost" if the
   * runner can't carry the Run on, e.g. its agent process died with the
   * factory. A waiting Run's `turn.secrets` (its dev values, which no runner
   * keeps across a restart) join its environment again for its later turns.
   */
  reattach(runId: string, onEvent: (event: RunEvent) => Promise<void>, turn?: ResumedTurn): Promise<ReattachedRun>;
  /**
   * After the factory restarts, first of all, before any Run is reattached or
   * its work starts again: stops what an earlier factory process left at work
   * (the real runner: its sandbox containers, whose agents outlive a killed
   * factory). The Foreman goes on whether this resolves or rejects. Without
   * it, there is nothing to stop.
   */
  stopLeftoverSandboxes?(): Promise<void>;
  /**
   * Runs a Target Repo's test command (its Run Recipe's Test section) once,
   * in a sandbox of `request.image`, on a throwaway copy of `branch`'s tip:
   * no agent, no tokens, and no credentials of any kind (ADR-0007). Nothing
   * is committed to `branch`. Returns once the run has started; `onResult`
   * gets its outcome, failed if the sandbox itself couldn't run it, and
   * resolves once the Foreman has handled it. A Local repo's merge Gate
   * check runs this way, and a Readiness check's tests.
   */
  runTests(request: TestRunRequest, onResult: (result: TestRunResult) => Promise<void>): Promise<void>;
  /**
   * Runs the test files a Ticket's evidence map cites, one by one, against
   * the code from before the Ticket (#358): in a sandbox of `request.image`,
   * on a throwaway branch cut from the Ticket's, with every file the Ticket
   * changed but `keep` put back to how it was where its branch left the
   * Integration Branch. No agent, no tokens and no credentials, and nothing is
   * committed. Returns once it has begun; `onResult` gets how each file did.
   * A runner without it can't check cited tests.
   */
  runCitedTests?(request: CitedTestsRequest, onResult: (result: CitedTestsResult) => Promise<void>): Promise<void>;
  /**
   * Starts a Target Repo's app once on its own, outside any Run, as a
   * Verifier's Companion repo is started (its Run Recipe's Boot, Seed, then
   * the health check until its time limit), in a sandbox of `request.image`
   * on a throwaway copy of the repo's default branch: no agent, no tokens,
   * and no credentials but `request.secrets`. Returns once that has begun;
   * `onResult` gets whether the app got healthy, after the runner has
   * stopped it, which it always does, and resolves once the Foreman has
   * handled it. The Readiness check boots a repo's app this way.
   */
  startApp(request: AppStartRequest, onResult: (result: AppStartResult) => Promise<void>): Promise<void>;
  /**
   * Whether its Runs reach MCP connections (ADR-0023): the real runner's
   * agents do, through the sandbox gateway. Pretend and canned runners leave
   * it unset, so their Runs get no connection and a demo never calls a real
   * server.
   */
  readonly reachesMcpConnections?: boolean;
  /**
   * Why it can't start a Second-vendor Reviewer's Run (`RunRequest.secondVendor`,
   * ADR-0024) as things are now, or undefined when it can: the real runner
   * needs the locked sandbox network, whose gateway adds the vendor's key,
   * and that key. A runner without this method can't.
   */
  secondVendorProblem?(): string | undefined;
}

/** One run of a Target Repo's tests outside any agent's Run. */
export interface TestRunRequest {
  /** The Order the tests are run for. */
  readonly orderId: string;
  /** As `owner/name`, or `local/<path>`. */
  readonly targetRepo: string;
  /** The branch whose tip is tested, e.g. the Order's Integration Branch; or the commit, for a Readiness check. */
  readonly branch: string;
  /** The throwaway branch the tests run on, cut from `branch` and removed after: a new name each run. */
  readonly testBranch: string;
  /** The test command and its time limit, from the Run Recipe on the default branch. */
  readonly test: FinishCheckRequest;
  /** The sandbox image the tests run in: the one the Target Repo's Runs start in now (ADR-0018). */
  readonly image: string;
  /**
   * Lint to run first, in the same sandbox on the same throwaway branch, with
   * its own time limit: a failing or slow Lint stops there, and the tests
   * don't run. Only the merge Gate's `local tests` Check asks for it; Lint in
   * `test` alone runs nothing.
   */
  readonly lint?: FinishCheckLint;
}

/** How a test run went. */
export interface TestRunResult {
  readonly outcome: "passed" | "failed";
  /** What the command printed, stdout then stderr; the Foreman keeps only its end. */
  readonly output?: string;
  /** The tests ran past their time limit, which counts as failing. */
  readonly timedOut?: boolean;
  /** Set when the sandbox couldn't run the command at all, saying why. */
  readonly error?: string;
  /**
   * Set with `error` when the sandbox failed to start, before the command
   * ran, or its gateway is down: not the tests' doing, so the Foreman runs them again after a backoff.
   */
  readonly sandbox?: true;
  /** How Lint went, set only when the request asked for it and it ran: when it failed, the tests didn't run. */
  readonly lint?: FinishCheckLintResult;
}

/** One check of the tests a Ticket cites. */
export interface CitedTestsRequest {
  readonly orderId: string;
  readonly targetRepo: string;
  /** The Ticket's branch, whose tip has the cited tests. */
  readonly branch: string;
  /** The throwaway branch the tests run on, cut from `branch` and removed after. */
  readonly testBranch: string;
  readonly integrationBranch: string;
  /** The cited test files to run, relative to the repo root. */
  readonly files: readonly string[];
  /** The files to leave as the Ticket has them: its tests, and what matches the repo's test paths, such as fixtures. */
  readonly keep: readonly string[];
  /** The Run Recipe's Test (one file) command, with its `{file}` and `{report}` places, and the time limit for all the files. */
  readonly test: { readonly command: string; readonly timeoutSeconds: number };
  readonly image: string;
  /** The repo's Sync step, run first: the old code may need other packages than the image has. */
  readonly sync?: SyncStep;
}

/** `failed`: a test in the file ran and failed; `passed`: every test that ran passed; `unknown`: it couldn't be loaded, or ran no test. */
export type CitedTestOutcome = "failed" | "passed" | "unknown";

/** How each cited test file did on the old code. */
export interface CitedTestsResult {
  /** By path. A file it didn't get to is left out. */
  readonly files: Readonly<Record<string, CitedTestOutcome>>;
  readonly timedOut?: boolean;
  /** Set when they couldn't be run at all, saying why. */
  readonly error?: string;
}

/** One start of a Target Repo's app outside any Run. */
export interface AppStartRequest {
  /** The Order the app is started for. */
  readonly orderId: string;
  /** As `owner/name`, or `local/<path>`. */
  readonly targetRepo: string;
  /** The throwaway branch the app runs on, cut from the default branch and removed after: a new name each start. */
  readonly appBranch: string;
  /** The commit of the default branch to run, e.g. the one whose tests passed. None: its tip, as its host has it now. */
  readonly commit?: string;
  /** How the app is started, from the Run Recipe on the default branch. */
  readonly boot: CompanionBoot;
  /** The sandbox image the app runs in: the one the Target Repo's Runs start in now (ADR-0018). */
  readonly image: string;
  /**
   * The dev values of its Run Recipe's Required secrets, by name: for the
   * app's process only, never saved, logged or baked into an image
   * (ADR-0007).
   */
  readonly secrets?: Readonly<Record<string, string>>;
}

/** How a start of an app went. The app is stopped by then. */
export interface AppStartResult {
  readonly outcome: "healthy" | "failed";
  /** Set when the app didn't come up: what went wrong, to follow "its", e.g. "Seed failed (exit 1)". */
  readonly reason?: string;
  /**
   * With `reason`: what the app, or the command that failed, printed, as it
   * was printed: an app may print its own dev secrets. The Foreman removes
   * them, then keeps only its end.
   */
  readonly output?: string;
  /** Set instead of `reason` when the sandbox couldn't start the app at all, which says nothing about the app. */
  readonly error?: string;
  /**
   * Set with `error` when the sandbox failed to start (or its network's
   * gateway is down): worth another try after a backoff.
   */
  readonly sandbox?: true;
}

/** A working Run's work so far, as the Supervisor sees it. Every field may be missing: missing means unknown. */
export interface WorkInProgress {
  /** Paths changed against the Run's base branch, committed or not. */
  readonly changedFiles?: readonly string[];
  /** The unified diff against the Run's base branch. */
  readonly diff?: string;
  /** The output of the latest test command the agent ran. */
  readonly testOutput?: string;
  /** The end of what the agent said and saw lately. */
  readonly outputTail?: string;
  /** The agent said it's done: only the finish check is still at work, in silence. */
  readonly finishing?: true;
}

/** What became of a Run across a restart of the factory. */
export type ReattachedRun = "working" | "waiting" | "lost";

export interface RunRequest {
  /** The Role applied to the agent for this Run, e.g. "pm" or "backend". */
  readonly role: string;
  readonly prompt: string;
  readonly orderId: string;
  readonly ticketId?: string;
  /** The Order's Target Repo, as `owner/name`. A real runner works in a clone of it. */
  readonly targetRepo?: string;
  /**
   * The sandbox image the Run works in, every turn of it, and its finish
   * check with it: chosen by the Foreman just before the Run starts (the
   * Base image, or FACTORY_SANDBOX_IMAGE; ADR-0018). A Run keeps it while it
   * works or waits, whatever is built meanwhile.
   */
  readonly image: string;
  /**
   * Where the Run's branch starts, if the branch doesn't exist yet: the
   * Order's Integration Branch for a Ticket Run. Otherwise the default branch.
   */
  readonly baseBranch?: string;
  /** The model to run the agent on, from Settings. A runner without one picks its own default. */
  readonly model?: string;
  /**
   * The Run's budget in estimated dollars, over all its turns. The Foreman
   * stops the Run once its reported Cost reaches it; a real runner should also
   * stop the agent there itself, since Cost is often only reported per turn.
   */
  readonly budgetUsd?: number;
  /**
   * A read-only Run, such as a Reviewer's, may read the Target Repo but not
   * change it: the runner forbids editing and committing, and fails the Run
   * if it commits anyway.
   */
  readonly readOnly?: boolean;
  /**
   * Globs, relative to the repo root, of the only files this Run's commits
   * may change (its Roles' permission profile, e.g. a devops Implementer's
   * infra paths). The runner fails the Run if its commits change anything
   * else. None: anywhere.
   */
  readonly editablePaths?: readonly string[];
  /**
   * An Implementer Run's finish check: the Target Repo's test command, from
   * the Run Recipe on its default branch, which the sandbox's Stop hook runs
   * before the agent may finish. Other Runs, and repos without a Test
   * section, have none.
   */
  readonly finishCheck?: FinishCheckRequest;
  /**
   * An Implementer Run's Diff check (ADR-0014): the rules its changes against
   * `baseBranch` are scanned with when it finishes, by code, before any
   * Reviewer. The runner reports the result on `RunFinished.diffCheck`, and
   * fails the Run if it can't run the check. Other Runs have none.
   */
  readonly diffCheck?: DiffCheckRules;
  /**
   * An Implementer Run's Ticket's acceptance criteria, counted. The sandbox's
   * Stop hook checks the agent's evidence map covers them before the tests,
   * as the Foreman checks it after the Run. None or 0: nothing to prove.
   */
  readonly criteriaCount?: number;
  /**
   * Environment variables for this Run's agent process only, by name: the dev
   * and test values of the Run Recipe's Required secrets. A runner passes them
   * to the sandbox at run time and never logs, persists or bakes them into an
   * image (ADR-0007).
   */
  readonly secrets?: Readonly<Record<string, string>>;
  /**
   * A Run that keeps evidence, such as the Verifier's: the runner gives its
   * agent an empty folder of its own, named by the EVIDENCE_DIR environment
   * variable, and the EvidenceStore serves what the agent saves there under
   * the Run's id.
   */
  readonly collectsEvidence?: boolean;
  /**
   * The enabled Skills from the Skill Library aimed at this Run (its kind,
   * Roles and Lens), at the versions they had when it started. The runner
   * copies them read-only into the sandbox as a local Claude Code plugin named
   * `library` (`LIBRARY_PLUGIN`), for every turn of the Run, so the agent
   * sees them by description and loads one when it fits; nothing is added to
   * the prompt. None: the Run gets no library Skills.
   */
  readonly skills?: readonly DeliveredSkill[];
  /**
   * A conflict pass's: the branch (the Order's Integration Branch) the runner
   * merges into the Run's branch with `git merge --no-commit` once its
   * worktree is made, before the agent's first turn, conflicts left in place
   * for the agent to resolve and commit. Commits that come only from this
   * branch aren't the Run's: the runner leaves them out of `RunFinished.commits`.
   */
  readonly mergeAtStart?: string;
  /**
   * The Target Repo's Sync step (#361), for a Run on an Order's work: before
   * each of its turns, the runner runs `command` in the sandbox when one of
   * the branch's `inputs` isn't the one the Repo image was built warm from,
   * so packages the Order changed are the ones installed. A Sync that fails
   * doesn't fail the Run. None: the Run works with what the image has.
   */
  readonly sync?: SyncStep;
  /**
   * A Verifier Run's Companion repos (#203): the apps of other repos its
   * Target Repo's app needs running, from its Run Recipe's Companions
   * section. Before each of the Run's turns, the runner starts each one in a
   * sandbox of its own, from `ref`, in `image`, booted with `boot`, and
   * waits until it passes its health check and listens on `port`, where the
   * Run's own sandbox reaches it as `localhost:<port>`; it stops them when
   * the turn ends. One that doesn't come up fails the Run with
   * a reason naming its repo. Finish checks and other Runs have none.
   */
  readonly companions?: readonly CompanionApp[];
  /**
   * Other repos the Run may read but never change, such as a multi-repo
   * Order's other Target Repos for its PM (#204) and Implementers (#208).
   * Before each of the Run's turns, the runner checks each one out as it
   * stands then, from its `commit`, else its `branch`, else its default
   * branch, and mounts it read-only at `readOnlyRepoPath(repo)`; it removes
   * the copy when the turn ends. None: the Run sees only its Target Repo.
   */
  readonly readOnlyRepos?: readonly ReadOnlyRepo[];
  /**
   * The MCP connections the Run may use (ADR-0023), by name: the runner gives
   * Claude Code one HTTP MCP server for each, at the sandbox gateway's
   * `/mcp/<name>` with the turn's key. Which tools it may call is decided by
   * the gateway on every request, asking the Foreman. None: no connection.
   */
  readonly mcpConnections?: readonly string[];
  /**
   * One plain coding agent session, as a Benchmark's Baseline is: `prompt`
   * alone, with no reply protocol, Brain, skills plugin or MCP server, so it
   * never asks and is finished when the session ends. All it did is then on
   * its branch, committed, however it ended. The runner refuses it together
   * with `skills`, `mcpConnections`, `finishCheck` or `diffCheck`, and stops it if Claude Code
   * loads a plugin or MCP server all the same. The Foreman never asks for one.
   */
  readonly plainSession?: true;
  /**
   * A Second-vendor Reviewer's Run (ADR-0024): another company's agent on
   * `model`, not Claude Code. It gets the vendor's API key through the
   * sandbox gateway and none of the factory's other credentials, nor the
   * Brain, Skills, MCP connections or secrets, since whatever it reads
   * goes to that company. It never asks: its last words are its review. Its
   * Cost is its tokens at `prices`, which also stop it at `budgetUsd`.
   */
  readonly secondVendor?: SecondVendorRequest;
}

/** How a sandbox's packages are brought in line with its branch, from the Run Recipe's Sync and Warm inputs sections. */
export interface SyncStep {
  /** A shell command, run from the repo's root inside the sandbox. */
  readonly command: string;
  readonly timeoutSeconds: number;
  /** The Warm inputs: repo-relative files and folders, at least one. */
  readonly inputs: readonly string[];
}

/** A repo a Run reads but never changes, mounted read-only in its sandbox at `readOnlyRepoPath(repo)`. */
export interface ReadOnlyRepo {
  /** The repo, as `owner/name` or a Local repo's `local/…`. */
  readonly repo: string;
  /**
   * A branch of the repo's clone to read it from, such as the Order's
   * Integration Branch there. None: its default branch as its host has it
   * when the turn starts.
   */
  readonly branch?: string;
  /** The exact commit to read it at, which wins over `branch`: a copy pinned to where the repo stood when the Run started. */
  readonly commit?: string;
}

/** A Companion repo's app, as a Verifier Run's runner starts it beside the Run's sandbox. */
export interface CompanionApp {
  /** The Companion repo, as `owner/name`. */
  readonly repo: string;
  /**
   * The branch of the Companion repo its app runs from. None: the repo's
   * default branch as it is on its host when the turn starts. (A Companion
   * repo the Order changes will run from the Order's Integration Branch
   * there, #212.)
   */
  readonly ref?: string;
  /** Its Repo image (ADR-0018): the image its own Runs start in now. */
  readonly image: string;
  /** The port its app must listen on, from the Companions section. */
  readonly port: number;
  /** Its own Sync step, run before Boot as before a Run's agent (`RunRequest.sync`): the Order may have changed its packages. None on its default branch, which its image was built from. */
  readonly sync?: SyncStep;
  /** How its app is started, from its own Run Recipe on its default branch. */
  readonly boot: CompanionBoot;
  /**
   * The dev values of its own Run Recipe's Required secrets, by name: for
   * its app's process only, never the Verifier's, and never saved, logged or
   * baked into an image (ADR-0007).
   */
  readonly secrets?: Readonly<Record<string, string>>;
}

/** The shell commands that start a repo's app without an agent (a Companion repo's, or a Target Repo's on its own), from its Run Recipe, run from its repo's root. */
export interface CompanionBoot {
  /** Its Boot command, which keeps running: started in the background. */
  readonly boot: string;
  /** Its Seed command, run once Boot has started; none when the recipe says None. */
  readonly seed?: string;
  /** Its Health check command, tried until it passes. */
  readonly healthCheck: string;
  /** How long the health check may take to pass, in seconds. */
  readonly healthCheckSeconds: number;
}

/** What a resumed turn gets besides the owner's reply. */
export interface ResumedTurn {
  /** Production credentials the owner approved, by name, for this turn's environment only (ADR-0007). */
  readonly secrets?: Readonly<Record<string, string>>;
}

export interface RunHandle {
  readonly runId: string;
}

/** A question an agent asks the owner, with the answer it would pick itself. */
export interface AgentQuestion {
  readonly question: string;
  readonly recommendedAnswer?: string;
}

/**
 * The tokens a Run consumed and Claude Code's API-equivalent dollar estimate
 * for them. On a subscription token this is a measure, not a charge; on an API key it is what Anthropic bills.
 */
export interface Cost {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheCreationInputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly estimatedUsd: number;
}

/** Something a working agent did, for a Run's activity stream. */
export type RunActivity =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "toolCall"; readonly name: string; readonly args: string }
  | { readonly kind: "finishCheck"; readonly check: FinishCheck }
  /**
   * A call to one of its MCP connections' tools, as the sandbox gateway
   * reported it to the Foreman (`McpRunGateway.report`): the connection, the
   * tool, its arguments shortened, and what came of it. Never a token or the
   * result.
   */
  | ({ readonly kind: "mcpCall" } & McpCallOutcome)
  /**
   * It loaded one of its Skills from the Skill Library (the `library`
   * plugin) with the Skill tool, by its name there. The Foreman adds it, with
   * the version the Run started with, to the Run's Skills used; it isn't an
   * entry in the activity stream, which has the Skill tool call already.
   */
  | { readonly kind: "skillLoaded"; readonly name: string };

/**
 * One finish check of an Implementer's turn: the Target Repo's tests, run in
 * the sandbox when the agent says it's done. Or why there was none.
 */
export interface FinishCheck {
  readonly outcome: "passed" | "failed" | "skipped";
  /** The test command that ran. */
  readonly command?: string;
  /** The bounded tail of a failing run's output. */
  readonly output?: string;
  /**
   * A pass's tree: `git write-tree` of the worktree the tests passed on (its
   * tracked files and untracked ones that aren't ignored). The Foreman hands
   * it to the Ticket's next pass, which then doesn't run the tests on the same tree.
   */
  readonly tree?: string;
  /**
   * A pass the hook didn't run again: no file in the worktree changed since
   * the test command last passed there, at this time (ISO-8601).
   */
  readonly unchangedSince?: string;
  /** The tests ran past their time limit (in seconds), which counts as failing. */
  readonly timedOut?: boolean;
  readonly timeLimitSeconds?: number;
  /**
   * Set when the failing check blocked the agent from finishing: it keeps
   * working, on this continuation (1 or 2). A check without one is the turn's last.
   */
  readonly continuation?: number;
  /**
   * The cheap checks that found something before the tests, which then didn't
   * run: the Diff check, the evidence map, or both. `output` has what they
   * found. Always a continuation: once those are spent, the tests run as before.
   */
  readonly foundBeforeTests?: readonly FinishCheckStage[];
  /**
   * The Run Recipe's Lint, run before the tests: how it went. When it failed,
   * the tests didn't run, and the fields above describe no test result. A
   * check without Lint (or from a hook from before it) has none.
   */
  readonly lint?: FinishCheckLintResult;
  /** Why a check was skipped. */
  readonly reason?: string;
  /** How long the hook's checks took, in milliseconds, as it measured them (hooks from before it measured send none). */
  readonly durationMs?: number;
}

/** A check the finish-check hook makes before the tests (finish-check-stop-hook.ts). */
export type FinishCheckStage = "diffCheck" | "evidenceMap";

/** How an Implementer Run's finish check runs its Target Repo's tests, from the Run Recipe's Test section. */
export interface FinishCheckRequest {
  /** A shell command, run from the repo's root inside the sandbox. */
  readonly command: string;
  /** Past this, the tests count as failing. */
  readonly timeoutSeconds: number;
  /**
   * The Run Recipe's `## Test (failed first)` command, which reruns only the
   * tests that failed: after a failure the finish check runs it first, and
   * `command` once it passes (both within the one time limit).
   */
  readonly failedFirstCommand?: string;
  /** The tree an earlier pass of the Ticket passed these tests on: the finish check doesn't run them again on the same tree. */
  readonly passedTree?: PassedTree;
  /** The Run Recipe's `## Lint` command, run on its own before the tests at every stop: a failure stops the tests. */
  readonly lint?: FinishCheckLint;
}

/** The Run Recipe's Lint command and its own time limit (2 minutes by default, 3 at most). */
export interface FinishCheckLint {
  /** A shell command, run from the repo's root inside the sandbox; it should only check, never fix files. */
  readonly command: string;
  /** Past this, Lint counts as failing. */
  readonly timeoutSeconds: number;
}

/** How Lint went at one finish check, recorded apart from the tests. */
export interface FinishCheckLintResult {
  readonly outcome: "passed" | "failed";
  /** The Lint command that ran. */
  readonly command: string;
  /** The bounded tail of a failing Lint's output. */
  readonly output?: string;
  /** Lint ran past its time limit (in seconds), which counts as failing. */
  readonly timedOut?: boolean;
  readonly timeLimitSeconds?: number;
}

/** A tree a Ticket's tests passed on, from its finish check's report, with the test command and when (ISO-8601). */
export interface PassedTree {
  readonly tree: string;
  readonly command: string;
  readonly at: string;
}

/** The owner's Claude plan refused more work until it resets. */
export interface PlanLimit {
  /** ISO-8601, when the plan's limit resets, if the agent said. */
  readonly resetsAt?: string;
  /** What the agent reported, e.g. "You've hit your session limit · resets 3:45pm". */
  readonly message: string;
}

/** Why Claude's account refused the work: its credit ran out, or it refused the credential. */
export type ClaudeAccountRefusalKind = "credit" | "credential";

/**
 * Claude's account refused the work: its credit ran out ("Credit balance is
 * too low"), or Claude refused the credential (401, an invalid or revoked
 * key, an expired subscription token). No retry fixes it until the owner does.
 */
export interface ClaudeAccountRefusal {
  readonly kind: ClaudeAccountRefusalKind;
  /** What the agent reported, with anything shaped like a credential redacted. */
  readonly message: string;
}

/** An issue a Run wants filed. */
export interface RequestedIssue {
  readonly title: string;
  /** Markdown. */
  readonly body: string;
  readonly labels: readonly string[];
}

export type RunEvent =
  | {
      /** The Run asks the owner these questions, in order, and waits for one reply. */
      readonly type: "RunAsked";
      readonly runId: string;
      readonly questions: readonly AgentQuestion[];
      /** What the agent says before its questions. */
      readonly preamble?: string;
    }
  | {
      /**
       * A devops Run needs real (production) credentials and waits, like a
       * Run that asked, until the owner approves or denies them. Only the
       * secrets' names travel; the runner never sees a value it wasn't given.
       */
      readonly type: "RunRequestedCredentials";
      readonly runId: string;
      /** Names of the Run Recipe's Required secrets it needs. */
      readonly secrets: readonly string[];
      /** Why it needs them, in the agent's words. */
      readonly reason: string;
    }
  | {
      /**
       * An Implementer Run wants issues filed in its Ticket's Target Repo
       * (#362), which no sandbox can do itself, and waits, like a Run that
       * asked, until the owner decides. The reply that resumes it has their numbers.
       */
      readonly type: "RunRequestedIssues";
      readonly runId: string;
      /** As the agent wrote them; none when its block couldn't be read. */
      readonly issues: readonly RequestedIssue[];
    }
  | {
      readonly type: "RunFinished";
      readonly runId: string;
      /** The agent's last words, if it has any for the owner. */
      readonly summary?: string;
      /** The branch the Run's commits landed on, if it worked in one. */
      readonly branch?: string;
      /** The Run's commits, oldest first, by sha. */
      readonly commits?: readonly string[];
      /** Its Diff check, when the request had one: rule, path and line of each finding, never what matched. */
      readonly diffCheck?: DiffCheckResult;
    }
  | {
      readonly type: "RunFailed";
      readonly runId: string;
      readonly reason: string;
      /** Set when the Run failed because the owner's plan hit its usage limit. */
      readonly planLimit?: PlanLimit;
      /**
       * Set when the Run failed because Claude's account refused the work:
       * never the Run's doing, so it isn't a failed attempt, and every open
       * Order is held until the owner resumes (see pauses.ts).
       */
      readonly account?: ClaudeAccountRefusal;
      /** `false` when a retry can't fix the failure, e.g. an unsafe Target Repo clone: the owner decides. */
      readonly retry?: false;
      /** Set when Claude Code stopped the Run at its budget (`RunRequest.budgetUsd`). */
      readonly budgetReached?: true;
      /** Set when the turn was cut off before Claude Code gave its Cost: what it spent is unknown, up to the Run's budget. */
      readonly costUnknown?: true;
      /**
       * Set when the Run failed before its agent started, while its worktree
       * was made or its sandbox started: never the agent's doing, so it isn't
       * a failed attempt (see sandbox-failures.ts).
       */
      readonly sandbox?: true;
      /**
       * Set when the Run didn't start because the sandbox network is locked
       * and its sandbox gateway is down (ADR-0012): never the agent's doing,
       * so it isn't a failed attempt, and the owner gets an Inbox item to retry
       * once it's fixed (see sandbox-gateway.ts).
       */
      readonly gatewayDown?: true;
    }
  | {
      /** The agent did something. It changes nothing about the Run; it feeds the Run's activity stream. */
      readonly type: "RunProgressed";
      readonly runId: string;
      readonly activity: RunActivity;
    }
  | {
      /**
       * The agent proposes a change to the Brain. Agents never write the Brain
       * themselves (ADR-0003): the Foreman commits a Dossier section at once and
       * puts every other proposal in the Inbox for the owner's approval.
       */
      readonly type: "RunProposedBrainChange";
      readonly runId: string;
      readonly proposal: BrainProposal;
    }
  | {
      /** The Run's Cost so far, over all its turns. Reported before the Run asks, finishes or fails. */
      readonly type: "RunCostUpdated";
      readonly runId: string;
      readonly cost: Cost;
      /** Every model Claude Code says the turn used, its small background one too, by name, sorted. */
      readonly models?: readonly string[];
    };

/**
 * A change an agent proposes to the Brain. Only the Foreman turns it into
 * pages and commits it, and only the kinds below exist.
 */
export type BrainProposal =
  | {
      /** A section for a Dossier: the Run's own Order's, unless `dossier` names another one by path. */
      readonly kind: "dossier";
      readonly heading: string;
      /** Markdown. */
      readonly text: string;
      readonly dossier?: string;
    }
  | {
      /** A new cross-repo decision. `corrects` is the Brain path of an earlier page it corrects. */
      readonly kind: "decision";
      readonly title: string;
      readonly text: string;
      readonly corrects?: string;
      /**
       * The Order's Target Repos the decision is about, two or more: a
       * contract between them (an endpoint and its caller, the merge order).
       * Only a multi-repo Order's Runs name them.
       */
      readonly repos?: readonly string[];
    }
  | {
      /** A new line for the owner's working preferences. */
      readonly kind: "preference";
      readonly text: string;
    }
  | {
      /**
       * A lesson learned, e.g. in a retro. A "factory" lesson (the default) is
       * committed to the Brain; a "repo" lesson is about the Order's Target
       * Repo alone and becomes a pull request against its agent instructions,
       * or against the repo's markdown file at `path`.
       */
      readonly kind: "lesson";
      readonly title: string;
      readonly text: string;
      readonly scope?: LessonScope;
      readonly path?: string;
      /**
       * The Target Repo a repo lesson is about. A multi-repo Order's repo
       * lesson must name one of its repos; a one-repo Order's defaults to its
       * repo, and the Foreman leaves the field out then.
       */
      readonly repo?: string;
      /** Who a Brain lesson is for; untagged means everyone. A repo lesson has none: every agent reads the repo's instructions. */
      readonly audience?: readonly LessonAudience[];
      /** Which areas of code a Brain lesson applies to; untagged means all. */
      readonly areas?: readonly LessonArea[];
      /** Only from the Foreman: the tags a Brain lesson asked for that the factory doesn't have, for the owner to aim it (lesson-tags.ts). */
      readonly unknownTags?: UnknownLessonTags;
      /**
       * The id of a Brain lesson whose mistake this Order made again: approving
       * counts one more recurrence on that lesson instead of adding a new one.
       * `title` is then that lesson's and `text` says how it happened again.
       */
      readonly repeats?: string;
      /**
       * Only from the Retro: the id of a Brain lesson to retire, since it is
       * fixed, repeated by another or contradicted. Approving deletes it.
       * `title` is then that lesson's and `text` says why.
       */
      readonly retires?: string;
      /**
       * Only from the Foreman, never an agent: a repo lesson that adds a Diff
       * check rule (`text`, one line) to the Run Recipe, enforcing the Brain
       * lesson with this id. Approving marks that lesson enforced there.
       */
      readonly enforces?: string;
    }
  | {
      /**
       * Only from the Retro: an issue for the factory's own repo, when the fix
       * is in the factory's own code or prompts (factory-issues.ts).
       * Approving opens it with exactly this title and text; it isn't a Brain
       * page, but waits for the owner like one.
       */
      readonly kind: "factory-issue";
      readonly title: string;
      /** Markdown. */
      readonly text: string;
      /** The id of the Brain lesson about the same problem, which approving marks with the issue. */
      readonly lesson?: string;
      /** Only from the Foreman: the factory's own repo, `owner/name`, where the issue goes. */
      readonly repo?: string;
    };

/** Where a lesson belongs: the factory's Brain, or the Order's Target Repo. */
export type LessonScope = "factory" | "repo";
