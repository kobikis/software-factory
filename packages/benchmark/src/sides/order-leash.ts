import { randomUUID } from "node:crypto";
import { errorText, isReadinessBranch, type AgentRunner, type AppStartResult, type Clock, type RunEvent, type SupervisorModel, type TestRunResult } from "@software-factory/foreman";
import type { RunFailure } from "./scripted-owner.ts";

/** An agent runner that says when its agents are really gone: `stopRun` only tells one to stop. */
export type OrderRunner = AgentRunner & { whenIdle(): Promise<void> };

export interface OrderLeashOptions {
  readonly runner: OrderRunner;
  readonly supervisor: SupervisorModel;
  readonly clock: Clock;
  /** What each Run may cost. */
  readonly runBudgetUsd: number;
  /** What the Order may cost: the Benchmark run's cap. No turn starts once what counts against it is there. */
  readonly capUsd: number;
  /** Told the most the Order may have cost so far, before anything starts that raises it (`SideRequest.spent`). */
  readonly spent: (mostUsd: number) => void;
}

/**
 * What one Order's Foreman works through, so that all it started can be
 * ended. A Foreman has no stop of its own: its timers, retries and Runs go on
 * for as long as the process does, and would spend the owner's money beside
 * the next run of the Benchmark.
 */
export interface OrderLeash {
  /** The Foreman's ports. Once let go of, they start nothing more. */
  readonly ports: { readonly agentRunner: AgentRunner; readonly supervisor: SupervisorModel; readonly clock: Clock };
  /** How each failed Run failed, as the runner said it: the Foreman keeps only the reason. */
  readonly failures: ReadonlyMap<string, RunFailure>;
  /** Every model that worked, as Claude Code reported them, and the Supervisor's as asked for. */
  readonly modelsUsed: ReadonlySet<string>;
  /** How many turns were cut short before Claude Code gave their Cost: each may have spent up to its Run's budget. */
  readonly unreported: number;
  /**
   * Whether the Order is at its cap, counting a whole Run budget for each
   * turn cut short: the Foreman, which only knows reported Cost, would go on.
   * From then on no turn starts; those at work may finish.
   */
  readonly atCap: boolean;
  /** Why the latest Run couldn't even be asked of the runner, if one couldn't. */
  readonly startProblem: string | undefined;
  /** Whether something is still to come without anyone doing anything: a timer (a retry, a backoff), an assessment or a Readiness check at work. */
  readonly pending: boolean;
  /** From now on nothing starts, no timer fires and no Run is heard but for its Cost; every Run is told to stop. */
  letGo(): Promise<void>;
  /** Resolves once the stopped agents and the last assessments are gone. */
  gone(): Promise<void>;
  /** Resolves once the sandbox of a Readiness check that was at work is gone. It spends nothing, so the Order's Cost doesn't wait for it. */
  checksOver(): Promise<void>;
}

/** `changed` is called whenever a Run reported something, a turn was cut short or refused, a timer's work was done or an assessment ended. */
export function orderLeash({ runner, supervisor, clock, runBudgetUsd, capUsd, spent }: OrderLeashOptions, changed: () => void): OrderLeash {
  let over = false;
  const runs = new Set<string>();
  /** Runs whose turn at work hasn't reported its Cost yet. */
  const working = new Set<string>();
  const failures = new Map<string, RunFailure>();
  const modelsUsed = new Set<string>();
  /** What each Run said it cost, over its turns so far, and what the Supervisor did. */
  const costs = new Map<string, number>();
  let supervisorUsd = 0;
  /** Runs being asked of the runner, which may be at work before it answers. */
  let starting = 0;
  let unreported = 0;
  const timers = new Set<{ cancel(): void }>();
  const assessments = new Set<Promise<unknown>>();
  /** Readiness checks' sandboxes at work: they use no agent, and nothing can stop them midway. */
  const checks = new Set<Promise<void>>();
  let startProblem: string | undefined;

  /**
   * What the turns that are over count for: their reported Cost, and a whole
   * Run budget for each that was cut short. Claude Code's stream gives no
   * better bound for those: it has no prices, and the output tokens it shows
   * before a turn's result are too few.
   */
  function counted(): number {
    return [...costs.values()].reduce((sum, usd) => sum + usd, supervisorUsd) + unreported * runBudgetUsd;
  }

  /** With a hair of give, for sums such as 0.1 + 0.2. */
  const reaches = (usd: number) => usd >= capUsd - 1e-9;

  /** A Run at work counts for its whole budget too: if this process dies now, no one will know better. */
  function tellSpent(): void {
    spent(counted() + (starting + working.size) * runBudgetUsd);
  }

  /** Whether no turn may start. Whoever follows the Order looks again, since the Foreman hears nothing of the turn it asked for. */
  function refused(): boolean {
    if (!over && !reaches(counted())) return false;
    changed();
    return true;
  }

  function heard(event: RunEvent): void {
    runs.add(event.runId);
    if (event.type === "RunCostUpdated") {
      costs.set(event.runId, event.cost.estimatedUsd);
      working.delete(event.runId);
      for (const model of event.models ?? []) modelsUsed.add(model);
    } else if (event.type === "RunFailed") {
      const { type: _type, runId, ...failure } = event;
      failures.set(runId, failure);
      working.delete(runId);
      if (failure.costUnknown === true) unreported += 1;
    } else if (event.type === "RunAsked" || event.type === "RunFinished" || event.type === "RunRequestedCredentials" || event.type === "RunRequestedIssues") working.delete(event.runId);
    tellSpent();
  }

  async function stop(runId: string): Promise<void> {
    if (working.delete(runId)) unreported += 1;
    tellSpent();
    await runner.stopRun(runId);
    changed();
  }

  /** Has the runner start another turn of the Run; one that started while the Order was being let go of is stopped at once. */
  async function turn(runId: string, start: () => Promise<void>): Promise<void> {
    if (refused()) return;
    working.add(runId);
    tellSpent();
    try {
      await start();
    } catch (error) {
      working.delete(runId);
      tellSpent();
      throw error;
    }
    if (over) await stop(runId);
  }

  /**
   * Has the runner start a sandbox with no agent, so it spends nothing, whose
   * result reaches the Foreman unless the Order is over by then.
   */
  async function check<Result>(start: (onResult: (result: Result) => Promise<void>) => Promise<void>, onResult: (result: Result) => Promise<void>): Promise<void> {
    if (over) return;
    let done = () => {};
    const atWork = new Promise<void>((resolve) => (done = resolve));
    checks.add(atWork);
    const end = () => {
      checks.delete(atWork);
      done();
      changed();
    };
    try {
      await start(async (result) => {
        try {
          if (!over) await onResult(result);
        } finally {
          end();
        }
      });
    } catch (error) {
      end();
      throw error;
    }
  }

  const agentRunner: AgentRunner = {
    async startRun(request, onEvent) {
      // A Run no one will hear of again, rather than an error the Foreman would log.
      if (refused()) return { runId: randomUUID() };
      let handle;
      let turnOver = false;
      starting += 1;
      tellSpent();
      try {
        handle = await runner.startRun(request, async (event) => {
          heard(event);
          turnOver ||= event.type !== "RunProgressed" && event.type !== "RunProposedBrainChange";
          if (!over || event.type === "RunCostUpdated") await onEvent(event);
          changed();
        });
      } catch (error) {
        startProblem = errorText(error);
        starting -= 1;
        tellSpent();
        throw error;
      }
      starting -= 1;
      const { runId } = handle;
      runs.add(runId);
      // A Run that failed at once has said so already.
      if (!turnOver) working.add(runId);
      tellSpent();
      if (over) await stop(runId);
      return handle;
    },
    resumeRun: (runId, reply, options) => turn(runId, () => runner.resumeRun(runId, reply, options)),
    continueRun: (runId, prompt) => turn(runId, () => runner.continueRun(runId, prompt)),
    stopRun: stop,
    async steerRun(runId, guidance) {
      if (over) return;
      // It cuts one turn short, which says nothing of its Cost, and starts another: not when the first may have reached the cap.
      if (working.has(runId) && reaches(counted() + runBudgetUsd)) return stop(runId);
      await runner.steerRun(runId, guidance);
      if (working.has(runId)) unreported += 1;
      tellSpent();
    },
    async holdRun(runId) {
      if (over) return;
      await runner.holdRun(runId);
      if (working.delete(runId)) unreported += 1;
      tellSpent();
      changed();
    },
    workInProgress: async (runId) => (over ? {} : runner.workInProgress(runId)),
    // Its state store starts empty, so no Run is ever handed back to it.
    reattach: async () => "lost",
    async runTests(request, onResult) {
      // Building waits for the Readiness check's. The merge Gate's of a Local repo aren't run: the Benchmark runs them for its score, in the same clone.
      if (isReadinessBranch(request.testBranch)) await check<TestRunResult>((ended) => runner.runTests(request, ended), onResult);
    },
    startApp: (request, onResult) => check<AppStartResult>((ended) => runner.startApp(request, ended), onResult),
  };

  return {
    ports: {
      agentRunner,
      supervisor: {
        async assess(request) {
          if (over) throw new Error("The Order is over.");
          modelsUsed.add(request.model);
          const assessment = supervisor.assess(request);
          assessments.add(assessment);
          try {
            const reply = await assessment;
            supervisorUsd += reply.cost?.estimatedUsd ?? 0;
            tellSpent();
            return reply;
          } finally {
            assessments.delete(assessment);
            changed();
          }
        },
      },
      clock: {
        now: () => clock.now(),
        setTimer(delayMs, task) {
          if (over) return { cancel() {} };
          const pending = { cancel: () => {} };
          const timer = clock.setTimer(delayMs, async () => {
            try {
              if (!over) await task();
            } finally {
              // Not before its work is done, or the Order would look idle meanwhile.
              timers.delete(pending);
              changed();
            }
          });
          pending.cancel = () => {
            timer.cancel();
            timers.delete(pending);
          };
          timers.add(pending);
          return pending;
        },
      },
    },
    failures,
    modelsUsed,
    get unreported() {
      return unreported;
    },
    get atCap() {
      return reaches(counted());
    },
    get startProblem() {
      return startProblem;
    },
    get pending() {
      return timers.size > 0 || assessments.size > 0 || checks.size > 0;
    },
    async letGo() {
      over = true;
      for (const timer of timers) timer.cancel();
      for (const runId of runs) await stop(runId).catch((error: unknown) => console.error(`A Benchmark's Run ${runId} couldn't be stopped`, error));
    },
    async checksOver() {
      await Promise.all(checks);
    },
    async gone() {
      await Promise.all([runner.whenIdle(), ...[...assessments].map((assessment) => assessment.catch(() => {}))]);
    },
  };
}
