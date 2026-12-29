import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkDiff,
  CREDENTIALS_ROLE,
  errorText,
  runBranch,
  MAX_FINISH_CHECK_CONTINUATIONS,
  timeLimitWords,
  pathMatchesAny,
  usd,
  LIBRARY_PLUGIN,
  SKILLS_PLUGIN,
  type AgentRunner,
  type AppStartRequest,
  type AppStartResult,
  type BrainProposal,
  type CitedTestsRequest,
  type CitedTestsResult,
  type Cost,
  type DiffCheckResult,
  type DiffCheckRules,
  type FinishCheck,
  type FinishCheckLint,
  type FinishCheckLintResult,
  type ReattachedRun,
  type ResumedTurn,
  type RunEvent,
  type RunHandle,
  type RunRequest,
  type StateStore,
  type TestRunRequest,
  type TestRunResult,
  type WorkInProgress,
} from "@software-factory/foreman";
import { CREDENTIALS_PROTOCOL, extractBrainProposals, FINISH_CHECK_PROTOCOL, interpretReply, ISSUES_PROTOCOL, MCP_ASK_PROTOCOL, REPLY_PROTOCOL } from "./reply.ts";
import { CodexTranscript } from "./codex-agent.ts";
import { syncProtocol } from "./sync-at-start.ts";
import { CITED_TESTS_ERRORS, citedTestsResult, citedTestsScript } from "./cited-tests.ts";
import { SandboxGatewayDown, SandboxRefused, SandboxStartFailed, SessionLost, WorkNotKept, type AgentStreamEvent, type ClaudeCredential, type Sandbox, type SandboxResult, type SandboxStepResult } from "./sandbox.ts";
import { removeLibraryPlugin, writeLibraryPlugin } from "./library-plugin.ts";
import { addCost, costSince, maxTotals, NO_COST, Transcript, type SessionTotals } from "./transcript.ts";
import { WorkLog } from "./work-log.ts";

/** Opus for the Roles that judge, Sonnet for the ones that build (spec: "model per Role"). */
export const DEFAULT_MODELS: Readonly<Record<string, string>> = {
  pm: "claude-opus-5-5",
  verifier: "claude-opus-5-5",
};
export const DEFAULT_MODEL = "claude-sonnet-5-5";

export interface SandcastleAgentRunnerOptions {
  /** Where each agent invocation runs: `sandcastleSandbox()` for real, a scripted one in tests. */
  readonly sandbox: Sandbox;
  /** Model per Role; Roles not listed use `defaultModel`. */
  readonly models?: Readonly<Record<string, string>>;
  readonly defaultModel?: string;
  /**
   * Makes the empty host folder a Run that collects evidence (a Verifier's)
   * keeps its files in, and returns its path: `DirectoryEvidenceStore.folderFor`.
   * Without it, such a Run gets no evidence folder.
   */
  readonly evidenceFolder?: (runId: string) => Promise<string>;
  /**
   * Where the runner keeps each Run waiting on the owner (its captured
   * session, branch and Cost; never its secrets), so the runner after a
   * restart of the factory can resume it. Without one, a restart loses them.
   */
  readonly store?: StateStore;
  /**
   * The factory's Claude credential as it is now: the env file's, else the
   * Claude for the factory card's. Each Run takes it when it starts and keeps
   * it for all its turns, so a key saved or deleted later reaches only the
   * Runs that start after; with none, a new Run is refused. Without this
   * option the sandbox holds the credential itself (tests).
   */
  readonly claudeCredential?: () => ClaudeCredential | undefined;
  /**
   * Where each Run with Skills from the Skill Library gets a folder of its own
   * (named by its id) holding them as the `library` plugin, for its sandbox to
   * mount read-only. Removed once the Run is over. Default: the OS temp folder.
   */
  readonly skillsDir?: string;
  /**
   * Whether its sandboxes reach Runs' MCP connections through the gateway
   * (ADR-0023): only when the factory wired the gateway to the Foreman. The
   * Foreman gives Runs no connection otherwise.
   */
  readonly reachesMcpConnections?: boolean;
  /** Why a Second-vendor Reviewer (ADR-0024) can't start now, or undefined when it can: asked before each one. Without it, none can. */
  readonly secondVendorProblem?: () => string | undefined;
}

/** Why a Run isn't started without a Claude credential: what to do, naming the card and the env variable. */
export const NO_CLAUDE_CREDENTIAL =
  "The factory has no Claude credential, so the Run was not started: paste an Anthropic API key on Factory settings → Claude for the factory, " +
  "or set ANTHROPIC_API_KEY in the env file, then retry.";

/** Why a Run with no sandbox image (saved by a runner from before per-Run images) didn't go on. */
export const NO_IMAGE = "The Run has no sandbox image to work in (it was saved before the factory chose one per Run), so it starts again.";

/** A Run's id, as `startRun` makes it: a random UUID. */
const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A Run waiting on the owner, as the runner keeps it across a restart. */
interface SavedRun {
  readonly id: string;
  readonly request: Omit<RunRequest, "secrets" | "skills"> & { readonly targetRepo: string };
  readonly branch: string;
  readonly model: string;
  readonly sessionId?: string;
  readonly cost: Cost;
  readonly commits: readonly string[];
  readonly evidenceDir?: string;
  readonly pluginDir?: string;
}

interface SavedRuns {
  readonly version: 1;
  readonly runs: readonly SavedRun[];
  readonly sessions: readonly (readonly [string, SessionTotals])[];
}

type RunState = "Running" | "WaitingOnOwner" | "Finished" | "Failed" | "Stopped";

interface Run {
  readonly id: string;
  /** Its request, without its Skills' files: those are in `pluginDir`. */
  request: Omit<RunRequest, "skills"> & { readonly targetRepo: string };
  readonly branch: string;
  readonly model: string;
  onEvent: (event: RunEvent) => Promise<void>;
  state: RunState;
  sessionId?: string;
  cost: Cost;
  commits: string[];
  /** The host folder its evidence files go in, for a Run that collects evidence. */
  evidenceDir?: string;
  /** The host folder holding its Skills from the Skill Library as the `library` plugin, for a Run that has any. */
  pluginDir?: string;
  /**
   * Its Skills as it started with them, kept in memory (never saved) while it
   * works or once it finished, so a finished Run the Foreman continues gets
   * them again in a new folder: every turn has the same Skills.
   */
  skills?: NonNullable<RunRequest["skills"]>;
  controller?: AbortController;
  /** Events reach the Foreman one at a time, in order. */
  reports: Promise<void>;
  /** Set while the Supervisor interrupts the Run's turn: what happens once it has ended. */
  interruption?: { readonly kind: "steer"; readonly guidance: string } | { readonly kind: "hold" };
  /** What it said and saw lately, for the Supervisor. Not kept across a restart. */
  work?: WorkLog;
  /** The factory's Claude credential it started with, for every turn and the Supervisor. In memory only: never saved. */
  claude?: ClaudeCredential;
}

/** Whether the Run is a Ticket's Implementer, the only one whose issues the factory files (#362). */
function mayFileIssues(request: RunRequest): boolean {
  return request.ticketId !== undefined && request.readOnly !== true && request.plainSession !== true;
}

/**
 * The real agent runner: each Run is Claude Code in a Sandcastle sandbox, on
 * its own named branch of the Target Repo. A Run's turn ends with questions
 * or with the completion signal (see REPLY_PROTOCOL). Questions leave the Run
 * waiting; the owner's reply resumes the same captured Claude Code session.
 * Each turn's tokens and cost estimate are read from Claude Code's `result`
 * line and reported as the Run's Cost. Brain proposal blocks in a turn's last
 * words are reported to the Foreman, unchecked, before the turn's outcome.
 */
export class SandcastleAgentRunner implements AgentRunner {
  readonly #sandbox: Sandbox;
  readonly #models: Readonly<Record<string, string>>;
  readonly #defaultModel: string;
  readonly #evidenceFolder: ((runId: string) => Promise<string>) | undefined;
  readonly #claudeCredential: (() => ClaudeCredential | undefined) | undefined;
  readonly #skillsDir: string;
  readonly reachesMcpConnections: boolean;
  readonly #secondVendorProblem: () => string | undefined;
  readonly #runs = new Map<string, Run>();
  /** The turns at work, a stopped Run's too until its sandbox is gone. */
  readonly #atWork = new Set<Promise<void>>();
  /** Each Claude Code session's totals at the end of its last turn, so a resumed turn's Cost is a difference. */
  readonly #sessions = new Map<string, SessionTotals>();

  readonly #store: StateStore | undefined;
  /** The waiting Runs kept before a restart, read once, before anything is saved over them. */
  readonly #loaded: Promise<void>;
  /** Saves reach the store one at a time, in order. */
  #saving: Promise<void> = Promise.resolve();

  constructor(options: SandcastleAgentRunnerOptions) {
    this.#sandbox = options.sandbox;
    this.#models = { ...DEFAULT_MODELS, ...options.models };
    this.#defaultModel = options.defaultModel ?? DEFAULT_MODEL;
    this.#evidenceFolder = options.evidenceFolder;
    this.#claudeCredential = options.claudeCredential;
    this.#store = options.store;
    this.#skillsDir = options.skillsDir ?? join(tmpdir(), "software-factory-run-skills");
    this.reachesMcpConnections = options.reachesMcpConnections === true;
    this.#secondVendorProblem = options.secondVendorProblem ?? (() => "this factory's sandboxes have no way to a second vendor");
    this.#loaded = this.#load().catch((error: unknown) => console.error("The agent runner could not read its saved Runs", error));
  }

  /** Why a Second-vendor Reviewer can't start now, if it can't. */
  secondVendorProblem(): string | undefined {
    return this.#secondVendorProblem();
  }

  /**
   * At the factory's start, before recovery starts any Run's work again: the
   * sandbox containers an earlier factory process left running (killed with
   * its Runs at work, their agents still going) are stopped and removed, so
   * they no longer work on the Runs' branches beside the new ones.
   */
  async stopLeftoverSandboxes(): Promise<void> {
    await this.#sandbox.stopLeftovers?.();
  }

  /**
   * After a restart of the factory: a Run this runner still has goes on
   * reporting to `onEvent`. A Run that was waiting on the owner is resumed
   * from its saved session, with `turn.secrets` (its dev values) in its
   * environment again. A Run that was working died with the factory's
   * process, as its agent did: it is lost.
   */
  async reattach(runId: string, onEvent: (event: RunEvent) => Promise<void>, turn: ResumedTurn = {}): Promise<ReattachedRun> {
    await this.#loaded;
    const run = this.#runs.get(runId);
    if (!run || (run.state !== "Running" && run.state !== "WaitingOnOwner")) return "lost";
    run.onEvent = onEvent;
    if (turn.secrets !== undefined) run.request = { ...run.request, secrets: turn.secrets };
    return run.state === "Running" ? "working" : "waiting";
  }

  async #load(): Promise<void> {
    const saved = (await this.#store?.load()) as SavedRuns | undefined;
    if (saved?.version === 1) {
      for (const [key, totals] of saved.sessions) this.#sessions.set(key, totals);
      for (const kept of saved.runs) {
        this.#runs.set(kept.id, {
          ...kept,
          commits: [...kept.commits],
          state: "WaitingOnOwner",
          // Until the Foreman re-attaches it, nobody listens.
          onEvent: async () => {},
          reports: Promise.resolve(),
        });
      }
    }
    await this.#sweepLibraryPlugins();
  }

  /**
   * Removes the Skills folders no Run this runner has uses: a Run that was
   * working when the factory went down died with it, and left its folder.
   * Only folders named as a Run's are touched. Runs with Skills start only
   * after this, so a new Run's folder is never swept.
   */
  async #sweepLibraryPlugins(): Promise<void> {
    const kept = new Set([...this.#runs.values()].flatMap((run) => (run.pluginDir === undefined ? [] : [run.pluginDir])));
    let entries: string[];
    try {
      entries = await readdir(this.#skillsDir);
    } catch {
      return;
    }
    for (const entry of entries) {
      const folder = join(this.#skillsDir, entry);
      if (RUN_ID.test(entry) && !kept.has(folder)) {
        await removeLibraryPlugin(folder).catch((error: unknown) => console.error(`The agent runner could not remove the left-over Skills in ${folder}`, error));
      }
    }
  }

  /** Keeps every Run waiting on the owner, without its secrets, for the runner after a restart. */
  #save(): void {
    const store = this.#store;
    if (!store) return;
    this.#saving = this.#saving
      .then(() => this.#loaded)
      .then(() => {
        const runs = [...this.#runs.values()]
          .filter((run) => run.state === "WaitingOnOwner")
          .map((run): SavedRun => {
            const { secrets: _, companions, ...rest } = run.request;
            // A Companion's secrets are never kept either: after a restart its app starts without them.
            const request = { ...rest, ...(companions !== undefined && { companions: companions.map(({ secrets: _secrets, ...companion }) => companion) }) };
            return {
              id: run.id,
              request,
              branch: run.branch,
              model: run.model,
              ...(run.sessionId !== undefined && { sessionId: run.sessionId }),
              cost: run.cost,
              commits: run.commits,
              ...(run.evidenceDir !== undefined && { evidenceDir: run.evidenceDir }),
              ...(run.pluginDir !== undefined && { pluginDir: run.pluginDir }),
            };
          });
        const saved: SavedRuns = { version: 1, runs, sessions: [...this.#sessions] };
        return store.save(saved);
      })
      .catch((error: unknown) => console.error("The agent runner could not save its waiting Runs", error));
  }

  async startRun(request: RunRequest, onEvent: (event: RunEvent) => Promise<void>): Promise<RunHandle> {
    const { skills = [], ...rest } = request;
    const { targetRepo } = rest;
    if (!targetRepo) throw new Error("A real Run needs the Order's Target Repo.");
    if (rest.plainSession === true && (skills.length > 0 || (rest.mcpConnections ?? []).length > 0 || rest.finishCheck !== undefined || rest.diffCheck !== undefined)) {
      throw new Error("A plain session gets no Skills, MCP connections, finish check or Diff check.");
    }
    if (rest.secondVendor !== undefined && (rest.readOnly !== true || skills.length > 0 || (rest.mcpConnections ?? []).length > 0 || rest.secrets !== undefined)) {
      throw new Error("A Second-vendor Reviewer is read-only and gets no Skills, MCP connections or secrets.");
    }
    const id = randomUUID();
    // The folder exists before the sandbox starts, so it can be mounted; a Run that can't keep evidence doesn't start.
    const evidenceDir =
      request.collectsEvidence === true && this.#evidenceFolder !== undefined ? await this.#evidenceFolder(id) : undefined;
    // Its Skills are copied once, as they were when it started: every turn sees these versions, whatever the library does meanwhile.
    // Not before the left-over folders are swept, which would take this one too.
    if (skills.length > 0) await this.#loaded;
    const pluginDir = skills.length > 0 ? await this.#libraryPlugin(id, skills) : undefined;
    const run: Run = {
      id,
      request: { ...rest, targetRepo },
      branch: runBranch(request, id),
      model: request.model ?? this.#models[request.role] ?? this.#defaultModel,
      onEvent,
      state: "Running",
      cost: NO_COST,
      commits: [],
      ...(evidenceDir !== undefined && { evidenceDir }),
      ...(pluginDir !== undefined && { pluginDir, skills }),
      reports: Promise.resolve(),
    };
    this.#runs.set(id, run);
    if (rest.secondVendor === undefined) this.#takeClaudeCredential(run);
    this.#turn(run, request.prompt);
    return { runId: id };
  }

  /** Writes the Run's Skills into a folder of its own as the `library` plugin; a Run whose Skills can't be written doesn't start. */
  async #libraryPlugin(runId: string, skills: NonNullable<RunRequest["skills"]>): Promise<string> {
    const folder = join(this.#skillsDir, runId);
    try {
      await writeLibraryPlugin(folder, skills);
    } catch (error) {
      await removeLibraryPlugin(folder).catch(() => {});
      throw error;
    }
    return folder;
  }

  /** A Run that is over needs its Skills no more. */
  #removeLibraryPlugin(run: Run): void {
    const folder = run.pluginDir;
    if (folder === undefined) return;
    delete run.pluginDir;
    removeLibraryPlugin(folder).catch((error: unknown) => console.error(`The agent runner could not remove Run ${run.id}'s Skills`, error));
  }

  async resumeRun(runId: string, reply: string, turn: ResumedTurn = {}): Promise<void> {
    const run = this.#require(runId);
    if (run.state !== "WaitingOnOwner") throw new Error(`Run ${runId} is ${run.state}, not waiting on the owner`);
    run.state = "Running";
    this.#save();
    // Approved credentials join this one turn's environment only (ADR-0007): they are never saved with the Run, and the
    // sandbox passes them in a private file that it deletes when the turn ends, never on a command line.
    this.#turn(run, reply, run.sessionId, turn.secrets);
  }

  /**
   * The Foreman sends a finished Run's work back (an Onboarding whose image
   * didn't build, or whose tests failed in it): the same session goes on, on
   * the same branch and in the same image, with `prompt`. Only while this
   * runner still has the Run: a finished Run isn't kept across a restart.
   */
  async continueRun(runId: string, prompt: string): Promise<void> {
    const run = this.#require(runId);
    if (run.state !== "Finished") throw new Error(`Run ${runId} is ${run.state}, not finished`);
    if (run.sessionId === undefined) throw new Error(`Run ${runId}'s session was not captured, so it can't be continued`);
    // Its Skills went with its last turn: written again, as they were when it started, and checked as on every turn.
    if (run.skills !== undefined && run.pluginDir === undefined) run.pluginDir = await this.#libraryPlugin(run.id, run.skills);
    run.state = "Running";
    this.#turn(run, prompt, run.sessionId);
  }

  /** The factory's Claude credential the Run started with, for the Supervisor's assessments of it; undefined for a Run it doesn't know or that has none. */
  claudeCredentialOf(runId: string): ClaudeCredential | undefined {
    return this.#runs.get(runId)?.claude;
  }

  /** The Run keeps the factory's Claude credential as it is now, unless it already has one (a Run kept across a restart takes it at its next turn). */
  #takeClaudeCredential(run: Run): void {
    if (run.claude !== undefined || this.#claudeCredential === undefined) return;
    const credential = this.#claudeCredential();
    if (credential !== undefined) run.claude = credential;
  }

  async stopRun(runId: string): Promise<void> {
    const run = this.#require(runId);
    if (run.state !== "Running" && run.state !== "WaitingOnOwner") return;
    const waiting = run.state === "WaitingOnOwner";
    run.state = "Stopped";
    run.controller?.abort(new Error(`Run ${runId} was stopped`));
    this.#removeLibraryPlugin(run);
    delete run.skills;
    if (waiting) this.#save();
  }

  /**
   * Resolves once no agent is at work. `stopRun` only tells one to stop: its
   * sandbox, and what it may spend, end a little later. For a caller that
   * must know nothing spends any more, such as a Benchmark between two runs.
   */
  async whenIdle(): Promise<void> {
    while (this.#atWork.size > 0) await Promise.all(this.#atWork);
  }

  /**
   * The Supervisor's steer: the turn at work is aborted, as stopping would,
   * and once it has ended the same session is resumed with `guidance`, as an
   * owner's reply would be. The interrupted turn reports its Cost, never an
   * outcome.
   */
  async steerRun(runId: string, guidance: string): Promise<void> {
    this.#interrupt(runId, { kind: "steer", guidance });
  }

  /** The Supervisor's Question: the turn at work is aborted and the Run's session waits for the owner's answer. */
  async holdRun(runId: string): Promise<void> {
    this.#interrupt(runId, { kind: "hold" });
  }

  #interrupt(runId: string, interruption: NonNullable<Run["interruption"]>): void {
    const run = this.#require(runId);
    if (run.state !== "Running") throw new Error(`Run ${runId} is ${run.state}, not working`);
    if (run.interruption !== undefined) throw new Error(`Run ${runId} is already being interrupted`);
    run.interruption = interruption;
    run.controller?.abort(new Error(`Run ${runId} was interrupted by the Supervisor`));
  }

  async workInProgress(runId: string): Promise<WorkInProgress> {
    const run = this.#require(runId);
    let branch = {};
    try {
      branch =
        (await this.#sandbox.inspect?.({
          targetRepo: run.request.targetRepo,
          branch: run.branch,
          ...(run.request.baseBranch !== undefined && { baseBranch: run.request.baseBranch }),
        })) ?? {};
    } catch (error) {
      console.error(`The agent runner could not read Run ${runId}'s work so far`, error);
    }
    const tail = run.work?.tail;
    const testOutput = run.work?.testOutput;
    const finishing = run.work?.saidDone === true;
    return { ...branch, ...(finishing && { finishing }), ...(tail !== undefined && { outputTail: tail }), ...(testOutput !== undefined && { testOutput }) };
  }

  /**
   * Runs the Target Repo's tests in a sandbox, in the background: no agent,
   * so no tokens, and none of the factory's or the Run Recipe's secrets. The
   * sandbox works on a throwaway branch cut from `request.branch`, so nothing
   * lands on the branch under test. With `request.lint`, Lint runs first in
   * that sandbox, and a failing Lint stops there.
   */
  async runTests(request: TestRunRequest, onResult: (result: TestRunResult) => Promise<void>): Promise<void> {
    const { lint } = request;
    const runInSandbox = async (): Promise<TestRunResult> => {
      if (this.#sandbox.runCommand === undefined) return { outcome: "failed", error: "This sandbox can't run tests." };
      try {
        const ran = await this.#sandbox.runCommand({
          targetRepo: request.targetRepo,
          image: request.image,
          branch: request.testBranch,
          baseBranch: request.branch,
          command: request.test.command,
          timeoutSeconds: request.test.timeoutSeconds,
          ...(lint !== undefined && { before: { command: lint.command, timeoutSeconds: lint.timeoutSeconds } }),
        });
        const linted = lint === undefined || ran.before === undefined ? {} : { lint: lintResult(lint, ran.before) };
        if (ran.exitCode === undefined) return { outcome: "failed", ...linted };
        const output = ran.output === "" ? {} : { output: ran.output };
        if (ran.timedOut === true) return { outcome: "failed", ...output, timedOut: true, ...linted };
        return { outcome: ran.exitCode === 0 ? "passed" : "failed", ...output, ...linted };
      } catch (error) {
        const failed = { outcome: "failed", error: errorText(error) } as const;
        return error instanceof SandboxStartFailed || error instanceof SandboxGatewayDown ? { ...failed, sandbox: true } : failed;
      }
    };
    runInSandbox()
      .then(onResult)
      .catch((error: unknown) => console.error(`The tests of ${request.targetRepo} could not report`, error));
  }

  /** Runs a Ticket's cited tests on the code from before it, in the background, in a sandbox of its own: no agent, so no tokens, and no secrets. */
  async runCitedTests(request: CitedTestsRequest, onResult: (result: CitedTestsResult) => Promise<void>): Promise<void> {
    const runInSandbox = async (): Promise<CitedTestsResult> => {
      if (this.#sandbox.runCommand === undefined) return { files: {}, error: "This sandbox can't run tests." };
      try {
        const ran = await this.#sandbox.runCommand({
          targetRepo: request.targetRepo,
          image: request.image,
          branch: request.testBranch,
          baseBranch: request.branch,
          command: citedTestsScript(request),
          timeoutSeconds: request.test.timeoutSeconds + (request.sync?.timeoutSeconds ?? 0),
        });
        const files = citedTestsResult(ran.output ?? "", request.files);
        if (ran.timedOut === true) return { files, timedOut: true };
        if (ran.exitCode === 0) return { files };
        return { files, error: CITED_TESTS_ERRORS[ran.exitCode ?? -1] ?? `The cited tests' script failed (exit ${ran.exitCode}).` };
      } catch (error) {
        return { files: {}, error: errorText(error) };
      }
    };
    runInSandbox()
      .then(onResult)
      .catch((error: unknown) => console.error(`The cited tests of ${request.targetRepo} could not report`, error));
  }

  /**
   * Starts the Target Repo's app in a sandbox of its own, in the background:
   * no agent, so no tokens, and only the request's dev secrets. The sandbox
   * has stopped it by the time its result is reported.
   */
  async startApp(request: AppStartRequest, onResult: (result: AppStartResult) => Promise<void>): Promise<void> {
    const startInSandbox = async (): Promise<AppStartResult> => {
      if (this.#sandbox.startApp === undefined) return { outcome: "failed", error: "This sandbox can't start apps." };
      try {
        const ended = await this.#sandbox.startApp({
          targetRepo: request.targetRepo,
          image: request.image,
          branch: request.appBranch,
          ...(request.commit !== undefined && { commit: request.commit }),
          boot: request.boot,
          ...(request.secrets !== undefined && { secrets: request.secrets }),
        });
        if (ended.healthy) return { outcome: "healthy" };
        return { outcome: "failed", reason: ended.reason, ...(ended.output !== undefined && { output: ended.output }) };
      } catch (error) {
        const failed = { outcome: "failed", error: errorText(error) } as const;
        return error instanceof SandboxStartFailed || error instanceof SandboxGatewayDown ? { ...failed, sandbox: true } : failed;
      }
    };
    startInSandbox()
      .then(onResult)
      .catch((error: unknown) => console.error(`The start of ${request.targetRepo}'s app could not report`, error));
  }

  /** Starts one agent turn in the background; the Run reports how it went. */
  #turn(run: Run, prompt: string, resumeSession?: string, turnSecrets?: Readonly<Record<string, string>>): void {
    const env = { ...run.request.secrets, ...turnSecrets };
    const { secondVendor } = run.request;
    const played = secondVendor === undefined ? this.#play(run, prompt, resumeSession, Object.keys(env).length > 0 ? env : undefined) : this.#playSecondVendor(run, secondVendor);
    const turn = played
      .catch((error: unknown) => console.error(`Run ${run.id} could not report its turn`, error))
      .finally(() => this.#atWork.delete(turn));
    this.#atWork.add(turn);
  }

  async #play(
    run: Run,
    prompt: string,
    resumeSession: string | undefined,
    env: Readonly<Record<string, string>> | undefined,
    { startsOver = false }: { readonly startsOver?: boolean } = {},
  ): Promise<void> {
    const transcript = new Transcript();
    const controller = new AbortController();
    run.controller = controller;
    const { budgetUsd } = run.request;
    const budgetReason = `It reached its per-Run budget of ${usd(budgetUsd ?? 0)}.`;
    // Claude Code's budget is per invocation, so each turn gets what the Run has left.
    const maxBudgetUsd = budgetUsd === undefined ? undefined : budgetUsd - run.cost.estimatedUsd;
    if (maxBudgetUsd !== undefined && maxBudgetUsd <= 0) {
      this.#end(run, "Failed", { type: "RunFailed", runId: run.id, reason: budgetReason });
      return;
    }
    this.#takeClaudeCredential(run);
    if (this.#claudeCredential !== undefined && run.claude === undefined) {
      this.#end(run, "Failed", { type: "RunFailed", runId: run.id, reason: NO_CLAUDE_CREDENTIAL, retry: false });
      return;
    }
    // Only a Run a runner from before per-Run images saved has none: never its agent's doing, so the Foreman starts it again.
    if (typeof run.request.image !== "string" || run.request.image === "") {
      this.#end(run, "Failed", { type: "RunFailed", runId: run.id, reason: NO_IMAGE, sandbox: true });
      return;
    }
    let result: SandboxResult | undefined;
    let failure: unknown;
    try {
      result = await this.#sandbox.invoke({
        runId: run.id,
        targetRepo: run.request.targetRepo,
        image: run.request.image,
        branch: run.branch,
        ...(run.request.baseBranch !== undefined && { baseBranch: run.request.baseBranch }),
        ...(run.request.readOnly === true && { readOnly: true }),
        ...(run.request.editablePaths !== undefined && { editablePaths: run.request.editablePaths }),
        ...(run.request.finishCheck !== undefined && { finishCheck: run.request.finishCheck }),
        ...(run.request.diffCheck !== undefined && { diffCheck: run.request.diffCheck }),
        ...(run.request.criteriaCount !== undefined && { criteriaCount: run.request.criteriaCount }),
        model: run.model,
        prompt,
        appendSystemPrompt:
          run.request.plainSession === true
            ? ""
            : [
                REPLY_PROTOCOL,
                ...(run.request.finishCheck !== undefined ? [FINISH_CHECK_PROTOCOL] : []),
                ...(run.request.sync !== undefined ? [syncProtocol(run.request.sync)] : []),
                ...(mayFileIssues(run.request) ? [ISSUES_PROTOCOL] : []),
                ...(run.request.role === CREDENTIALS_ROLE ? [CREDENTIALS_PROTOCOL] : []),
                ...((run.request.mcpConnections ?? []).length > 0 ? [MCP_ASK_PROTOCOL] : []),
              ].join("\n\n"),
        ...(run.request.plainSession === true && { plain: true as const }),
        ...(env !== undefined && { env }),
        ...(run.claude !== undefined && { claude: run.claude }),
        ...(run.evidenceDir !== undefined && { evidenceDir: run.evidenceDir }),
        ...(run.pluginDir !== undefined && { pluginDir: run.pluginDir }),
        ...(maxBudgetUsd !== undefined && { maxBudgetUsd }),
        ...(resumeSession !== undefined && { resumeSession }),
        // A conflict pass's merge starts its first turn; later turns find it resolved, or still in progress in a kept worktree.
        ...(resumeSession === undefined && !startsOver && run.request.mergeAtStart !== undefined && { mergeAtStart: run.request.mergeAtStart }),
        ...(run.request.sync !== undefined && { sync: run.request.sync }),
        // A Verifier's Companion repos come up again for each of its turns.
        ...(run.request.companions !== undefined && { companions: run.request.companions }),
        ...(run.request.readOnlyRepos !== undefined && { readOnlyRepos: run.request.readOnlyRepos }),
        ...(run.request.mcpConnections !== undefined && run.request.mcpConnections.length > 0 && { mcpConnections: run.request.mcpConnections }),
        signal: controller.signal,
        ...(run.request.plainSession !== true && { keepSession: () => run.interruption !== undefined }),
        onStreamEvent: (event) => this.#onStreamEvent(run, transcript, event),
      });
    } catch (error) {
      failure = error;
    }
    if (run.state !== "Running") return;
    if (failure instanceof SessionLost && run.interruption === undefined) {
      this.#report(run, { type: "RunProgressed", runId: run.id, activity: { kind: "text", text: SESSION_LOST_NOTE } });
      delete run.sessionId;
      return this.#play(run, startOverPrompt(run.request.prompt, run.work?.tail, prompt), undefined, env, { startsOver: true });
    }
    if (this.#agentNotStarted(run, failure)) return;

    const sessionId = transcript.sessionId ?? result?.sessionId ?? run.sessionId;
    if (sessionId !== undefined) run.sessionId = sessionId;
    if (result) run.commits = [...run.commits, ...result.commits.filter((sha) => !run.commits.includes(sha))];
    this.#account(run, transcript);

    const interruption = run.interruption;
    if (interruption !== undefined) {
      delete run.interruption;
      this.#afterInterruption(run, interruption);
      return;
    }

    if (run.request.plainSession === true) {
      this.#endPlainSession(run, transcript, failure, budgetReason);
      return;
    }
    if (prompt.startsWith(`/${SKILLS_PLUGIN}:`) && transcript.plugins && !transcript.plugins.some((name) => isPlugin(name, SKILLS_PLUGIN))) {
      this.#end(run, "Failed", {
        type: "RunFailed",
        runId: run.id,
        reason: `Claude Code in the sandbox didn't load the ${SKILLS_PLUGIN} plugin, so the Run's skill prompt can't run. Rebuild the sandbox image from a Dockerfile that installs it (see the factory's sandbox/Dockerfile).`,
      });
      return;
    }
    if (run.pluginDir !== undefined && transcript.plugins && !transcript.plugins.some((name) => isPlugin(name, LIBRARY_PLUGIN))) {
      this.#end(run, "Failed", {
        type: "RunFailed",
        runId: run.id,
        reason: `Claude Code in the sandbox didn't load the ${LIBRARY_PLUGIN} plugin, so the Run would have worked without its Skills from the Skill Library.`,
      });
      return;
    }
    if (transcript.result?.budgetReached) {
      this.#end(run, "Failed", { type: "RunFailed", runId: run.id, reason: budgetReason, budgetReached: true });
      return;
    }

    if (run.request.readOnly === true && run.commits.length > 0) {
      this.#end(run, "Failed", { type: "RunFailed", runId: run.id, reason: readOnlyBroken(run.commits) });
      return;
    }

    const editable = run.request.editablePaths;
    const outside = editable === undefined ? [] : (result?.changedFiles ?? []).filter((path) => !pathMatchesAny(path, editable));
    if (editable !== undefined && outside.length > 0) {
      this.#end(run, "Failed", {
        type: "RunFailed",
        runId: run.id,
        reason: `The ${run.request.role} Run may change only ${editable.join(", ")}, but its commits changed ${outside.join(", ")}.`,
      });
      return;
    }

    if (failure !== undefined || transcript.result?.isError) {
      this.#end(run, "Failed", { type: "RunFailed", runId: run.id, ...claudeCodeFailure(transcript, failure), ...costUnknown(transcript) });
      return;
    }

    // Agents never write the Brain; their proposals go to the Foreman, which checks and commits them.
    const { proposals, rest } = extractBrainProposals(transcript.finalText);
    for (const proposal of proposals) {
      this.#report(run, { type: "RunProposedBrainChange", runId: run.id, proposal: proposal as BrainProposal });
    }
    const reply = interpretReply(rest, { mayFileIssues: mayFileIssues(run.request) });
    switch (reply.kind) {
      case "asked":
        if (run.sessionId === undefined) {
          this.#end(run, "Failed", {
            type: "RunFailed",
            runId: run.id,
            reason: "The agent asked a question, but its session was not captured, so it could not be resumed.",
          });
          return;
        }
        this.#end(run, "WaitingOnOwner", {
          type: "RunAsked",
          runId: run.id,
          questions: reply.questions,
          ...(reply.preamble !== undefined && { preamble: reply.preamble }),
        });
        return;
      case "issues":
        if (run.sessionId === undefined) {
          this.#end(run, "Failed", {
            type: "RunFailed",
            runId: run.id,
            reason: "The agent asked for issues to be filed, but its session was not captured, so it could not be resumed.",
          });
          return;
        }
        this.#end(run, "WaitingOnOwner", { type: "RunRequestedIssues", runId: run.id, issues: reply.issues });
        return;
      case "credentials":
        if (run.sessionId === undefined) {
          this.#end(run, "Failed", {
            type: "RunFailed",
            runId: run.id,
            reason: "The agent asked for credentials, but its session was not captured, so it could not be resumed.",
          });
          return;
        }
        this.#end(run, "WaitingOnOwner", {
          type: "RunRequestedCredentials",
          runId: run.id,
          secrets: reply.secrets,
          reason: reply.reason,
        });
        return;
      case "finished": {
        // The hook let the turn end only because its continuations were spent: the work can't go to review.
        const lastCheck = transcript.finishChecks.at(-1);
        if (lastCheck?.outcome === "failed" && lastCheck.continuation === undefined) {
          this.#end(run, "Failed", { type: "RunFailed", runId: run.id, reason: stillFailing(lastCheck) });
          return;
        }
        const branch = result?.branch ?? run.branch;
        // The Diff check, beside the permission checks above: code scans the pass's changes before any Reviewer.
        let diffCheck: DiffCheckResult | undefined;
        if (run.request.diffCheck !== undefined) {
          const checked = await this.#diffCheck(run.request, run.request.diffCheck, branch);
          if (run.state !== "Running") return;
          if (typeof checked === "string") {
            this.#end(run, "Failed", { type: "RunFailed", runId: run.id, reason: `The Diff check couldn't read the pass's changes: ${checked}` });
            return;
          }
          diffCheck = checked;
        }
        this.#end(run, "Finished", {
          type: "RunFinished",
          runId: run.id,
          ...(reply.summary !== undefined && { summary: reply.summary }),
          branch,
          commits: run.commits,
          ...(diffCheck !== undefined && { diffCheck }),
        });
        return;
      }
      case "silent":
        this.#end(run, "Failed", {
          type: "RunFailed",
          runId: run.id,
          reason: "The agent stopped without finishing or asking anything.",
        });
    }
  }

  /** Ends a Run whose agent the sandbox never started, saying which kind of failure that was. False: that isn't what happened. */
  #agentNotStarted(run: Run, failure: unknown): boolean {
    const failed = (kind: { gatewayDown: true } | { retry: false } | { sandbox: true }) => {
      this.#end(run, "Failed", { type: "RunFailed", runId: run.id, reason: errorText(failure), ...kind });
      return true;
    };
    if (failure instanceof SandboxGatewayDown) return failed({ gatewayDown: true });
    if (failure instanceof SandboxRefused) return failed({ retry: false });
    return failure instanceof SandboxStartFailed && run.interruption === undefined && failed({ sandbox: true });
  }

  /**
   * A Second-vendor Reviewer's one turn (ADR-0024), with the vendor's agent.
   * Its last words are its review; it asks nothing and is never resumed. Its
   * Cost is reported as it spends, so the Foreman holds it to its limits
   * while it works.
   */
  async #playSecondVendor(run: Run, vendor: NonNullable<RunRequest["secondVendor"]>): Promise<void> {
    const transcript = new CodexTranscript();
    const controller = new AbortController();
    run.controller = controller;
    const { targetRepo, image, baseBranch, budgetUsd, sync, prompt } = run.request;
    let result: SandboxResult | undefined;
    let failure: unknown;
    try {
      result = await this.#sandbox.invoke({
        runId: run.id,
        targetRepo,
        image,
        branch: run.branch,
        ...(baseBranch !== undefined && { baseBranch }),
        readOnly: true,
        model: vendor.model,
        prompt,
        appendSystemPrompt: "",
        ...(budgetUsd !== undefined && { maxBudgetUsd: budgetUsd }),
        ...(sync !== undefined && { sync }),
        secondVendor: {
          ...vendor,
          onCost: (cost) => {
            run.cost = cost;
            this.#report(run, { type: "RunCostUpdated", runId: run.id, cost, models: [vendor.model] });
          },
        },
        signal: controller.signal,
        onStreamEvent: (event) => {
          if (event.type === "raw") transcript.read(event.line);
          else this.#onAgentEvent(run, event);
        },
      });
    } catch (error) {
      failure = error;
    }
    if (run.state !== "Running" || this.#agentNotStarted(run, failure)) return;
    const failed = (reason: string, more: { readonly budgetReached?: true } = {}) => this.#end(run, "Failed", { type: "RunFailed", runId: run.id, reason, ...more });
    if (budgetUsd !== undefined && run.cost.estimatedUsd >= budgetUsd && !transcript.completed) return failed(`It reached its per-Run budget of ${usd(budgetUsd)}.`, { budgetReached: true });
    if (failure !== undefined || !transcript.completed) return failed(transcript.failure(failure === undefined ? "Codex stopped without finishing its review." : errorText(failure)));
    const commits = result?.commits ?? [];
    if (commits.length > 0) return failed(readOnlyBroken(commits));
    this.#end(run, "Finished", { type: "RunFinished", runId: run.id, ...(transcript.finalText !== undefined && { summary: transcript.finalText.trim() }), branch: run.branch, commits });
  }

  /**
   * How a plain session ended: finished once Claude Code gave its result,
   * whatever its last words, which are never read as a question or a proposal.
   */
  #endPlainSession(run: Run, transcript: Transcript, failure: unknown, budgetReason: string): void {
    const failed = (event: Omit<Extract<RunEvent, { type: "RunFailed" }>, "type" | "runId">) =>
      this.#end(run, "Failed", {
        type: "RunFailed",
        runId: run.id,
        ...event,
        ...costUnknown(transcript),
      });
    const { result } = transcript;
    if (transcript.notPlain !== undefined) failed({ reason: `Claude Code didn't start as a plain session: ${transcript.notPlain}.`, retry: false });
    else if (result?.budgetReached) failed({ reason: budgetReason, budgetReached: true });
    else if (failure instanceof WorkNotKept) failed({ reason: failure.message, retry: false });
    else if (result === undefined || result.isError) failed(claudeCodeFailure(transcript, failure));
    // Claude Code ended well: what went wrong after it, such as copying its session out, takes nothing from its work.
    else this.#end(run, "Finished", { type: "RunFinished", runId: run.id, ...(result.text.trim() !== "" && { summary: result.text.trim() }), branch: run.branch, commits: run.commits });
  }

  /**
   * The Diff check of the pass on `branch` against the branch it started
   * from, or why its changes couldn't be read. Only the result leaves here:
   * rule, path and line, never the diff or anything it matched.
   */
  async #diffCheck(request: RunRequest & { readonly targetRepo: string }, rules: DiffCheckRules, branch: string): Promise<DiffCheckResult | string> {
    if (this.#sandbox.passDiff === undefined) return "this sandbox can't show them.";
    if (request.baseBranch === undefined) return "the Run has no branch it started from.";
    try {
      const { diff, history } = await this.#sandbox.passDiff({ targetRepo: request.targetRepo, branch, baseBranch: request.baseBranch });
      return await checkDiff(diff, rules, history);
    } catch (error) {
      return errorText(error);
    }
  }

  /** The Supervisor's interruption ended the turn: the same session goes on with its guidance, or waits for the owner. */
  #afterInterruption(run: Run, interruption: NonNullable<Run["interruption"]>): void {
    if (run.sessionId === undefined) {
      this.#end(run, "Failed", {
        type: "RunFailed",
        runId: run.id,
        reason: "The Supervisor interrupted the agent's turn, but its session was not captured, so it could not be resumed.",
      });
      return;
    }
    if (interruption.kind === "steer") {
      this.#turn(run, interruption.guidance, run.sessionId);
      return;
    }
    // The Foreman already holds the Supervisor's Question for it; there is nothing to report.
    run.state = "WaitingOnOwner";
    delete run.controller;
    this.#save();
  }

  #onStreamEvent(run: Run, transcript: Transcript, event: AgentStreamEvent): void {
    if (event.type === "raw") {
      const checked = transcript.finishChecks.length;
      const loaded = transcript.skillsLoaded.length;
      transcript.read(event.line);
      if (run.request.plainSession === true && transcript.notPlain !== undefined) run.controller?.abort(new Error(transcript.notPlain));
      (run.work ??= new WorkLog()).read(event.line);
      for (const check of transcript.finishChecks.slice(checked)) {
        this.#report(run, { type: "RunProgressed", runId: run.id, activity: { kind: "finishCheck", check } });
      }
      for (const name of transcript.skillsLoaded.slice(loaded)) {
        this.#report(run, { type: "RunProgressed", runId: run.id, activity: { kind: "skillLoaded", name } });
      }
      return;
    }
    this.#onAgentEvent(run, event);
  }

  /** What the agent said or did joins the Run's activity. */
  #onAgentEvent(run: Run, event: Exclude<AgentStreamEvent, { type: "raw" }>): void {
    if (run.state !== "Running") return;
    // A call to one of its MCP connections is in its activity as the gateway reports it, shortened.
    if (event.type === "toolCall" && isConnectionTool(event.name, run.request.mcpConnections)) return;
    this.#report(run, {
      type: "RunProgressed",
      runId: run.id,
      activity:
        event.type === "text"
          ? { kind: "text", text: event.message }
          : { kind: "toolCall", name: event.name, args: event.formattedArgs },
    });
  }

  /** Adds what this turn spent to the Run's Cost and reports the new total. */
  #account(run: Run, transcript: Transcript): void {
    if (!transcript.result) return;
    const totals = transcript.result.totals;
    const key = run.sessionId;
    const before = (key && this.#sessions.get(key)) || NO_COST;
    run.cost = addCost(run.cost, costSince(before, totals));
    if (key) this.#sessions.set(key, maxTotals(before, totals));
    this.#report(run, { type: "RunCostUpdated", runId: run.id, cost: run.cost, ...(transcript.result.models.length > 0 && { models: transcript.result.models }) });
  }

  #end(run: Run, state: RunState, event: RunEvent): void {
    this.#report(run, event);
    run.state = state;
    delete run.controller;
    // Only a finished Run may be continued: any other end needs its Skills no more. A finished Run without them in
    // memory (it waited across a restart) keeps its folder, the only copy, until the runner's next start sweeps it.
    if (state !== "WaitingOnOwner" && !(state === "Finished" && run.skills === undefined)) this.#removeLibraryPlugin(run);
    if (state !== "WaitingOnOwner" && state !== "Finished") delete run.skills;
    this.#save();
  }

  /** Queues an event from a working Run. It is dropped if the Run is stopped before it's delivered. */
  #report(run: Run, event: RunEvent): void {
    if (run.state !== "Running") return;
    run.reports = run.reports.then(async () => {
      if (run.state === "Stopped") return;
      try {
        await run.onEvent(event);
      } catch (error) {
        console.error(`Run ${run.id} could not report ${event.type}`, error);
      }
    });
  }

  #require(runId: string): Run {
    const run = this.#runs.get(runId);
    if (!run) throw new Error(`No Run ${runId}`);
    return run;
  }
}

/** Why a read-only Run that committed fails. */
function readOnlyBroken(commits: readonly string[]): string {
  return `The Run is read-only, but it made ${commits.length} commit${commits.length === 1 ? "" : "s"} (${commits.join(", ")}).`;
}

/** Why Claude Code's turn failed: the plan's limit, its account, or its own words. */
function claudeCodeFailure(transcript: Transcript, failure: unknown): Pick<Extract<RunEvent, { type: "RunFailed" }>, "reason" | "planLimit" | "account"> {
  const failureText = failure === undefined ? "" : errorText(failure);
  const planLimit = transcript.planLimit(failureText);
  const account = planLimit ? undefined : transcript.claudeAccount(failureText);
  const reason = planLimit?.message ?? account?.message ?? (failureText || transcript.finalText.trim() || "Claude Code reported an error.");
  return { reason, ...(planLimit && { planLimit }), ...(account && { account }) };
}

/** Set when Claude Code was at work and was cut off before it gave its Cost. */
function costUnknown(transcript: Transcript): Pick<Extract<RunEvent, { type: "RunFailed" }>, "costUnknown"> {
  return transcript.sessionId !== undefined && transcript.result === undefined ? { costUnknown: true } : {};
}

/** Whether Claude Code lists `name` as the plugin `plugin`, with or without its marketplace. */
function isPlugin(name: string, plugin: string): boolean {
  return name === plugin || name.startsWith(`${plugin}@`);
}

/** Shown in the Run's activity when it goes on in a new session. */
const SESSION_LOST_NOTE = "(The factory: this Run's session was lost, so it goes on in a new one, with its task, the last it said and the reply it was waiting for.)";
/** How much of what the lost session said and saw last the new one is told. */
const LOST_TAIL_CHARACTERS = 4_000;

/** The prompt of a new session in a lost one's place: the Run's own prompt (first, as it may start with a slash command), then where it was. */
function startOverPrompt(prompt: string, tail: string | undefined, reply: string): string {
  return [
    prompt,
    "",
    "---",
    "",
    "You already started on this, but that session was lost. What it committed is on this branch, and what it hadn't committed may still be in the checkout: look at both first, and go on from there.",
    ...(tail === undefined ? [] : ["", "The last it said and saw:", "", "````text", tail.slice(-LOST_TAIL_CHARACTERS), "````"]),
    "",
    "It was then waiting for this reply, which is for you now:",
    "",
    reply,
  ].join("\n");
}

/** Why an Implementer's attempt fails when its turn ends with the finish check still failing. */
function stillFailing(check: FinishCheck): string {
  if (check.lint?.outcome === "failed") {
    const lint = check.lint;
    const how =
      lint.timedOut === true ? `ran past its time limit${lint.timeLimitSeconds === undefined ? "" : ` of ${timeLimitWords(lint.timeLimitSeconds)}`}` : "fails";
    const output = lint.output === undefined || lint.output === "" ? "" : `\n\nThe end of Lint's output:\n\n${lint.output}`;
    return `Lint still failing after ${MAX_FINISH_CHECK_CONTINUATIONS} continuations: Lint (\`${lint.command}\`) ${how}, so the tests didn't run.${output}`;
  }
  const limit = check.timeLimitSeconds;
  const how =
    check.timedOut === true
      ? `ran past their time limit${limit === undefined ? "" : ` of ${timeLimitWords(limit)}`}`
      : "fail";
  const command = check.command === undefined ? "" : ` (\`${check.command}\`)`;
  const output = check.output === undefined || check.output === "" ? "" : `\n\nThe end of the test output:\n\n${check.output}`;
  return `Tests still failing after ${MAX_FINISH_CHECK_CONTINUATIONS} continuations: the repo's tests${command} ${how}.${output}`;
}

/** Whether a tool Claude Code called is one of the Run's MCP connections' (`mcp__<connection>__<tool>`), never the Brain's. */
function isConnectionTool(name: string, connections: readonly string[] | undefined): boolean {
  const server = /^mcp__([a-z0-9-]+)__/.exec(name)?.[1];
  return server !== undefined && (connections ?? []).includes(server);
}

/** How Lint went before the tests, as the Foreman reports it apart from them: a failing Lint's output, and its limit when it ran past it. */
function lintResult(lint: FinishCheckLint, ran: SandboxStepResult): FinishCheckLintResult {
  if (ran.timedOut === true) return { outcome: "failed", command: lint.command, ...(ran.output !== "" && { output: ran.output }), timedOut: true, timeLimitSeconds: lint.timeoutSeconds };
  if (ran.exitCode === 0) return { outcome: "passed", command: lint.command };
  return { outcome: "failed", command: lint.command, ...(ran.output !== "" && { output: ran.output }) };
}
