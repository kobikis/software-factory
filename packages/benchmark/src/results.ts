import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { git } from "./git.ts";
import type { Score } from "./scoring.ts";
import { solved } from "./scoring.ts";
import type { SideName, SideOutcome } from "./sides/side.ts";
import { writeWhole } from "./write-whole.ts";

/** One Benchmark as `benchmark.json` keeps it: everything about it but its runs. */
export interface BenchmarkRecord {
  /** When it started, as `2026-01-31-0915` (UTC): its folder's name, and its results' in the Brain. */
  readonly id: string;
  /** Every run asked for, in order. Those without a run record were never started. */
  readonly planned: readonly { readonly task: string; readonly side: SideName }[];
  /** Why it stopped before all of them, if it did. */
  readonly stopped?: string;
  /** Pretend agents worked on made-up tasks. */
  readonly pretend?: true;
}

/**
 * One start of one side on one task, as `runs/<id>.json` keeps it. It is
 * written before the side starts, so a run that was cut off (Ctrl-C, a crash)
 * is there without `ended`. Starting it again makes another record, never
 * changes this one: what it spent stays spent.
 */
export interface RunRecord {
  /** Its place among the Benchmark's runs, its task and its side: `03-greet-by-name-baseline`. */
  readonly id: string;
  readonly task: string;
  readonly side: SideName;
  readonly capUsd: number;
  /** ISO-8601. */
  readonly startedAt: string;
  /** The commit of this repo that ran it. */
  readonly factoryCommit: string;
  /** The models the side asked for, by who works on them. */
  readonly models: Readonly<Record<string, string>>;
  readonly ended?: RunEnd;
}

export interface RunEnd extends Omit<SideOutcome, "branch"> {
  /** How long the side worked: not the copy, the image or the tests. */
  readonly ms: number;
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

export function verdictOf({ ended }: Pick<RunRecord, "ended">): Verdict {
  if (ended === undefined || ended.ending.kind === "not run" || ended.ending.kind === "refused by Claude") return {};
  const existing = ended.score?.existingTests.outcome;
  const brokeTests = existing === undefined || existing === "not run" ? {} : { brokeTests: existing === "failed" };
  if (ended.ending.kind !== "finished") return { solved: false, ...brokeTests };
  const isSolved = ended.score === undefined ? undefined : solved(ended.score);
  return { ...(isSolved !== undefined && { solved: isSolved }), ...brokeTests };
}

/** What a run counts for against any stop on spending: its reported Cost, or its whole cap when some of it went unreported. */
export function countedUsd({ capUsd, ended }: Pick<RunRecord, "capUsd" | "ended">): number {
  if (ended === undefined) return capUsd;
  return ended.costKnown ? ended.costUsd : Math.max(ended.costUsd, capUsd);
}

/** One Benchmark's files in the state folder, `benchmarks/<id>/`. What is here is right at every moment; the Brain's pages are made from it. */
export interface BenchmarkFiles {
  readonly folder: string;
  readonly benchmark: BenchmarkRecord;
  /** Every run started, oldest first. */
  readonly runs: readonly RunRecord[];
  /** Keeps a run as started. Resolves once it is on disk, so spend can't go unrecorded. */
  started(run: Omit<RunRecord, "id" | "ended">): Promise<RunRecord>;
  ended(id: string, end: RunEnd): Promise<RunRecord>;
  /** Keeps the run's final diff: everything on `branch` since `commit`, binary files too, as `runs/<id>.diff`. */
  keepDiff(id: string, work: { readonly clone: string; readonly commit: string; readonly branch: string }): Promise<void>;
  /** The kept diff's text, or undefined when the run left none. */
  diff(id: string): Promise<string | undefined>;
  stopped(why: string): Promise<void>;
}

/** Starts a new Benchmark's files. */
export async function newBenchmarkFiles(dataDir: string, now: Date, about: Omit<BenchmarkRecord, "id">): Promise<BenchmarkFiles> {
  const all = join(dataDir, "benchmarks");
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

function benchmarkFiles(folder: string, about: BenchmarkRecord, earlier: readonly RunRecord[]): BenchmarkFiles & { save(): Promise<void> } {
  let benchmark = about;
  const runs = [...earlier];
  const file = (id: string, kind: "json" | "diff") => join(folder, "runs", `${id}.${kind}`);
  const write = (path: string, record: object) => writeWhole(path, `${JSON.stringify(record, null, 2)}\n`);
  const save = () => write(join(folder, "benchmark.json"), benchmark);
  return {
    folder,
    runs,
    get benchmark() {
      return benchmark;
    },
    save,
    async started(run) {
      const record = { id: `${String(runs.length + 1).padStart(2, "0")}-${run.task}-${run.side}`, ...run };
      await write(file(record.id, "json"), record);
      runs.push(record);
      return record;
    },
    async ended(id, end) {
      const at = runs.findIndex((run) => run.id === id);
      const record = { ...runs[at]!, ended: end };
      runs[at] = record;
      await write(file(id, "json"), record);
      return record;
    },
    async keepDiff(id, { clone, commit, branch }) {
      await git(clone, ["diff", "--binary", "--no-color", "--no-ext-diff", "--no-textconv", `--output=${file(id, "diff")}`, commit, `refs/heads/${branch}`]);
    },
    diff: (id) =>
      readFile(file(id, "diff"), "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      }),
    async stopped(why) {
      benchmark = { ...benchmark, stopped: why };
      await save();
    },
  };
}
