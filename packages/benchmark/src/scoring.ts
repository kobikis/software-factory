import { randomUUID } from "node:crypto";
import { errorText, type AgentRunner, type FinishCheckRequest, type TestRunRequest, type TestRunResult } from "@software-factory/foreman";
import { commitOnto, git } from "./git.ts";
import type { TaskCopy } from "./task-copy.ts";
import type { BenchmarkTask } from "./task.ts";

/**
 * How one run of tests went. `not run` says nothing about the work under
 * test: the sandbox failed to start (`sandbox`), or something else kept the
 * command from running, so run it again rather than count it.
 */
export type TestsOutcome =
  | { readonly outcome: "passed"; readonly output: string }
  | { readonly outcome: "failed"; readonly output: string; readonly timedOut?: true }
  | { readonly outcome: "not run"; readonly reason: string; readonly sandbox?: true };

/** A finished branch's result, by code alone: no agent judges it. */
export interface Score {
  readonly hiddenTests: TestsOutcome;
  /** The Run Recipe's Test command as a whole, on the branch as the side left it. It passes on the starting commit, or the task is refused. */
  readonly existingTests: TestsOutcome;
}

/** Whether the task is solved; undefined when some tests couldn't run, so it has no score yet. */
export function solved(score: Score): boolean | undefined {
  const outcomes = [score.hiddenTests.outcome, score.existingTests.outcome];
  if (outcomes.includes("not run")) return undefined;
  return outcomes.every((outcome) => outcome === "passed");
}

export interface ScoreRequest {
  /** Runs commands in a sandbox, with no agent and no credential. */
  readonly runner: Pick<AgentRunner, "runTests">;
  readonly task: BenchmarkTask;
  /** The task's copy the work was done in. */
  readonly copy: TaskCopy;
  /** The branch to score, in the copy's clone: everything the side did, committed. */
  readonly branch: string;
  /** The sandbox image, the same one for every side. */
  readonly image: string;
  /** The Test command of the task's own Run Recipe (`copyFitness`), never of the side's branch. */
  readonly test: FinishCheckRequest;
}

/**
 * Scores a finished branch. The hidden tests are written over whatever the
 * side has at their paths, on a branch of their own that goes afterwards, so
 * the side's branch stays as it was and the Test command never sees them.
 */
export async function scoreBranch({ runner, task, copy, branch, image, test }: ScoreRequest): Promise<Score> {
  const run = (branchToTest: string, command: FinishCheckRequest) =>
    runTests(runner, { orderId: `benchmark-${task.id}`, targetRepo: copy.targetRepo, branch: branchToTest, testBranch: `benchmark/test-${randomUUID()}`, test: command, image });
  const withHiddenTests = `benchmark/score-${randomUUID()}`;
  const tip = (await git(copy.clone, ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`])).trim();
  await git(copy.clone, ["update-ref", `refs/heads/${withHiddenTests}`, await commitOnto(copy.clone, tip, task.hiddenTests.files, "Add the hidden tests")]);
  try {
    const hiddenTests = await run(withHiddenTests, task.hiddenTests.command);
    return { hiddenTests, existingTests: await run(branch, test) };
  } finally {
    await git(copy.clone, ["update-ref", "-d", `refs/heads/${withHiddenTests}`]);
  }
}

/** One test run, waited for to its end. */
async function runTests(runner: Pick<AgentRunner, "runTests">, request: TestRunRequest): Promise<TestsOutcome> {
  let result: TestRunResult;
  try {
    result = await new Promise<TestRunResult>((resolve, reject) => {
      runner.runTests(request, async (ended) => resolve(ended)).catch(reject);
    });
  } catch (error) {
    return { outcome: "not run", reason: errorText(error) };
  }
  if (result.error !== undefined) return { outcome: "not run", reason: result.error, ...(result.sandbox === true && { sandbox: true }) };
  const output = result.output ?? "";
  if (result.outcome === "passed") return { outcome: "passed", output };
  return { outcome: "failed", output, ...(result.timedOut === true && { timedOut: true }) };
}
