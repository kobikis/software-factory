import { errorText, usd, type AgentRunner, type BrainPage, type BrainStore } from "@software-factory/foreman";
import { join } from "node:path";
import { copyFitness, type CheckTools } from "./check.ts";
import { costText, durationText, reportText, resultsFolder, runText } from "./report.ts";
import { newBenchmarkFiles, verdictOf, type BenchmarkFiles, type RunEnd, type RunRecord } from "./results.ts";
import { scoreBranch } from "./scoring.ts";
import { SIDE_TITLES, type Side, type SideOutcome } from "./sides/side.ts";
import { taskImages, type TaskImage } from "./task-image.ts";
import type { BenchmarkTask } from "./task.ts";
import { writeWhole } from "./write-whole.ts";

/** The most one run may cost: one task on one side. */
export const DEFAULT_RUN_CAP_USD = 15;

/** What the owner is asked to agree to: every task on every side, one run at a time. */
export interface BenchmarkPlan {
  readonly tasks: readonly BenchmarkTask[];
  readonly sides: readonly Side[];
  readonly capUsd: number;
}

/** What a run works with, once the owner has said yes. */
export interface RunTools extends CheckTools {
  readonly runner: Pick<AgentRunner, "runTests" | "stopLeftoverSandboxes">;
  /** The owner's Brain, which gets the results. */
  readonly brain: Pick<BrainStore, "commit">;
  /** The Benchmark's own state folder. */
  readonly dataDir: string;
  /** This repo's commit. */
  readonly factoryCommit: string;
  readonly now: () => Date;
  /** Waits before the Brain is tried again. */
  readonly sleep: (ms: number) => Promise<void>;
  /** Pretend agents on made-up tasks. */
  readonly pretend?: true;
}

/** Runs the plan and keeps the results as they come. Resolves with the Benchmark's files, and whether the Brain has all of them. */
export async function runBenchmark(tools: RunTools, plan: BenchmarkPlan, print: (text: string) => void): Promise<{ readonly files: BenchmarkFiles; readonly inBrain: boolean }> {
  const runs = plan.tasks.flatMap((task) => plan.sides.map((side) => ({ task, side })));
  const files = await newBenchmarkFiles(tools.dataDir, tools.now(), {
    planned: runs.map(({ task, side }) => ({ task: task.id, side: side.name })),
    ...(tools.pretend === true && { pretend: true }),
  });
  // An earlier command's agents, killed with it, would go on spending beside these.
  await tools.runner.stopLeftoverSandboxes?.();
  const image = taskImages(tools.images, tools.copies.repoHost);
  let inBrain = true;
  for (const [index, { task, side }] of runs.entries()) {
    print(`${index + 1} of ${runs.length}  ${task.id}, ${SIDE_TITLES[side.name]}…`);
    const run = await oneRun(tools, { task, side, capUsd: plan.capUsd, image, files });
    print(`  ${resultText(run)}`);
    const { ending } = run.ended!;
    if (ending.kind === "refused by Claude") await files.stopped(`Claude refused the work, so no other run was started: ${ending.reason}`);
    inBrain = await publish(tools, files, print);
    if (ending.kind === "refused by Claude") break;
  }
  return { files, inBrain };
}

interface OneRun {
  readonly task: BenchmarkTask;
  readonly side: Side;
  readonly capUsd: number;
  readonly image: (targetRepo: string) => Promise<TaskImage>;
  readonly files: BenchmarkFiles;
}

/** One side on one task, from a fresh copy to its score. Nothing that goes wrong with it stops the others. */
async function oneRun(tools: RunTools, { task, side, capUsd, image, files }: OneRun): Promise<RunRecord> {
  const about = { task: task.id, side: side.name, capUsd, startedAt: tools.now().toISOString(), factoryCommit: tools.factoryCommit, models: side.models };
  const notRun = async (reason: string) => files.ended((await files.started(about)).id, { ending: { kind: "not run", reason }, costUsd: 0, costKnown: true, modelsUsed: [], ms: 0 });

  let ready;
  try {
    ready = await prepare(tools, task, image);
  } catch (error) {
    return notRun(errorText(error));
  }
  if (typeof ready === "string") return notRun(ready);

  const { copy, test } = ready;
  try {
    // On disk before the side can spend anything, so an interrupted run is never forgotten.
    const { id } = await files.started({ ...about, startedAt: tools.now().toISOString() });
    const from = tools.now().getTime();
    let outcome: SideOutcome;
    try {
      outcome = await side.run({ task: { id: task.id, request: task.request }, copy, image: ready.image, capUsd });
    } catch (error) {
      // What it spent before it broke is anyone's guess.
      outcome = { ending: { kind: "not run", reason: errorText(error) }, costUsd: 0, costKnown: false, modelsUsed: [] };
    }
    const { branch, ...rest } = outcome;
    let end: RunEnd = { ...rest, ms: tools.now().getTime() - from };
    // Kept before the tests run, which are free to run again: the side's work isn't.
    await files.ended(id, end);
    if (branch !== undefined) {
      try {
        await files.keepDiff(id, { clone: copy.clone, commit: copy.commit, branch });
        if (outcome.ending.kind !== "not run" && outcome.ending.kind !== "refused by Claude") {
          end = { ...end, score: await scoreBranch({ runner: tools.runner, task, copy, branch, image: ready.image, test }) };
        }
      } catch (error) {
        end = { ...end, scoreProblem: errorText(error) };
      }
    } else if (outcome.ending.kind === "finished") end = { ...end, scoreProblem: "Its branch isn't there." };
    return await files.ended(id, end);
  } finally {
    // A copy that can't be removed now is when the task's next one is made.
    await tools.copies.remove(copy).catch(() => {});
  }
}

/** The task's fresh copy, its image and the Test command to score with, or why there is none. It spends nothing. */
async function prepare({ copies }: RunTools, task: BenchmarkTask, image: OneRun["image"]) {
  const copy = await copies.make(task, "starting commit");
  const fitness = await copyFitness(copies.repoHost, copy.targetRepo);
  if (!fitness.ok) return fitness.problems.join(" ");
  const built = await image(copy.targetRepo);
  return built.ok ? { copy, test: fitness.test, image: built.image } : built.reason;
}

/** A run's result in one line. */
function resultText(run: RunRecord): string {
  const { solved, brokeTests } = verdictOf(run);
  const { ending, ms } = run.ended!;
  const reason = "reason" in ending ? `: ${ending.reason}` : "";
  return [
    solved === undefined ? "no score" : solved ? "solved" : "not solved",
    ...(brokeTests === true ? ["existing tests broken"] : []),
    ...(ending.kind === "finished" ? [] : [`${ending.kind}${reason}`]),
    costText(run),
    durationText(ms),
  ].join(", ");
}

/** How long to wait before each new try at the Brain: the live factory may be committing to it at the same moment. */
const BRAIN_RETRIES_MS = [500, 2_000, 5_000];

/** Writes the report and each run's page beside the records, and puts them all in the Brain. A Brain that can't be written loses nothing: the next call has every page again. */
async function publish(tools: RunTools, files: BenchmarkFiles, print: (text: string) => void): Promise<boolean> {
  const { benchmark, runs, folder } = files;
  const texts = [["report.md", reportText(benchmark, runs)]];
  for (const run of runs) texts.push([`${run.id}.md`, runText(run, await files.diff(run.id), join(folder, "runs", `${run.id}.diff`))]);
  for (const [name, text] of texts) await writeWhole(join(folder, name!), text!);
  const pages: BrainPage[] = texts.map(([name, text]) => ({ path: `${resultsFolder(benchmark.id)}/${name}`, content: text! }));
  for (const wait of [...BRAIN_RETRIES_MS, undefined]) {
    try {
      await tools.brain.commit({ message: `Benchmark ${benchmark.id}: ${runs.length} of ${benchmark.planned.length} runs`, pages });
      return true;
    } catch (error) {
      if (wait === undefined) print(`  The results couldn't be put in the Brain (${errorText(error)}). They are in ${folder}.`);
      else await tools.sleep(wait);
    }
  }
  return false;
}

/** What the owner reads before saying yes. */
export function planText({ tasks, sides, capUsd }: BenchmarkPlan, claude: string, pretend: boolean): string {
  const count = tasks.length * sides.length;
  const models = (side: Side) => Object.entries(side.models).map(([who, model]) => `${model} (${who})`);
  return [
    ...(pretend ? ["Pretend agents on made-up tasks: whatever it says below, nothing is spent.", ""] : []),
    `Tasks:  ${tasks.map((task) => task.id).join(", ")}`,
    `Sides:  ${sides.map((side) => `${SIDE_TITLES[side.name]}, on ${models(side).join(", ")}`).join("\n        ")}`,
    `Claude: ${claude}`,
    `Runs:   ${count}, one at a time`,
    `It can spend up to ${usd(count * capUsd)}: ${usd(capUsd)} for each run. Claude Code stops a session when its estimate reaches the cap, so a run can go over by its last reply.${sides.some((side) => side.name !== "baseline") ? " An Order is stopped once a Run's Cost takes it there, so it can go over by about what one Run may cost." : ""}`,
  ].join("\n");
}
