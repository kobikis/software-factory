import {
  bootSteps,
  companionsSection,
  errorText,
  ONBOARDING_FILES,
  REQUIRED_ONBOARDING_FILES,
  SANDBOX_DOCKERFILE_PATH,
  shortFormProblem,
  testCommand,
  type AgentRunner,
  type FinishCheckRequest,
  type RepoHost,
} from "@software-factory/foreman";
import { scoreBranch, type TestsOutcome } from "./scoring.ts";
import { TaskProblem, type CopyOf, type TaskCopies, type TaskCopy } from "./task-copy.ts";
import { taskImages, type TaskImage, type TaskImages } from "./task-image.ts";
import type { BenchmarkTask, TaskRead } from "./task.ts";

/** One thing to tell the owner about a task, and what a command printed that shows it. */
export interface Finding {
  readonly text: string;
  readonly output?: string;
}

/**
 * What checking a task found. `ready`: its tests can decide a result.
 * `refused`: they can't, or its page is wrong. `not checked`: something else
 * was in the way (Docker, the network), which says nothing about the task.
 */
export interface TaskCheck {
  readonly id: string;
  readonly status: "ready" | "refused" | "not checked";
  readonly findings: readonly Finding[];
}

/** What a check works with. It has no way to start an agent. */
export interface CheckTools {
  readonly copies: TaskCopies;
  readonly runner: Pick<AgentRunner, "runTests" | "stopLeftoverSandboxes">;
  readonly images: TaskImages;
}

/** Checks each task in turn, telling `onChecked` as each is done. */
export async function checkTasks(tools: CheckTools, tasks: readonly TaskRead[], onChecked: (check: TaskCheck) => void): Promise<void> {
  const image = taskImages(tools.images, tools.copies.repoHost);
  // What an earlier command that was killed left at work, on the copies this one makes afresh.
  if (tasks.some((task) => task.ok)) await tools.runner.stopLeftoverSandboxes?.();
  for (const read of tasks) {
    onChecked(read.ok ? await checkTask(tools, read.task, image) : { id: read.id, status: "refused", findings: read.problems.map((text) => ({ text })) });
  }
}

async function checkTask(tools: CheckTools, task: BenchmarkTask, imageOf: (targetRepo: string) => Promise<TaskImage>): Promise<TaskCheck> {
  const { copies, runner } = tools;
  const made: TaskCopy[] = [];
  const copyAt = async (at: CopyOf) => {
    const copy = await copies.make(task, at);
    made.push(copy);
    return copy;
  };
  try {
    const start = await copyAt("starting commit");
    const fitness = await copyFitness(copies.repoHost, start.targetRepo);
    if (!fitness.ok) return { id: task.id, status: "refused", findings: fitness.problems.map((text) => ({ text })) };
    const image = await imageOf(start.targetRepo);
    if (!image.ok) return { id: task.id, status: "not checked", findings: [finding(image.reason, image.logTail)] };

    const real = await copyAt("real change");
    // The real change is scored as a side's work is: in the starting copy's image, with its Test command.
    const score = (copy: TaskCopy) => scoreBranch({ runner, task, copy, branch: "main", image: image.image, test: fitness.test });
    const onStart = await score(start);
    const onReal = await score(real);

    const refusals = [
      ...(onStart.hiddenTests.outcome === "passed" ? [finding("Its hidden tests pass on the starting commit, so they can't tell a solved task from an untouched one.", onStart.hiddenTests.output)] : []),
      ...failure("Its Run Recipe's Test command", "starting commit", onStart.existingTests),
      ...failure("Its hidden tests", "real change", onReal.hiddenTests),
      ...failure("Its Run Recipe's Test command", "real change", onReal.existingTests),
    ];
    if (refusals.length > 0) return { id: task.id, status: "refused", findings: refusals };
    const notRun = [
      ...notRunFinding("Its hidden tests", "starting commit", onStart.hiddenTests),
      ...notRunFinding("Its Run Recipe's Test command", "starting commit", onStart.existingTests),
      ...notRunFinding("Its hidden tests", "real change", onReal.hiddenTests),
      ...notRunFinding("Its Run Recipe's Test command", "real change", onReal.existingTests),
    ];
    if (notRun.length > 0) return { id: task.id, status: "not checked", findings: notRun };
    // Tests that can't even load fail too: the owner sees which it was.
    return { id: task.id, status: "ready", findings: failure("As they should, its hidden tests", "starting commit", onStart.hiddenTests) };
  } catch (error) {
    return { id: task.id, status: error instanceof TaskProblem ? "refused" : "not checked", findings: [{ text: errorText(error) }] };
  } finally {
    for (const copy of made) await copies.remove(copy);
  }
}

/** Whether a side could work on a copy, with the Test command its result is scored with. */
export type CopyFitness = { readonly ok: true; readonly test: FinishCheckRequest } | { readonly ok: false; readonly problems: readonly string[] };

/**
 * Looks for what the factory needs in a copy before an Order gets anywhere: a
 * missing file or section would cost a paid run and then say nothing about
 * the factory.
 */
export async function copyFitness(repoHost: Pick<RepoHost, "readFile">, targetRepo: string): Promise<CopyFitness> {
  const problems: string[] = [];
  for (const path of REQUIRED_ONBOARDING_FILES) {
    if ((await repoHost.readFile(targetRepo, path)) === undefined) problems.push(`${path} isn't in the starting commit or in its Added files, so the factory would onboard the repo first.`);
  }
  const recipe = await repoHost.readFile(targetRepo, ONBOARDING_FILES.runRecipe);
  const test = recipe === undefined ? undefined : testCommand(recipe);
  if (recipe !== undefined) {
    if (test === undefined) problems.push("Its Run Recipe has no Test section with a command, so nothing would show whether a side broke something.");
    if (bootSteps(recipe) === undefined) problems.push("Its Run Recipe needs both a Boot and a Health check section, or the Verifier can't boot the app.");
    const { companions = [] } = companionsSection(recipe, targetRepo);
    if (companions.length > 0) problems.push(`Its Run Recipe names Companion repos (${companions.map(({ repo }) => repo).join(", ")}), which a Benchmark can't start.`);
  }
  const dockerfile = await repoHost.readFile(targetRepo, SANDBOX_DOCKERFILE_PATH);
  const form = dockerfile === undefined || dockerfile.trim() === "" ? undefined : shortFormProblem(dockerfile);
  if (form !== undefined) problems.push(`Its ${SANDBOX_DOCKERFILE_PATH} isn't in the short form: ${form}.`);
  return problems.length === 0 && test !== undefined ? { ok: true, test } : { ok: false, problems };
}

function finding(text: string, output: string): Finding {
  return output.trim() === "" ? { text } : { text, output };
}

function failure(what: string, on: CopyOf, tests: TestsOutcome): Finding[] {
  if (tests.outcome !== "failed") return [];
  const verb = what.endsWith("tests") ? "fail" : "fails";
  return [finding(`${what} ${verb} on the ${on}${tests.timedOut === true ? ": past the time limit" : ""}.`, tests.output)];
}

function notRunFinding(what: string, on: CopyOf, tests: TestsOutcome): Finding[] {
  if (tests.outcome !== "not run") return [];
  return [{ text: `${what} couldn't run on the ${on}${tests.sandbox === true ? ", as the sandbox failed to start" : ""}: ${tests.reason}` }];
}
