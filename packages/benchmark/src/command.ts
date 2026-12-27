import { join } from "node:path";
import { parseArgs } from "node:util";
import { usd, type BrainStore } from "@software-factory/foreman";
import { checkTasks, type CheckTools, type TaskCheck } from "./check.ts";
import type { CheckedTasks } from "./checked-tasks.ts";
import { reportText, resultsFolder } from "./report.ts";
import { latestBenchmarkFiles, runKey, standing, verdictOf, type BenchmarkFiles } from "./results.ts";
import { DEFAULT_BENCHMARK_RUN_CAP_USD, DEFAULT_STOP_USD, noRoom, planText, publishResults, runBenchmark, runsToDo, type BenchmarkPlan, type RunTools } from "./run.ts";
import { SIDE_TITLES, type Side } from "./sides/side.ts";
import { readTask, taskIds, TASKS_FOLDER, type BenchmarkTask, type TaskRead } from "./task.ts";
import type { Terminal } from "./terminal.ts";

const USAGE = [
  "usage: npm run benchmark -- <command>",
  "",
  "  check [task…]   Shows whether each task's hidden tests can decide a result: they must fail on the",
  "                  starting commit and pass on the real change, and the repo's own tests must pass on",
  "                  both. Runs no agent and spends no tokens. Checks every task in the Brain's",
  `                  ${TASKS_FOLDER}/ unless some are named.`,
  "",
  "  run [task…] [--side <side>]… [--stop <dollars>] [--cap <dollars>] [--new] [--pretend]",
  "                  Has each side work on each task and scores the results. The sides are",
  `                  ${Object.keys(SIDE_TITLES).join(", ")}.`,
  "                  THIS SPENDS MONEY: it shows what it can spend, and starts only when you type yes in",
  "                  a terminal. Runs every task and side unless some are named; a task must have been",
  "                  found ready by check first.",
  "                  It adds to the latest Benchmark: what that spent counts toward its stop, and runs",
  "                  with a score aren't repeated. So the same command again carries on a stopped one.",
  "                  --new starts another Benchmark, with a stop of its own. Leave it out to carry that on.",
  `                  --stop is the most the whole Benchmark may spend, over all its commands (${usd(DEFAULT_STOP_USD)}).`,
  `                  --cap is the most one Benchmark run may cost: one task on one side (${usd(DEFAULT_BENCHMARK_RUN_CAP_USD)}).`,
  "                  Both keep what an earlier command of the same Benchmark gave them.",
  "                  --pretend shows how it works for free, with made-up tasks and pretend agents.",
].join("\n");

/** How much of a command's output is shown, from its end. */
const OUTPUT_LINES = 15;

/** What the commands work with: the real thing (`openBenchmark`), or fakes. It can start no agent. */
export interface Benchmark extends CheckTools {
  /** The owner's Brain, where the tasks are. */
  readonly brain: Pick<BrainStore, "list" | "read">;
  readonly checked: CheckedTasks;
  close(): Promise<void>;
}

/** What `run` works with (`openRunnableBenchmark`, or `openPretendBenchmark`). */
export interface RunnableBenchmark extends Benchmark, RunTools {
  readonly brain: Pick<BrainStore, "list" | "read" | "commit">;
  readonly runner: RunTools["runner"];
  /** The sides there are, in the order they run. */
  readonly sides: readonly Side[];
  /** The Claude credential its agents would use, in words and never its value, or why there is none. */
  readonly claude: { readonly ok: true; readonly what: string } | { readonly ok: false; readonly problem: string };
  /** Called once, after the owner's yes: until then the sides have no Claude credential, so an agent started by mistake is refused. */
  allowSpending(): void;
}

export interface CommandIo {
  /** Called once the command line is understood; what it opens is closed however the command ends. */
  readonly open: () => Promise<Benchmark>;
  /** The same for `run`, with or without pretend agents. */
  readonly openToRun: (options: { readonly pretend: boolean }) => Promise<RunnableBenchmark>;
  readonly terminal: Terminal;
  readonly print: (text: string) => void;
}

/** Runs one Benchmark command and gives its exit code: 0 when all is well, 1 when something isn't, 2 for a command line it doesn't understand. */
export async function benchmarkCommand(args: readonly string[], io: CommandIo): Promise<number> {
  const misused = (problem: string) => {
    io.print(problem === "" ? USAGE : `${problem}\n\n${USAGE}`);
    return 2;
  };
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args],
      options: {
        help: { type: "boolean", short: "h" },
        side: { type: "string", multiple: true },
        stop: { type: "string" },
        cap: { type: "string" },
        new: { type: "boolean" },
        pretend: { type: "boolean" },
      },
      allowPositionals: true,
      strict: true,
    });
  } catch (error) {
    return misused(error instanceof Error ? error.message : String(error));
  }
  const { help, side: sides = [], stop, cap, new: startNew = false, pretend = false } = parsed.values;
  if (help === true) {
    io.print(USAGE);
    return 0;
  }
  const [command, ...names] = parsed.positionals;
  switch (command) {
    case undefined:
      return misused("");
    case "check": {
      if (Object.keys(parsed.values).length > 0) return misused("check takes only the names of tasks.");
      return closing(await io.open(), (benchmark) => check(benchmark, names, io.print));
    }
    case "run": {
      const [stopUsd, capUsd] = [dollars(stop), dollars(cap)];
      if (stopUsd === "not dollars") return misused("--stop takes an amount in dollars, such as 100 or 12.50.");
      if (capUsd === "not dollars") return misused("--cap takes an amount in dollars, such as 15 or 7.50.");
      if (!io.terminal.isTTY) {
        io.print("Nothing was started: a Benchmark spends money, so it starts only when someone types yes in a terminal.");
        return 1;
      }
      return closing(await io.openToRun({ pretend }), (benchmark) => run(benchmark, { names, sides, stopUsd, capUsd, startNew }, io));
    }
    default:
      return misused(`There is no command called ${command}.`);
  }
}

/** An option's amount. Undefined when it wasn't given. */
function dollars(typed: string | undefined): number | undefined | "not dollars" {
  if (typed === undefined) return undefined;
  const amount = /^\$?(\d{1,6}(\.\d{1,2})?)$/.exec(typed.trim())?.[1];
  return Number(amount) > 0 ? Number(amount) : "not dollars";
}

async function closing<T extends Benchmark>(benchmark: T, use: (benchmark: T) => Promise<number>): Promise<number> {
  try {
    return await use(benchmark);
  } finally {
    await benchmark.close();
  }
}

/** A task as the owner wrote it. */
interface TaskPage {
  readonly id: string;
  readonly page: string;
  readonly read: TaskRead;
}

/** The named tasks' pages, or every task's, or undefined once it has said why there are none. */
async function taskPages(brain: Pick<BrainStore, "list" | "read">, names: readonly string[], print: (text: string) => void): Promise<readonly TaskPage[] | undefined> {
  const ids = names.length > 0 ? [...new Set(names)] : await taskIds(brain);
  if (ids.length === 0) {
    print(`The Brain has no Benchmark tasks: write one page for each in ${TASKS_FOLDER}/, and commit it (docs/reference.md "Benchmark").`);
    return undefined;
  }
  const pages = await Promise.all(ids.map((id) => taskPage(brain, id)));
  const unknown = ids.filter((_, index) => pages[index] === undefined);
  if (unknown.length > 0) {
    print(`There is no task called ${unknown.join(" or ")}. The Brain has: ${(await taskIds(brain)).join(", ") || "none"}.`);
    return undefined;
  }
  return ids.map((id, index) => ({ id, page: pages[index]!, read: readTask(id, pages[index]!) }));
}

async function check(benchmark: Benchmark, names: readonly string[], print: (text: string) => void): Promise<number> {
  const tasks = await taskPages(benchmark.brain, names, print);
  if (tasks === undefined) return 1;
  const checked: TaskCheck[] = [];
  await checkTasks(
    benchmark,
    tasks.map((task) => task.read),
    (result) => {
      checked.push(result);
      print(checkText(result));
    },
  );
  for (const { id, status } of checked) {
    // Docker trouble says nothing about the task, so what an earlier check found still holds.
    if (status !== "not checked") await benchmark.checked.record(id, tasks.find((task) => task.id === id)!.page, status === "ready");
  }
  const counts = (["ready", "refused", "not checked"] as const).map((status) => [checked.filter((result) => result.status === status).length, status] as const);
  print(`${counts.flatMap(([count, status]) => (count > 0 ? [`${count} ${status}`] : [])).join(", ")}.`);
  return checked.every((result) => result.status === "ready") ? 0 : 1;
}

interface Chosen {
  readonly names: readonly string[];
  readonly sides: readonly string[];
  /** Undefined: as the Benchmark has it, or the default for a new one. */
  readonly stopUsd: number | undefined;
  readonly capUsd: number | undefined;
  /** Leave the latest Benchmark as it is, and start another. */
  readonly startNew: boolean;
}

/** Everything that can refuse comes before the question, and everything that can spend after it. */
async function run(benchmark: RunnableBenchmark, chosen: Chosen, { terminal, print }: CommandIo): Promise<number> {
  const unknown = chosen.sides.filter((name) => !benchmark.sides.some((side) => side.name === name));
  if (unknown.length > 0) {
    print(`There is no side called ${unknown.join(" or ")}. There is: ${benchmark.sides.map((side) => side.name).join(", ")}.`);
    return 1;
  }
  const pages = await taskPages(benchmark.brain, chosen.names, print);
  if (pages === undefined) return 1;
  const tasks: BenchmarkTask[] = [];
  const refusals: string[] = [];
  for (const { id, page, read } of pages) {
    if (!read.ok) refusals.push(`${id}: ${read.problems.join(" ")}`);
    else if (!(await benchmark.checked.isReady(id, page))) refusals.push(`${id}: check hasn't found it ready since its page last changed. Run: npm run benchmark -- check ${id}`);
    else tasks.push(read.task);
  }
  if (refusals.length > 0) {
    print(`Nothing was started.\n\n${refusals.map((refusal) => `  ${refusal}`).join("\n")}`);
    return 1;
  }
  const earlier = chosen.startNew ? undefined : await latestBenchmarkFiles(benchmark.dataDir);
  const plan: BenchmarkPlan = {
    tasks,
    sides: benchmark.sides.filter((side) => chosen.sides.length === 0 || chosen.sides.includes(side.name)),
    stopUsd: chosen.stopUsd ?? earlier?.benchmark.stopUsd ?? DEFAULT_STOP_USD,
    capUsd: chosen.capUsd ?? earlier?.benchmark.capUsd ?? DEFAULT_BENCHMARK_RUN_CAP_USD,
    ...(earlier !== undefined && { earlier }),
  };
  const { score, start } = runsToDo(plan);
  if (earlier !== undefined && score.length + start.length === 0) {
    // The command that finished the last of them may have been killed before it could write its report.
    const inBrain = await publishResults(benchmark, earlier, print);
    showResults(benchmark, earlier, inBrain, print);
    print(`Nothing was started: every one of these runs has its score already. To run them again, start a new Benchmark with --new.`);
    return inBrain ? 0 : 1;
  }
  // Neither keeps work that is paid for from its score.
  if (!benchmark.claude.ok && start.length > 0) {
    print(`Nothing was started. ${benchmark.claude.problem}`);
    return 1;
  }
  const tooLittle = noRoom(plan, earlier?.runs ?? []);
  if (tooLittle !== undefined && score.length === 0) {
    print(`Nothing was started: ${tooLittle}. Give it a higher --stop${earlier === undefined ? "" : ", start a new Benchmark with --new,"} or a lower --cap.`);
    return 1;
  }
  print(`${planText(plan, benchmark.claude.ok ? benchmark.claude.what : "none, and scoring needs none", benchmark.pretend === true)}\n`);
  const answer = await terminal.ask("Type yes to start. Anything else spends nothing: ");
  if (answer.trim().toLowerCase() !== "yes") {
    print("Nothing was started and nothing was spent.");
    return 1;
  }

  benchmark.allowSpending();
  const { files, inBrain } = await runBenchmark(benchmark, plan, print);
  showResults(benchmark, files, inBrain, print);
  const scored = new Set(standing(files.runs).filter((record) => verdictOf(record).solved !== undefined).map(runKey));
  if (files.benchmark.planned.every((planned) => scored.has(runKey(planned)))) return inBrain ? 0 : 1;
  if (benchmark.pretend !== true) print(`Some runs have no score. The same command again${chosen.startNew ? ", without --new," : ""} carries on with only those.`);
  return 1;
}

function showResults(benchmark: RunnableBenchmark, files: BenchmarkFiles, inBrain: boolean, print: (text: string) => void): void {
  print(`\n${reportText(files.benchmark, files.runs)}`);
  const report = join(files.folder, "report.md");
  print(benchmark.pretend === true ? `The report and every final diff: ${files.folder}` : `The report: ${report}${inBrain ? `, and in the Brain at ${resultsFolder(files.benchmark.id)}/report.md with every final diff` : ""}`);
}

/** The task's page, or undefined when there is none by that name. */
async function taskPage(brain: Pick<BrainStore, "read">, id: string): Promise<string | undefined> {
  // A name the Brain could never have a page for is refused by its store.
  return brain.read(`${TASKS_FOLDER}/${id}.md`).catch(() => undefined);
}

/** A checked task as the owner reads it: its status and name, then each finding, indented, with the end of the output behind it. */
function checkText(check: TaskCheck): string {
  const lines = [`${check.status.padEnd(12)}${check.id}`];
  for (const { text, output } of check.findings) {
    lines.push(`  ${text.trimEnd().replaceAll("\n", "\n  ")}`);
    if (output === undefined) continue;
    const printed = output.trimEnd().split("\n");
    if (printed.length > OUTPUT_LINES) lines.push("    …");
    lines.push(...printed.slice(-OUTPUT_LINES).map((line) => `    ${line}`));
  }
  return lines.join("\n");
}
