import { BRAIN_PATHS, usd } from "@software-factory/foreman";
import { countedUsd, verdictOf, type BenchmarkRecord, type RunRecord } from "./results.ts";
import type { TestsOutcome } from "./scoring.ts";
import { SIDE_TITLES } from "./sides/side.ts";

/** Where a Benchmark's report and its runs' pages go in the Brain, one folder each. No agent can find or read them. */
export function resultsFolder(benchmarkId: string): string {
  return `${BRAIN_PATHS.benchmark}/results/${benchmarkId}`;
}

/**
 * The whole Benchmark as the owner reads it, made from its records alone, so
 * it covers every run whichever command ran it.
 */
export function reportText(benchmark: BenchmarkRecord, runs: readonly RunRecord[]): string {
  return `${[
    `# Benchmark ${benchmark.id}`,
    ...(benchmark.pretend === true ? ["**Pretend agents worked on made-up tasks: none of this is a real result, and nothing was spent.**"] : []),
    ...(benchmark.stopped !== undefined ? [`**Stopped early:** ${oneLine(benchmark.stopped)}`] : []),
    resultRows(runs),
    ...sideTotals(runs),
    spent(runs),
    ...happened(runs),
    ...notStarted(benchmark, runs),
    ranOn(runs),
    READING_IT,
  ].join("\n\n")}\n`;
}

/** One row per run. */
function resultRows(runs: readonly RunRecord[]): string {
  const yesNo = (is: boolean | undefined) => (is === undefined ? "–" : is ? "yes" : "no");
  return table(
    ["Task", "Side", "Solved", "Existing tests broken", "Cost", "Time", "Stopped", "Work"],
    runs.map((run) => {
      const verdict = verdictOf(run);
      return [
        run.task,
        SIDE_TITLES[run.side],
        verdict.solved === undefined ? "no score" : yesNo(verdict.solved),
        yesNo(verdict.brokeTests),
        costText(run),
        run.ended === undefined ? "–" : durationText(run.ended.ms),
        stoppedText(run),
        `[diff](${run.id}.md)`,
      ];
    }),
  );
}

/** What the Benchmark decides by: tasks solved, then Cost, then time. Runs with no score say nothing about their side, so they are left out. */
function sideTotals(runs: readonly RunRecord[]): string[] {
  const scored = runs.filter((run) => verdictOf(run).solved !== undefined);
  const sides = [...new Set(runs.map((run) => run.side))];
  const rows = sides.map((side) => {
    const its = scored.filter((run) => run.side === side);
    const verdicts = its.map(verdictOf);
    const known = its.every((run) => run.ended?.costKnown === true);
    return [
      SIDE_TITLES[side],
      `${verdicts.filter((verdict) => verdict.solved === true).length} of ${its.length}`,
      String(verdicts.filter((verdict) => verdict.brokeTests === true).length),
      `${known ? "" : "at most "}${usd(its.reduce((sum, run) => sum + countedUsd(run), 0))}`,
      durationText(its.reduce((sum, run) => sum + run.ended!.ms, 0)),
    ];
  });
  const uneven = [...new Set(runs.map((run) => run.task))].filter((task) => !sides.every((side) => scored.some((run) => run.task === task && run.side === side)));
  return [
    "## Totals for each side",
    table(["Side", "Solved", "Existing tests broken", "Cost", "Time"], rows),
    ...(uneven.length === 0 || sides.length < 2 ? [] : [`**These don't compare as they are:** only runs with a score count, and not every side has one on ${uneven.join(", ")}.`]),
  ];
}

/** A run's Cost, saying so when some of it is unknown. */
export function costText({ ended, capUsd }: Pick<RunRecord, "ended" | "capUsd">): string {
  if (ended?.costKnown === true) return usd(ended.costUsd);
  return `unknown, up to ${usd(Math.max(capUsd, ended?.costUsd ?? 0))}`;
}

function stoppedText({ ended, capUsd }: RunRecord): string {
  switch (ended?.ending.kind) {
    case undefined:
      return "cut off";
    case "finished":
      return "";
    case "stopped at its cap":
      return `at its ${usd(capUsd)} cap`;
    default:
      return ended!.ending.kind;
  }
}

function spent(runs: readonly RunRecord[]): string {
  const known = runs.every((run) => run.ended?.costKnown === true);
  return `Spent: ${known ? "" : "at most "}${usd(runs.reduce((sum, run) => sum + countedUsd(run), 0))} in Claude Code's estimate${known ? "" : ", counting a run whose Cost is unknown at its cap"}. It isn't in the factory's monthly total.`;
}

/** The runs whose row needs a reason, and what else a side reported. */
function happened(runs: readonly RunRecord[]): string[] {
  const lines = runs.flatMap((run) => {
    const said = [...whyText(run), ...(run.ended?.notes ?? [])];
    return said.length === 0 ? [] : [`- ${run.task}, ${SIDE_TITLES[run.side]}: ${said.map(oneLine).join(" ")}`];
  });
  return lines.length === 0 ? [] : [`## What happened\n\n${lines.join("\n")}`];
}

/** Why a run has no score, or ended before it was finished. */
export function whyText({ side, ended }: Pick<RunRecord, "side" | "ended">): readonly string[] {
  if (ended === undefined) return ["The command was cut off while it was at work."];
  const { ending, score, scoreProblem } = ended;
  const why: string[] = [];
  if (ending.kind === "ended early") why.push(`The ${side === "baseline" ? "session" : "Order"} ended early: ${ending.reason}`);
  if (ending.kind === "not run") why.push(`It couldn't run, which isn't the side's doing: ${ending.reason}`);
  if (ending.kind === "refused by Claude") why.push(`Claude refused the work: ${ending.reason}`);
  if (scoreProblem !== undefined) why.push(`Its work couldn't be scored: ${scoreProblem}`);
  if (score?.hiddenTests.outcome === "not run") why.push(`Its hidden tests couldn't run: ${score.hiddenTests.reason}`);
  if (score?.existingTests.outcome === "not run") why.push(`The Test command couldn't run: ${score.existingTests.reason}`);
  return why;
}

function notStarted({ planned }: BenchmarkRecord, runs: readonly RunRecord[]): string[] {
  const missing = planned.filter(({ task, side }) => !runs.some((run) => run.task === task && run.side === side));
  return missing.length === 0 ? [] : [`## Not started\n\n${missing.map(({ task, side }) => `- ${task}, ${SIDE_TITLES[side]}`).join("\n")}`];
}

/** The factory's commit and the models: every one there was, when runs differ. */
function ranOn(runs: readonly RunRecord[]): string {
  const each = (values: readonly string[]) => [...new Set(values)].join(", ");
  const sides = [...new Set(runs.map((run) => run.side))].map((side) => {
    const its = runs.filter((run) => run.side === side);
    const used = each(its.flatMap((run) => run.ended?.modelsUsed ?? []));
    return `- ${SIDE_TITLES[side]}: ${each(its.flatMap((run) => Object.entries(run.models).map(([who, model]) => `${model} (${who})`)))}${used === "" ? "" : `. Claude Code reported using ${used}`}`;
  });
  return [`## What it ran on`, [`- Factory commit: ${each(runs.map((run) => run.factoryCommit)) || "none ran"}`, ...sides].join("\n")].join("\n\n");
}

const READING_IT = [
  "## Reading it",
  [
    "- **One run per task and side shows only big differences.** The same agent on the same task can end differently the next time, so don't read a small gap as a result.",
    "- Solved: every hidden test passes, the repo's own Test command still passes, and the side finished under its cap.",
    "- The score can't see a side that weakened an existing test, or changed what the Test command calls. Each task's page has the final diff, which never changes the score.",
    "- The factory's Order gets no human help: it starts with an empty Brain, and a script accepts each answer its agents recommend. It works on one Ticket at a time, but the Reviewers of one round work together, as they always do.",
    "- Time is how long the side worked, without making the copy, building the image or running the tests.",
  ].join("\n"),
].join("\n\n");

/** The most of a diff a page holds. */
const MAX_DIFF = 1_000_000;

/** One run's page: how its tests went, and its final diff. `diffFile`: where all of the diff is. */
export function runText(run: RunRecord, diff: string | undefined, diffFile: string): string {
  const { solved, brokeTests } = verdictOf(run);
  const score = run.ended?.score;
  const shown = diff === undefined || diff.length <= MAX_DIFF ? diff : diff.slice(0, MAX_DIFF);
  return `${[
    `# ${run.task}, ${SIDE_TITLES[run.side]}`,
    "[The report](report.md)",
    [
      `- Solved: ${solved === undefined ? "no score" : solved ? "yes" : "no"}`,
      ...(brokeTests === undefined ? [] : [`- Existing tests broken: ${brokeTests ? "yes" : "no"}`]),
      ...(run.ended?.ending.kind === "stopped at its cap" ? [`- Stopped at its ${usd(run.capUsd)} cap`] : []),
      `- Cost: ${costText(run)}`,
      ...whyText(run).map((why) => `- ${oneLine(why)}`),
    ].join("\n"),
    ...testsText("Hidden tests", score?.hiddenTests),
    ...testsText("The Run Recipe's Test command", score?.existingTests),
    "## Final diff",
    shown === undefined || shown === "" ? "It changed nothing." : fenced("diff", shown),
    ...(shown === diff ? [] : [`Only its first ${MAX_DIFF.toLocaleString("en-US")} characters are here. All of it is in \`${diffFile}\`.`]),
  ].join("\n\n")}\n`;
}

/** How much of a test run's output a page holds, from its end. */
const OUTPUT_LINES = 40;

function testsText(what: string, tests: TestsOutcome | undefined): string[] {
  if (tests === undefined || tests.outcome === "not run") return [];
  const output = tests.output.trimEnd().split("\n").slice(-OUTPUT_LINES).join("\n");
  return [`## ${what}: ${tests.outcome}${tests.outcome === "failed" && tests.timedOut === true ? ", past the time limit" : ""}`, ...(output === "" ? [] : [fenced("text", output)])];
}

/** `text` in a code block, with a fence longer than any in it. */
function fenced(language: string, text: string): string {
  const fence = "`".repeat(Math.max(3, ...[...text.matchAll(/`{3,}/g)].map(([run]) => run.length + 1)));
  return `${fence}${language}\n${text.replace(/\n$/, "")}\n${fence}`;
}

/** A Markdown table, with each column as wide as its longest cell, so it reads well in a terminal too. */
function table(head: readonly string[], rows: readonly (readonly string[])[]): string {
  const cells = [head, ...rows].map((row) => row.map((cell) => oneLine(cell).replaceAll("|", "\\|")));
  const widths = head.map((_, column) => Math.max(...cells.map((row) => row[column]!.length)));
  const line = (row: readonly string[]) => `| ${row.map((cell, column) => cell.padEnd(widths[column]!)).join(" | ")} |`;
  return [line(cells[0]!), `| ${widths.map((width) => "-".repeat(width)).join(" | ")} |`, ...cells.slice(1).map(line)].join("\n");
}

export function durationText(ms: number): string {
  const seconds = Math.round(ms / 1000);
  const [hours, minutes] = [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60)];
  return hours > 0 ? `${hours}h ${minutes}m` : minutes > 0 ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}

function oneLine(text: string): string {
  return text.trim().replace(/\s*\n\s*/g, " ");
}
