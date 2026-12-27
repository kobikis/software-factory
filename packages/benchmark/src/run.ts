import { errorText, MAX_ATTEMPTS, plural, usd, type AgentRunner, type BrainPage, type BrainStore, type FinishCheckRequest } from "@software-factory/foreman";
import { join } from "node:path";
import { copyFitness, type CheckTools } from "./check.ts";
import { costText, durationText, noScoreText, reportText, resultsFolder, runText, spentText } from "./report.ts";
import { awaitsScore, canBeScored, newBenchmarkFiles, runKey, spentUsd, standing, verdictOf, type BenchmarkFiles, type PlannedRun, type RunEnd, type BenchmarkRunRecord } from "./results.ts";
import { scoreBranch, solved, type ScoreRequest } from "./scoring.ts";
import { SIDE_TITLES, type Ending, type Side, type SideOutcome } from "./sides/side.ts";
import { taskImages, type TaskImage } from "./task-image.ts";
import type { TaskCopy } from "./task-copy.ts";
import type { BenchmarkTask } from "./task.ts";
import { writeWhole } from "./write-whole.ts";

/** The most one Benchmark run may cost: one task on one side. An agent's Run has a budget of its own, inside it. */
export const DEFAULT_BENCHMARK_RUN_CAP_USD = 15;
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
  /** The most one Benchmark run may cost. */
  readonly capUsd: number;
  /** The Benchmark it carries on. None: a new one. */
  readonly earlier?: BenchmarkFiles;
}

interface PlannedStart {
  readonly task: BenchmarkTask;
  readonly side: Side;
  /** Its last start, which left it without a score. */
  readonly before?: BenchmarkRunRecord;
}

/** What a command has to do, in order: the work that only needs its score, which is free, then the sides to start. */
export interface ToDo {
  readonly score: readonly (PlannedStart & { readonly before: BenchmarkRunRecord })[];
  readonly start: readonly PlannedStart[];
}

const everyRun = ({ tasks, sides }: BenchmarkPlan) => tasks.flatMap((task) => sides.map((side) => ({ task, side })));

/** The plan's runs that have no score: never started, to start again, or only to score. */
export function runsToDo(plan: BenchmarkPlan): ToDo {
  const started = new Map(standing(plan.earlier?.runs ?? []).map((run) => [runKey(run), run]));
  const score: (PlannedStart & { before: BenchmarkRunRecord })[] = [];
  const start: PlannedStart[] = [];
  for (const { task, side } of everyRun(plan)) {
    const before = started.get(runKey({ task: task.id, side: side.name }));
    if (before === undefined) start.push({ task, side });
    else if (awaitsScore(before)) score.push({ task, side, before });
    else if (verdictOf(before).solved === undefined) start.push({ task, side, before });
  }
  return { score, start };
}

/** Why no Benchmark run may start, or undefined while one's whole cap fits under what is left of the stop. */
export function noRoom({ stopUsd, capUsd }: Pick<BenchmarkPlan, "stopUsd" | "capUsd">, runs: readonly BenchmarkRunRecord[]): string | undefined {
  const left = stopUsd - spentUsd(runs);
  // A hair of give, for sums such as 0.1 + 0.2.
  if (capUsd <= left + 1e-9) return undefined;
  return `${usd(Math.max(0, left))} is left of its ${usd(stopUsd)} stop, less than the ${usd(capUsd)} cap of a Benchmark run`;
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
  const { score, start } = runsToDo(plan);
  const { stopUsd, capUsd } = plan;
  const about = { planned: everyRun(plan).map(({ task, side }) => ({ task: task.id, side: side.name })), stopUsd, capUsd };
  const files = plan.earlier ?? (await newBenchmarkFiles(tools.dataDir, tools.now(), { ...about, ...(tools.pretend === true && { pretend: true }) }));
  if (plan.earlier !== undefined) await files.carryOn(about);

  const image = taskImages(tools.images, tools.copies.repoHost);
  let inBrain = true;
  // First, so that no stop or refusal keeps it from being done.
  const again: PlannedStart[] = [];
  for (const work of score) {
    print(`${work.task.id}, ${SIDE_TITLES[work.side.name]}: scoring the work it has…`);
    if ((await scoreKept(tools, { task: work.task, run: work.before, image, files }, print)) === "start again") again.push(work);
    inBrain = await publishResults(tools, files, print);
  }
  const starts = [...again, ...start];
  for (const [index, { task, side }] of starts.entries()) {
    const tooLittle = noRoom(plan, files.runs);
    if (tooLittle !== undefined) {
      await files.stopped(`${tooLittle}, so no other run was started.`);
      print(`Stopped: ${tooLittle}.`);
      inBrain = await publishResults(tools, files, print);
      break;
    }
    print(`${index + 1} of ${starts.length}  ${task.id}, ${SIDE_TITLES[side.name]}…`);
    const { ending } = (await startedRun(tools, { task, side, capUsd, image, files }, print)).ended!;
    if (ending.kind === "refused by Claude") await files.stopped(`Claude refused the work, so no other run was started: ${ending.reason}`);
    inBrain = await publishResults(tools, files, print);
    if (ending.kind === "refused by Claude") break;
  }
  return { files, inBrain };
}

/**
 * Scores work an earlier command paid for, from its kept diff on a fresh
 * copy, in the run's own record. `start again`: the diff can't be used, which
 * the record says. When it is the copy, the image or the tests that fail, the
 * run stays without a score, to be tried by a later command.
 */
async function scoreKept(tools: RunTools, { task, run, image, files }: { readonly task: BenchmarkTask; readonly run: BenchmarkRunRecord } & Pick<OneRun, "image" | "files">, print: (text: string) => void): Promise<"kept" | "start again"> {
  const { score: _score, scoreProblem: _problem, ...worked } = run.ended!;
  const keep = async (found: Pick<RunEnd, "score" | "scoreProblem">) => files.ended(run.id, { ...worked, ...found });
  const showing = async (found: Pick<RunEnd, "score" | "scoreProblem">) => {
    const kept = await keep(found);
    print(`  ${resultText(kept)}${found.scoreProblem === undefined ? "" : `: ${found.scoreProblem}`}`);
    return "kept" as const;
  };
  let ready = await prepared(tools, task, image);
  for (const wait of TRY_AGAIN_MS) {
    if (ready.ok) break;
    await tools.sleep(wait);
    ready = await prepared(tools, task, image);
  }
  if (!ready.ok) return showing({ scoreProblem: ready.problem });
  const { copy, test } = ready;
  try {
    const work = await files.restoreWork(run, copy);
    if (!work.ok) {
      await keep({ scoreProblem: work.problem });
      print(`  Its side works again: ${work.problem}.`);
      return "start again";
    }
    return await showing(await scored(tools, { runner: tools.runner, task, copy, branch: work.branch, image: ready.image, test }));
  } catch (error) {
    return showing({ scoreProblem: errorText(error) });
  } finally {
    await removed(tools, copy);
  }
}

/** One Benchmark run, tried again a few times while it can't start. One that cost anything isn't: a new try would cost it again, and that takes the owner's yes. */
async function startedRun(tools: RunTools, about: OneRun, print: (text: string) => void): Promise<BenchmarkRunRecord> {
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
async function oneRun(tools: RunTools, { task, side, capUsd, image, files }: OneRun): Promise<BenchmarkRunRecord> {
  const about = { task: task.id, side: side.name, capUsd, startedAt: tools.now().toISOString(), factoryCommit: tools.factoryCommit, models: side.models };
  const notRun = async (reason: string) => files.ended((await files.started(about)).id, { ending: { kind: "not run", reason }, costUsd: 0, costKnown: true, modelsUsed: [], ms: 0 });

  const ready = await prepared(tools, task, image);
  if (!ready.ok) return notRun(ready.problem);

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
    const { branch, ...rest } = { ...outcome, ending: triedEnough(outcome.ending, { task: task.id, side: side.name }, files.runs) };
    let end: RunEnd = { ...rest, ms: tools.now().getTime() - from };
    // Kept before the tests run, which are free to run again: the side's work isn't.
    await files.ended(id, end);
    if (branch !== undefined) {
      try {
        end = { ...end, tree: await files.keepDiff(id, { clone: copy.clone, commit: copy.commit, branch }) };
        // So that a command killed from here on leaves work a later one only has to score.
        await files.ended(id, end);
        if (canBeScored(end.ending)) {
          end = { ...end, ...(await scored(tools, { runner: tools.runner, task, copy, branch, image: ready.image, test })) };
        }
      } catch (error) {
        end = { ...end, scoreProblem: errorText(error) };
      }
    } else if (outcome.ending.kind === "finished") end = { ...end, scoreProblem: "Its branch isn't there." };
    return await files.ended(id, end);
  } finally {
    await removed(tools, copy);
  }
}

/** A run that broke off as often as the factory may try a Ticket is over: its side had the same chances. */
function triedEnough(ending: Ending, run: PlannedRun, runs: readonly BenchmarkRunRecord[]): Ending {
  if (ending.kind !== "broke off") return ending;
  const times = 1 + runs.filter((other) => runKey(other) === runKey(run) && other.ended?.ending.kind === "broke off").length;
  return times < MAX_ATTEMPTS ? ending : { kind: "ended early", reason: `it broke off ${times} times on this task, the last time with: ${ending.reason}` };
}

/** A copy that can't be removed now is when the task's next one is made. */
async function removed({ copies }: RunTools, copy: TaskCopy): Promise<void> {
  await copies.remove(copy).catch(() => {});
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

type Prepared = { readonly ok: true; readonly copy: TaskCopy; readonly test: FinishCheckRequest; readonly image: string } | { readonly ok: false; readonly problem: string };

/** The task's fresh copy, its image and the Test command to score with, or why there is none. It spends nothing. */
async function prepared({ copies }: RunTools, task: BenchmarkTask, image: OneRun["image"]): Promise<Prepared> {
  try {
    const copy = await copies.make(task, "starting commit");
    const fitness = await copyFitness(copies.repoHost, copy.targetRepo);
    if (!fitness.ok) return { ok: false, problem: fitness.problems.join(" ") };
    const built = await image(copy.targetRepo);
    return built.ok ? { ok: true, copy, test: fitness.test, image: built.image } : { ok: false, problem: built.reason };
  } catch (error) {
    return { ok: false, problem: errorText(error) };
  }
}

/** A run's result in one line. */
function resultText(run: BenchmarkRunRecord): string {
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

/** The most a yes can cost. */
function spendingText(plan: BenchmarkPlan, starts: number, toScore: number): string {
  const { stopUsd, capUsd, earlier } = plan;
  const runs = earlier?.runs ?? [];
  const most = noRoom(plan, runs) === undefined ? Math.min(stopUsd - spentUsd(runs), starts * capUsd) : 0;
  const unusable = "a kept diff can't be used: then its side works again, for up to";
  const overall =
    starts === 0
      ? `It spends nothing, unless ${unusable} ${usd(capUsd)}.`
      : `It can spend up to ${usd(most)}: ${usd(capUsd)} for each Benchmark run${toScore === 0 ? "" : `. It can spend more only if ${unusable} ${usd(capUsd)} too`}.`;
  return `${overall} One starts only if its whole cap is left under the stop. Claude Code stops a session when its estimate reaches the cap, so a Benchmark run can go over by its last reply.${overByAnOrder(plan)}`;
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
  const { score, start } = runsToDo(plan);
  const finished = tasks.length * sides.length - score.length - start.length;
  const runs = earlier?.runs ?? [];
  const left = stopUsd - spentUsd(runs);
  return [
    ...(pretend ? ["Pretend agents on made-up tasks: whatever it says below, nothing is spent.", ""] : []),
    `Benchmark: ${earlier === undefined ? "a new one" : `${earlier.benchmark.id}, carried on. For a new one, use --new`}`,
    `Tasks:     ${tasks.map((task) => task.id).join(", ")}`,
    `Sides:     ${sides.map((side) => `${SIDE_TITLES[side.name]}, on ${models(side).join(", ")}`).join("\n           ")}`,
    `Claude:    ${claude}`,
    `Runs:      ${plural(start.length, "Benchmark run")} to do, one at a time${score.length === 0 ? "" : `, after ${score.length} to score, free`}`,
    ...score.map(({ task, side }) => `             ${task.id}, ${SIDE_TITLES[side.name]}, to score, free`),
    ...start.map(({ task, side, before }) => `             ${task.id}, ${SIDE_TITLES[side.name]}${before === undefined ? "" : `, again: ${noScoreText(before)}`}`),
    ...(finished === 0 ? [] : [`             ${finished} ${finished === 1 ? "has its score and" : "have their scores and"} won't run again`]),
    `Spending:  ${spentUsd(runs) === 0 ? `${usd(stopUsd)} is the stop for the whole Benchmark, nothing spent yet` : `${spentText(runs)} spent already, ${usd(left)} left of its ${usd(stopUsd)} stop`}`,
    spendingText(plan, start.length, score.length),
    ...(start.length * capUsd > left ? [`If each took its whole cap, there would be room for ${plural(Math.floor((left + 1e-9) / capUsd), "Benchmark run")}.`] : []),
  ].join("\n");
}
