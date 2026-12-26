import { errorText, plural, usd, type AgentRunner, type BrainPage, type BrainStore } from "@software-factory/foreman";
import { join } from "node:path";
import { copyFitness, type CheckTools } from "./check.ts";
import { costText, durationText, noScoreText, reportText, resultsFolder, runText, spentText } from "./report.ts";
import { newBenchmarkFiles, runKey, spentUsd, standing, verdictOf, type BenchmarkFiles, type RunEnd, type RunRecord } from "./results.ts";
import { scoreBranch, solved, type ScoreRequest } from "./scoring.ts";
import { SIDE_TITLES, type Side, type SideOutcome } from "./sides/side.ts";
import { taskImages, type TaskImage } from "./task-image.ts";
import type { BenchmarkTask } from "./task.ts";
import { writeWhole } from "./write-whole.ts";

/** The most one run may cost: one task on one side. */
export const DEFAULT_RUN_CAP_USD = 15;
/** The most a whole Benchmark may spend, over all its commands. */
export const DEFAULT_STOP_USD = 100;

/** How long to wait before each new try of what Docker or a sandbox kept from starting. */
const TRY_AGAIN_MS = [10_000, 60_000];

/** What the owner is asked to agree to: every task on every side that has no score yet, one run at a time. */
export interface BenchmarkPlan {
  readonly tasks: readonly BenchmarkTask[];
  readonly sides: readonly Side[];
  /** The most the whole Benchmark may spend, with what it spent already. */
  readonly stopUsd: number;
  readonly capUsd: number;
  /** The Benchmark it carries on. None: a new one. */
  readonly earlier?: BenchmarkFiles;
}

interface PlannedStart {
  readonly task: BenchmarkTask;
  readonly side: Side;
  /** Its last start, which left it without a score. */
  readonly before?: RunRecord;
}

const everyRun = ({ tasks, sides }: BenchmarkPlan) => tasks.flatMap((task) => sides.map((side) => ({ task, side })));

/** The plan's runs that have no score, in order: never started, or to start again. */
export function runsToDo(plan: BenchmarkPlan): readonly PlannedStart[] {
  const started = new Map(standing(plan.earlier?.runs ?? []).map((run) => [runKey(run), run]));
  return everyRun(plan).flatMap(({ task, side }) => {
    const before = started.get(runKey({ task: task.id, side: side.name }));
    if (before === undefined) return [{ task, side }];
    return verdictOf(before).solved === undefined ? [{ task, side, before }] : [];
  });
}

/** Why no run may start, or undefined while a run's whole cap fits under what is left of the stop. */
export function noRoom({ stopUsd, capUsd }: Pick<BenchmarkPlan, "stopUsd" | "capUsd">, runs: readonly RunRecord[]): string | undefined {
  const left = stopUsd - spentUsd(runs);
  // A hair of give, for sums such as 0.1 + 0.2.
  if (capUsd <= left + 1e-9) return undefined;
  return `${usd(Math.max(0, left))} is left of its ${usd(stopUsd)} stop, less than the ${usd(capUsd)} cap of a run`;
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

/** Runs what the plan has to do and keeps the results as they come. Resolves with the Benchmark's files, and whether the Brain has all of them. */
export async function runBenchmark(tools: RunTools, plan: BenchmarkPlan, print: (text: string) => void): Promise<{ readonly files: BenchmarkFiles; readonly inBrain: boolean }> {
  // An earlier command's agents, killed with it, would go on spending beside these.
  await tools.runner.stopLeftoverSandboxes?.();
  const toDo = runsToDo(plan);
  const { stopUsd, capUsd } = plan;
  const about = { planned: everyRun(plan).map(({ task, side }) => ({ task: task.id, side: side.name })), stopUsd, capUsd };
  const files = plan.earlier ?? (await newBenchmarkFiles(tools.dataDir, tools.now(), { ...about, ...(tools.pretend === true && { pretend: true }) }));
  if (plan.earlier !== undefined) await files.carryOn(about);

  const image = taskImages(tools.images, tools.copies.repoHost);
  let inBrain = true;
  for (const [index, { task, side }] of toDo.entries()) {
    const full = noRoom(plan, files.runs);
    if (full !== undefined) {
      await files.stopped(`${full}, so no other run was started.`);
      print(`Stopped: ${full}.`);
      inBrain = await publishResults(tools, files, print);
      break;
    }
    print(`${index + 1} of ${toDo.length}  ${task.id}, ${SIDE_TITLES[side.name]}…`);
    const { ending } = (await startedRun(tools, { task, side, capUsd, image, files }, print)).ended!;
    if (ending.kind === "refused by Claude") await files.stopped(`Claude refused the work, so no other run was started: ${ending.reason}`);
    inBrain = await publishResults(tools, files, print);
    if (ending.kind === "refused by Claude") break;
  }
  return { files, inBrain };
}

/** One run, tried again a few times while it can't start. One that cost anything isn't: a new try would cost it again, and that takes the owner's yes. */
async function startedRun(tools: RunTools, about: OneRun, print: (text: string) => void): Promise<RunRecord> {
  for (const wait of [...TRY_AGAIN_MS, undefined]) {
    const run = await oneRun(tools, about);
    print(`  ${resultText(run)}`);
    if (wait === undefined || run.ended!.ending.kind !== "not run" || spentUsd([run]) > 0) return run;
    print(`  Trying again in ${durationText(wait)}…`);
    await tools.sleep(wait);
  }
  throw new Error("The last try has no wait after it.");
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
      const spent = (mostUsd: number) => {
        try {
          files.spent(id, mostUsd);
        } catch {
          // The disk is full, say. It is counted all the same while this command lives, and a run that can't be kept isn't started.
        }
      };
      outcome = await side.run({ task: { id: task.id, request: task.request }, copy, image: ready.image, capUsd, spent });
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
          end = { ...end, ...(await scored(tools, { runner: tools.runner, task, copy, branch, image: ready.image, test })) };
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

/** The branch's score, its tests tried again while they can't run: that is free, and having the side do its work again isn't. */
async function scored(tools: RunTools, request: ScoreRequest): Promise<Pick<RunEnd, "score">> {
  for (const wait of TRY_AGAIN_MS) {
    const score = await scoreBranch(request);
    if (solved(score) !== undefined) return { score };
    await tools.sleep(wait);
  }
  return { score: await scoreBranch(request) };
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
    costText([run]),
    durationText(ms),
  ].join(", ");
}

/** How long to wait before each new try at the Brain: the live factory may be committing to it at the same moment. */
const BRAIN_RETRIES_MS = [500, 2_000, 5_000];

/** Writes the report and each run's page beside the records, and puts them all in the Brain. A Brain that can't be written loses nothing: the next call has every page again. */
export async function publishResults(tools: Pick<RunTools, "brain" | "sleep">, files: BenchmarkFiles, print: (text: string) => void): Promise<boolean> {
  const { benchmark, runs, folder } = files;
  const texts = [["report.md", reportText(benchmark, runs)]];
  for (const run of runs) texts.push([`${run.id}.md`, runText(run, await files.diff(run.id), join(folder, "runs", `${run.id}.diff`))]);
  for (const [name, text] of texts) await writeWhole(join(folder, name!), text!);
  const pages: BrainPage[] = texts.map(([name, text]) => ({ path: `${resultsFolder(benchmark.id)}/${name}`, content: text! }));
  for (const wait of [...BRAIN_RETRIES_MS, undefined]) {
    try {
      await tools.brain.commit({ message: `Benchmark ${benchmark.id}: ${standing(runs).length} of ${benchmark.planned.length} runs`, pages });
      return true;
    } catch (error) {
      if (wait === undefined) print(`  The results couldn't be put in the Brain (${errorText(error)}). They are in ${folder}.`);
      else await tools.sleep(wait);
    }
  }
  return false;
}

/** How far over its cap an Order can go: by what its agents at work may still cost when it gets there. */
function overByAnOrder({ sides, capUsd }: BenchmarkPlan): string {
  const agents = sides.flatMap((side) => side.agents ?? []);
  if (agents.length === 0) return "";
  const each = Math.min(capUsd, Math.max(...agents.map((its) => its.runBudgetUsd)));
  const most = Math.max(...agents.map((its) => its.atOnce));
  return ` An Order starts no turn once its Cost, with ${usd(each)} for each turn cut short, reaches the cap. An agent at work by then is stopped, but may have cost up to a Run's budget: it can go over by up to ${usd(each)}${most > 1 ? `, or up to ${usd(most * each)} while ${most} Reviewers work at once` : ""}.`;
}

/** What the owner reads before saying yes. */
export function planText(plan: BenchmarkPlan, claude: string, pretend: boolean): string {
  const { tasks, sides, stopUsd, capUsd, earlier } = plan;
  const models = (side: Side) => Object.entries(side.models).map(([who, model]) => `${model} (${who})`);
  const toDo = runsToDo(plan);
  const finished = tasks.length * sides.length - toDo.length;
  const runs = earlier?.runs ?? [];
  const left = stopUsd - spentUsd(runs);
  return [
    ...(pretend ? ["Pretend agents on made-up tasks: whatever it says below, nothing is spent.", ""] : []),
    `Benchmark: ${earlier === undefined ? "a new one" : `${earlier.benchmark.id}, carried on. For a new one, use --new`}`,
    `Tasks:     ${tasks.map((task) => task.id).join(", ")}`,
    `Sides:     ${sides.map((side) => `${SIDE_TITLES[side.name]}, on ${models(side).join(", ")}`).join("\n           ")}`,
    `Claude:    ${claude}`,
    `Runs:      ${toDo.length} to do, one at a time`,
    ...toDo.map(({ task, side, before }) => `             ${task.id}, ${SIDE_TITLES[side.name]}${before === undefined ? "" : `, again: ${noScoreText(before)}`}`),
    ...(finished === 0 ? [] : [`             ${finished} ${finished === 1 ? "has its score and" : "have their scores and"} won't run again`]),
    `Spending:  ${spentUsd(runs) === 0 ? `${usd(stopUsd)} is the stop for the whole Benchmark, nothing spent yet` : `${spentText(runs)} spent already, ${usd(left)} left of its ${usd(stopUsd)} stop`}`,
    `It can spend up to ${usd(Math.min(left, toDo.length * capUsd))}: ${usd(capUsd)} for each run, which starts only if all of that is left under the stop. Claude Code stops a session when its estimate reaches the cap, so a run can go over by its last reply.${overByAnOrder(plan)}`,
    ...(toDo.length * capUsd > left ? [`If each took its whole cap, there would be room for ${plural(Math.floor((left + 1e-9) / capUsd), "run")}.`] : []),
  ].join("\n");
}
