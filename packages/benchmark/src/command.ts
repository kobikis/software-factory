import { parseArgs } from "node:util";
import type { BrainStore } from "@software-factory/foreman";
import { checkTasks, type CheckTools, type TaskCheck } from "./check.ts";
import { readTask, taskIds, TASKS_FOLDER } from "./task.ts";

const USAGE = [
  "usage: npm run benchmark -- <command>",
  "",
  "  check [task…]   Shows whether each task's hidden tests can decide a result: they must fail on the",
  "                  starting commit and pass on the real change, and the repo's own tests must pass on",
  "                  both. Runs no agent and spends no tokens. Checks every task in the Brain's",
  `                  ${TASKS_FOLDER}/ unless some are named.`,
].join("\n");

/** How much of a command's output is shown, from its end. */
const OUTPUT_LINES = 15;

/** What the commands work with: the real thing (`openBenchmark`), or fakes. */
export interface Benchmark extends CheckTools {
  /** The owner's Brain, where the tasks are. */
  readonly brain: Pick<BrainStore, "list" | "read">;
  close(): Promise<void>;
}

export interface CommandIo {
  /** Called once the command line is understood; what it opens is closed however the command ends. */
  readonly open: () => Promise<Benchmark>;
  readonly print: (text: string) => void;
}

/** Runs one Benchmark command and gives its exit code: 0 when all is well, 1 when something isn't, 2 for a command line it doesn't understand. */
export async function benchmarkCommand(args: readonly string[], io: CommandIo): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args: [...args], options: { help: { type: "boolean", short: "h" } }, allowPositionals: true, strict: true });
  } catch (error) {
    io.print(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`);
    return 2;
  }
  if (parsed.values.help === true) {
    io.print(USAGE);
    return 0;
  }
  const [command, ...names] = parsed.positionals;
  if (command !== "check") {
    io.print(command === undefined ? USAGE : `There is no command called ${command}.\n\n${USAGE}`);
    return 2;
  }
  const benchmark = await io.open();
  try {
    return await check(benchmark, names, io.print);
  } finally {
    await benchmark.close();
  }
}

async function check(benchmark: Benchmark, names: readonly string[], print: (text: string) => void): Promise<number> {
  const ids = names.length > 0 ? [...new Set(names)] : await taskIds(benchmark.brain);
  if (ids.length === 0) {
    print(`The Brain has no Benchmark tasks: write one page for each in ${TASKS_FOLDER}/, and commit it (docs/reference.md "Benchmark").`);
    return 1;
  }
  const pages = await Promise.all(ids.map((id) => taskPage(benchmark.brain, id)));
  const unknown = ids.filter((_, index) => pages[index] === undefined);
  if (unknown.length > 0) {
    print(`There is no task called ${unknown.join(" or ")}. The Brain has: ${(await taskIds(benchmark.brain)).join(", ") || "none"}.`);
    return 1;
  }
  const checked: TaskCheck[] = [];
  await checkTasks(
    benchmark,
    ids.map((id, index) => readTask(id, pages[index]!)),
    (result) => {
      checked.push(result);
      print(checkText(result));
    },
  );
  const counts = (["ready", "refused", "not checked"] as const).map((status) => [checked.filter((result) => result.status === status).length, status] as const);
  print(`${counts.flatMap(([count, status]) => (count > 0 ? [`${count} ${status}`] : [])).join(", ")}.`);
  return checked.every((result) => result.status === "ready") ? 0 : 1;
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
