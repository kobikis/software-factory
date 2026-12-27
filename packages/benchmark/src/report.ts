import { BRAIN_PATHS, listed, usd } from "@software-factory/foreman";
import { awaitsScore, countedUsd, reportedUsd, runKey, spentUsd, standing, verdictOf, type BenchmarkRecord, type BenchmarkRunRecord } from "./results.ts";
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
export function reportText(benchmark: BenchmarkRecord, runs: readonly BenchmarkRunRecord[]): string {
  return `${[
    `# Benchmark ${benchmark.id}`,
    ...(benchmark.pretend === true ? ["**Pretend agents worked on made-up tasks: none of this is a real result, and nothing was spent.**"] : []),
    ...(benchmark.stopped !== undefined ? [`**Stopped early:** ${oneLine(benchmark.stopped)}`] : []),
    ...changed(runs),
    resultRows(standing(runs)),
    ...sideTotals(runs),
    spent(benchmark, runs),
    ...happened(runs),
    ...notStarted(benchmark, runs),
    ...noScoreYet(runs),
    ranOn(runs),
    READING_IT,
  ].join("\n\n")}\n`;
}

/** One row per task and side: its latest start, the only one that can have a score. */
function resultRows(runs: readonly BenchmarkRunRecord[]): string {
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
        costText([run]),
        run.ended === undefined ? "–" : durationText(run.ended.ms),
        stoppedText(run),
        `[diff](${run.id}.md)`,
      ];
    }),
  );
}

/** What the Benchmark decides by: tasks solved, then Cost, then time. The Cost is of every start; the rest is of each run's latest. */
function sideTotals(runs: readonly BenchmarkRunRecord[]): string[] {
  const latest = standing(runs);
  const sides = [...new Set(runs.map((run) => run.side))];
  const rows = sides.map((side) => {
    const its = latest.filter((run) => run.side === side);
    const verdicts = its.map(verdictOf);
    return [
      SIDE_TITLES[side],
      `${verdicts.filter((verdict) => verdict.solved === true).length} of ${verdicts.filter((verdict) => verdict.solved !== undefined).length}`,
      String(verdicts.filter((verdict) => verdict.brokeTests === true).length),
      costText(runs.filter((run) => run.side === side)),
      durationText(its.reduce((sum, run) => sum + (run.ended?.ms ?? 0), 0)),
    ];
  });
  const scored = new Set(latest.filter((run) => verdictOf(run).solved !== undefined).map(runKey));
  const uneven = [...new Set(runs.map((run) => run.task))].filter((task) => !sides.every((side) => scored.has(runKey({ task, side }))));
  return [
    "## Totals for each side",
    table(["Side", "Solved", "Existing tests broken", "Cost", "Time"], rows),
    ...(uneven.length === 0 || sides.length < 2 ? [] : [`**These don't compare as they are:** not every side has a score on ${listed(uneven)}.`]),
  ];
}

/** What runs cost together: when some of it is unknown, from what was reported to what counts against the stop. */
export function costText(runs: readonly BenchmarkRunRecord[]): string {
  const counted = usd(spentUsd(runs));
  if (runs.every(isCostKnown)) return counted;
  const reported = usd(runs.reduce((sum, run) => sum + reportedUsd(run), 0));
  return reported === counted ? `${counted}, not all of it reported` : `${reported} to ${counted}`;
}

const isCostKnown = (run: BenchmarkRunRecord) => run.ended?.costKnown === true;

function stoppedText({ ended, capUsd }: BenchmarkRunRecord): string {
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

/** What runs count for together: "at most" when the Cost of one of them is unknown. */
export function spentText(runs: readonly BenchmarkRunRecord[]): string {
  return `${runs.every(isCostKnown) ? "" : "at most "}${usd(spentUsd(runs))}`;
}

function spent({ stopUsd }: BenchmarkRecord, runs: readonly BenchmarkRunRecord[]): string {
  const known = runs.every(isCostKnown);
  const over = spentUsd(runs) - stopUsd;
  return [
    `Spent: ${spentText(runs)} of its ${usd(stopUsd)} stop in Claude Code's estimate`,
    ...(known ? [] : [", counting a Benchmark run whose Cost is unknown at its cap or more"]),
    ...(over > 0.005 ? [`. That is ${usd(over)} over, as a Benchmark run can go over its cap`] : []),
    ". It isn't in the factory's monthly total.",
  ].join("");
}

/** What wasn't the same for every run, though the factory was meant to be. */
function changed(runs: readonly BenchmarkRunRecord[]): string[] {
  const differs = (values: readonly string[]) => new Set(values).size > 1;
  const sides = [...new Set(runs.map((run) => run.side))].filter((side) => differs(runs.filter((run) => run.side === side).map(askedFor)));
  const what = [
    ...(differs(runs.map((run) => run.factoryCommit)) ? ["the factory's commit"] : []),
    ...sides.map((side) => `the ${SIDE_TITLES[side]}'s models`),
    ...(differs(runs.map((run) => usd(run.capUsd))) ? ["the cap"] : []),
  ];
  return what.length === 0 ? [] : [`**It changed between runs:** ${listed(what)}, so their results may not compare. See "What it ran on".`];
}

/** The models a run's side asked for, by who works on them. */
const askedFor = (run: BenchmarkRunRecord) =>
  Object.entries(run.models)
    .map(([who, model]) => `${model} (${who})`)
    .join(", ");

/** The runs whose row needs a reason, what else a side reported, and what a run's earlier starts came to. */
function happened(runs: readonly BenchmarkRunRecord[]): string[] {
  const lines = standing(runs).flatMap((run) => {
    const earlier = runs.filter((other) => runKey(other) === runKey(run) && other !== run);
    const before = `It was started ${earlier.length + 1} times. What came before cost ${spentText(earlier)}: ${[...new Set(earlier.map(noScoreText))].join(", ")}.`;
    const said = [...whyText(run), ...(run.ended?.notes ?? []), ...(earlier.length === 0 ? [] : [before])];
    return said.length === 0 ? [] : [`- ${run.task}, ${SIDE_TITLES[run.side]}: ${said.map(oneLine).join(" ")}`];
  });
  return lines.length === 0 ? [] : [`## What happened\n\n${lines.join("\n")}`];
}

/** Why a run without a score has none, in a few words. */
export function noScoreText(run: BenchmarkRunRecord): string {
  const problem = run.ended?.scoreProblem;
  return stoppedText(run) || `its work couldn't be scored${problem === undefined ? "" : ` (${oneLine(problem)})`}`;
}

/** Why a run has no score, or ended before it was finished. */
export function whyText(run: BenchmarkRunRecord): readonly string[] {
  const over = countedUsd(run) - run.capUsd;
  return [...endText(run), ...(over > 0.005 ? [`It went ${run.ended?.costKnown === true ? "" : "up to "}${usd(over)} over its ${usd(run.capUsd)} cap.`] : [])];
}

function endText({ side, ended }: BenchmarkRunRecord): readonly string[] {
  if (ended === undefined) return ["The command was cut off while it was at work."];
  const { ending, score, scoreProblem } = ended;
  const why: string[] = [];
  if (ending.kind === "ended early") why.push(`The ${side === "baseline" ? "session" : "Order"} ended early: ${ending.reason}`);
  if (ending.kind === "broke off") why.push(`The session broke off, which may not be its own doing: ${ending.reason}`);
  if (ending.kind === "not run") why.push(`It couldn't run, which isn't the side's doing: ${ending.reason}`);
  if (ending.kind === "refused by Claude") why.push(`Claude refused the work: ${ending.reason}`);
  if (scoreProblem !== undefined) why.push(`Its work couldn't be scored: ${scoreProblem}`);
  if (score?.hiddenTests.outcome === "not run") why.push(`Its hidden tests couldn't run: ${score.hiddenTests.reason}`);
  if (score?.existingTests.outcome === "not run") why.push(`The Test command couldn't run: ${score.existingTests.reason}`);
  return why;
}

function notStarted({ planned }: BenchmarkRecord, runs: readonly BenchmarkRunRecord[]): string[] {
  const missing = planned.filter(({ task, side }) => !runs.some((run) => run.task === task && run.side === side));
  return missing.length === 0 ? [] : [`## Not started\n\n${missing.map(({ task, side }) => `- ${task}, ${SIDE_TITLES[side]}`).join("\n")}`];
}

/** The runs that a later command would start again, or only score. */
function noScoreYet(runs: readonly BenchmarkRunRecord[]): string[] {
  const again = standing(runs).filter((run) => verdictOf(run).solved === undefined);
  if (again.length === 0) return [];
  return [`## No score yet\n\nNaming their tasks in \`run\` again goes on with these. A side starts again, from a fresh copy, unless its work only has to be scored.\n\n${again.map((run) => `- ${run.task}, ${SIDE_TITLES[run.side]}: ${noScoreText(run)}${awaitsScore(run) ? ". Scoring it again is free" : ""}`).join("\n")}`];
}

/** The factory's commit, the models and the cap: when runs differ, every one there was, with its runs. */
function ranOn(runs: readonly BenchmarkRunRecord[]): string {
  const each = (its: readonly BenchmarkRunRecord[], value: (run: BenchmarkRunRecord) => string) => {
    const values = [...new Set(its.map(value))];
    if (values.length < 2) return values.join("");
    const numbers = (which: string) => its.filter((run) => value(run) === which).map((run) => run.id.split("-")[0]);
    return values.map((which) => `${which} (${numbers(which).length === 1 ? "run" : "runs"} ${numbers(which).join(", ")})`).join(", ");
  };
  const sides = [...new Set(runs.map((run) => run.side))].map((side) => {
    const its = runs.filter((run) => run.side === side);
    const used = [...new Set(its.flatMap((run) => run.ended?.modelsUsed ?? []))].join(", ");
    return `- ${SIDE_TITLES[side]}: ${each(its, askedFor)}${used === "" ? "" : `. Claude Code reported using ${used}`}`;
  });
  return ["## What it ran on", [`- Factory commit: ${each(runs, (run) => run.factoryCommit) || "none ran"}`, ...sides, ...(runs.length === 0 ? [] : [`- Cap for each Benchmark run: ${each(runs, (run) => usd(run.capUsd))}`])].join("\n")].join("\n\n");
}

const READING_IT = [
  "## Reading it",
  [
    "- **One Benchmark run per task and side shows only big differences.** The same agent on the same task can end differently the next time, so don't read a small gap as a result.",
    "- Solved: every hidden test passes, the repo's own Test command still passes, and the side finished under its cap.",
    `- A Cost such as "$6.20 to $15.00" is a range: some of it is unknown, as an agent was cut off before it gave its Cost. The first amount is what was reported. The second is what counts against the stop: the most it may be, and never less than the Benchmark run's cap. When two sides' ranges overlap, their Costs don't say which side was cheaper.`,
    "- The score can't see a side that weakened an existing test, or changed what the Test command calls. Each task's page has the final diff, which never changes the score.",
    "- The factory's Order gets no human help: it starts with an empty Brain, and a script accepts each answer its agents recommend. It works on one Ticket at a time, but the Reviewers of one round work together, as they always do.",
    "- The factory without Reviewers is the same Order, but no Ticket gets a Role Reviewer or a Lens. Every other check stays on, so set beside the factory it shows what review is worth.",
    "- Time is how long the side worked, without making the copy, building the image or running the tests.",
  ].join("\n"),
].join("\n\n");

/** The most of a diff a page holds. */
const MAX_DIFF = 1_000_000;

/** One run's page: how its tests went, and its final diff. `diffFile`: where all of the diff is. */
export function runText(run: BenchmarkRunRecord, diff: string | undefined, diffFile: string): string {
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
      `- Cost: ${costText([run])}`,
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
