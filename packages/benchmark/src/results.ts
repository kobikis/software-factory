import { errorText } from "@software-factory/foreman";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { applyOnto, DiffProblem, git, writeDiff } from "./git.ts";
import type { Score } from "./scoring.ts";
import { solved } from "./scoring.ts";
import type { Ending, SideName, SideOutcome } from "./sides/side.ts";
import { putWhole, writeWhole, writeWholeSync } from "./write-whole.ts";

/** One Benchmark as `benchmark.json` keeps it: everything about it but its runs. */
export interface BenchmarkRecord {
  /** When it started, as `2026-01-31-0915` (UTC): its folder's name, and its results' in the Brain. */
  readonly id: string;
  /** Every run any of its commands asked for, in order. Those without a run record were never started. */
  readonly planned: readonly PlannedRun[];
  /** The most it may spend, over all its commands. */
  readonly stopUsd: number;
  /** The cap its latest command gave each Benchmark run. */
  readonly capUsd: number;
  /** Why its latest command stopped before all its runs, if it did. */
  readonly stopped?: string;
  /** Pretend agents worked on made-up tasks. */
  readonly pretend?: true;
}

export interface PlannedRun {
  readonly task: string;
  readonly side: SideName;
}

/**
 * One start of a Benchmark run (one side on one task, with any number of
 * agents' Runs in it), as `runs/<id>.json` keeps it. It is
 * written before the side starts, so a run that was cut off (Ctrl-C, a crash)
 * is there without `ended`. Starting it again makes another record, never
 * changes this one: what it spent stays spent.
 */
export interface BenchmarkRunRecord {
  /** Its place among the Benchmark's runs, its task and its side: `03-greet-by-name-baseline`. */
  readonly id: string;
  readonly task: string;
  readonly side: SideName;
  /** The most the whole Benchmark run may cost. */
  readonly capUsd: number;
  /** ISO-8601. */
  readonly startedAt: string;
  /** The commit of this repo that ran it. */
  readonly factoryCommit: string;
  /** The models the side asked for, by who works on them. */
  readonly models: Readonly<Record<string, string>>;
  /** The most it may have cost when the side last said (`SideRequest.spent`): what is known of a run that was cut off. */
  readonly mostUsd?: number;
  readonly ended?: RunEnd;
}

export interface RunEnd extends Omit<SideOutcome, "branch"> {
  /** How long the side worked: not the copy, the image or the tests. */
  readonly ms: number;
  /** The git tree of all the side's work, once its diff is kept: what that diff must give when the work is scored later. */
  readonly tree?: string;
  /** Undefined when nothing was scored, or its scoring failed (`scoreProblem`). */
  readonly score?: Score;
  readonly scoreProblem?: string;
}

/** A run as the report counts it. Undefined: there is no saying, so it counts neither for nor against the side. */
export interface Verdict {
  readonly solved?: boolean;
  /** Whether tests that passed on the starting commit now fail. */
  readonly brokeTests?: boolean;
}

/** Whether how a side ended leaves work to judge, solved or not. */
export function canBeScored({ kind }: Ending): boolean {
  return kind !== "not run" && kind !== "refused by Claude" && kind !== "broke off";
}

export function verdictOf({ ended }: Pick<BenchmarkRunRecord, "ended">): Verdict {
  if (ended === undefined || !canBeScored(ended.ending)) return {};
  const existing = ended.score?.existingTests.outcome;
  const brokeTests = existing === undefined || existing === "not run" ? {} : { brokeTests: existing === "failed" };
  if (ended.ending.kind !== "finished") return { solved: false, ...brokeTests };
  const isSolved = ended.score === undefined ? undefined : solved(ended.score);
  return { ...(isSolved !== undefined && { solved: isSolved }), ...brokeTests };
}

/** Whether the run's side is done and its work kept, and only its score is missing: getting that is free. */
export function awaitsScore(run: BenchmarkRunRecord): boolean {
  return run.ended?.ending.kind === "finished" && run.ended.tree !== undefined && verdictOf(run).solved === undefined;
}

/**
 * What a Benchmark run counts for against the stop: its reported Cost, or when some of
 * it is unknown (it was cut off, or an agent died before it reported), the
 * most it may be: never less than its whole cap.
 */
export function countedUsd({ capUsd, mostUsd, ended }: Pick<BenchmarkRunRecord, "capUsd" | "mostUsd" | "ended">): number {
  if (ended?.costKnown === true && Number.isFinite(ended.costUsd)) return ended.costUsd;
  return Math.max(capUsd, mostUsd || 0, ended?.costUsd || 0);
}

/** What Claude Code reported a run cost: all of it, or the least it may be when some is unknown. $0 for a run that was cut off with the command. */
export function reportedUsd({ ended }: Pick<BenchmarkRunRecord, "ended">): number {
  return ended?.costUsd || 0;
}

/** What all these runs count for together: every start of each, whatever came of it. */
export function spentUsd(runs: readonly BenchmarkRunRecord[]): number {
  return runs.reduce((sum, run) => sum + countedUsd(run), 0);
}

/** The run that stands for each task and side: its latest start. The earlier ones have no score, but what they cost is spent. */
export function standing(runs: readonly BenchmarkRunRecord[]): readonly BenchmarkRunRecord[] {
  return [...new Map(runs.map((run) => [runKey(run), run])).values()];
}

/** What tells a Benchmark's runs apart, however often each is started. */
export function runKey({ task, side }: PlannedRun): string {
  return `${task} ${side}`;
}

/** One Benchmark's files in the state folder, `benchmarks/<id>/`. What is here is right at every moment; the Brain's pages are made from it. */
export interface BenchmarkFiles {
  readonly folder: string;
  readonly benchmark: BenchmarkRecord;
  /** Every run started, oldest first. */
  readonly runs: readonly BenchmarkRunRecord[];
  /** Keeps a run as started. Resolves once it is on disk, so spend can't go unrecorded. */
  started(run: Omit<BenchmarkRunRecord, "id" | "mostUsd" | "ended">): Promise<BenchmarkRunRecord>;
  /** Keeps the most a run at work may have cost so far. On disk when it returns. */
  spent(id: string, mostUsd: number): void;
  ended(id: string, end: RunEnd): Promise<BenchmarkRunRecord>;
  /** Keeps the run's final diff: everything on `branch` since `commit`, binary files too, as `runs/<id>.diff`. Resolves with the branch's git tree. */
  keepDiff(id: string, work: { readonly clone: string; readonly commit: string; readonly branch: string }): Promise<string>;
  /** Puts a run's kept work on a branch of a fresh copy, exactly as its side left it, or says what is wrong with it. Rejects when something else is in the way. */
  restoreWork(run: BenchmarkRunRecord, copy: { readonly clone: string; readonly commit: string }): Promise<RestoredWork>;
  /** The kept diff's text, or undefined when the run left none. */
  diff(id: string): Promise<string | undefined>;
  /** A later command goes on with it: its runs join those planned, and its stop and cap are the Benchmark's now. */
  carryOn(plan: Pick<BenchmarkRecord, "planned" | "stopUsd" | "capUsd">): Promise<void>;
  stopped(why: string): Promise<void>;
}

export type RestoredWork = { readonly ok: true; readonly branch: string } | { readonly ok: false; readonly problem: string };

/** The branch a run's kept work is put on. */
const KEPT_WORK = "benchmark/kept-work";

/** Starts a new Benchmark's files. */
export async function newBenchmarkFiles(dataDir: string, now: Date, about: Omit<BenchmarkRecord, "id">): Promise<BenchmarkFiles> {
  const all = benchmarksFolder(dataDir);
  await mkdir(all, { recursive: true, mode: 0o700 });
  const at = now.toISOString().slice(0, 16).replace("T", "-").replace(":", "");
  for (let n = 1; ; n += 1) {
    const id = n === 1 ? at : `${at}-${n}`;
    try {
      await mkdir(join(all, id), { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    const files = benchmarkFiles(join(all, id), { ...about, id }, []);
    await files.save();
    return files;
  }
}

const benchmarksFolder = (dataDir: string) => join(dataDir, "benchmarks");

/**
 * The files of the Benchmark started last, with every run its commands
 * started, or undefined when there is none. Rejects when any of it can't be
 * read: a run left out would be money spent and not counted.
 */
export async function latestBenchmarkFiles(dataDir: string): Promise<BenchmarkFiles | undefined> {
  // By number: `…-0915-10` comes after `…-0915-9`.
  const ids = (await namesIn(benchmarksFolder(dataDir))).filter((name) => /^\d{4}-\d{2}-\d{2}-\d{4}(-\d+)?$/.test(name)).sort(new Intl.Collator("en", { numeric: true }).compare);
  for (const id of ids.reverse()) {
    const folder = join(benchmarksFolder(dataDir), id);
    const records = (await namesIn(join(folder, "runs"))).filter((name) => name.endsWith(".json"));
    // Cut off as it was made, before it could start anything.
    if (records.length === 0 && !(await namesIn(folder)).includes("benchmark.json")) continue;
    try {
      const benchmark = await readRecord(join(folder, "benchmark.json"), isBenchmark);
      const runs = await Promise.all(records.map((name) => readRecord(join(folder, "runs", name), isRun)));
      return benchmarkFiles(folder, benchmark, runs.sort((a, b) => numberOf(a) - numberOf(b)));
    } catch (error) {
      throw new Error(`Benchmark ${id} can't be read, so what it spent isn't known: ${errorText(error)}\nNothing was started. To leave it and start another with a stop of its own, use --new.`);
    }
  }
  return undefined;
}

async function namesIn(folder: string): Promise<readonly string[]> {
  return readdir(folder).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
}

async function readRecord<T>(path: string, is: (record: Partial<T>) => boolean): Promise<T> {
  let record: T | null;
  try {
    record = JSON.parse(await readFile(path, "utf8")) as T | null;
  } catch (error) {
    throw new Error(`${path}: ${errorText(error)}`);
  }
  if (record === null || !is(record)) throw new Error(`${path} isn't as it was written.`);
  return record;
}

/** Whether what its spending is counted from is there. */
const isBenchmark = ({ id, planned, stopUsd, capUsd }: Partial<BenchmarkRecord>) => typeof id === "string" && Array.isArray(planned) && Number.isFinite(stopUsd) && Number.isFinite(capUsd);
const isRun = ({ id, task, side, capUsd, ended }: Partial<BenchmarkRunRecord>) =>
  /^\d+-/.test(id ?? "") && typeof task === "string" && typeof side === "string" && Number.isFinite(capUsd) && (ended === undefined || typeof ended?.ending?.kind === "string");

/** A run's place among the Benchmark's, from its id. */
const numberOf = (run: Pick<BenchmarkRunRecord, "id">) => Number.parseInt(run.id, 10);

const treeOf = async (clone: string, commit: string) => (await git(clone, ["rev-parse", "--verify", `${commit}^{tree}`])).trim();

function benchmarkFiles(folder: string, about: BenchmarkRecord, earlier: readonly BenchmarkRunRecord[]): BenchmarkFiles & { save(): Promise<void> } {
  let benchmark = about;
  const runs = [...earlier];
  const file = (id: string, kind: "json" | "diff") => join(folder, "runs", `${id}.${kind}`);
  const text = (record: object) => `${JSON.stringify(record, null, 2)}\n`;
  const write = (path: string, record: object) => writeWhole(path, text(record));
  const save = () => write(join(folder, "benchmark.json"), benchmark);
  return {
    folder,
    runs,
    get benchmark() {
      return benchmark;
    },
    save,
    async started(run) {
      const record = { id: `${String(Math.max(0, ...runs.map(numberOf)) + 1).padStart(2, "0")}-${run.task}-${run.side}`, ...run };
      await write(file(record.id, "json"), record);
      runs.push(record);
      return record;
    },
    spent(id, mostUsd) {
      const at = runs.findIndex((run) => run.id === id);
      // Its end says what it cost, and may be on its way to the disk.
      if (runs[at]!.ended !== undefined) return;
      runs[at] = { ...runs[at]!, mostUsd };
      writeWholeSync(file(id, "json"), text(runs[at]));
    },
    async ended(id, end) {
      const at = runs.findIndex((run) => run.id === id);
      const record = { ...runs[at]!, ended: end };
      runs[at] = record;
      await write(file(id, "json"), record);
      return record;
    },
    async keepDiff(id, { clone, commit, branch }) {
      await writeDiff(clone, commit, `refs/heads/${branch}`, `${file(id, "diff")}.new`);
      await putWhole(file(id, "diff"));
      return treeOf(clone, `refs/heads/${branch}`);
    },
    async restoreWork({ id, ended }, { clone, commit }) {
      if (!(await namesIn(join(folder, "runs"))).includes(`${id}.diff`)) return { ok: false, problem: "its diff isn't there" };
      let made: string;
      try {
        made = await applyOnto(clone, commit, file(id, "diff"), "The side's work");
      } catch (error) {
        // Anything else, such as a full disk, says nothing about the diff, and a new start would be paid for.
        if (!(error instanceof DiffProblem)) throw error;
        return { ok: false, problem: `its diff doesn't apply to its starting commit: ${error.message}` };
      }
      // A diff that lost its end, or a task that starts from other files now, may apply all the same.
      if ((await treeOf(clone, made)) !== ended?.tree) return { ok: false, problem: "its diff doesn't give the work as its side left it" };
      await git(clone, ["update-ref", `refs/heads/${KEPT_WORK}`, made]);
      return { ok: true, branch: KEPT_WORK };
    },
    diff: (id) =>
      readFile(file(id, "diff"), "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      }),
    async carryOn({ planned, stopUsd, capUsd }) {
      const { stopped: _over, ...was } = benchmark;
      const known = new Set(was.planned.map(runKey));
      benchmark = { ...was, planned: [...was.planned, ...planned.filter((run) => !known.has(runKey(run)))], stopUsd, capUsd };
      await save();
    },
    async stopped(why) {
      benchmark = { ...benchmark, stopped: why };
      await save();
    },
  };
}
