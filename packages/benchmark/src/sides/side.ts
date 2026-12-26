import type { TaskCopy } from "../task-copy.ts";
import type { BenchmarkTask } from "../task.ts";

/** The sides a Benchmark has, by the name the owner types, with each one's name in the report. */
export const SIDE_TITLES = { baseline: "Baseline", factory: "Factory", "factory-without-reviewers": "Factory without Reviewers" } as const;
export type SideName = keyof typeof SIDE_TITLES;

/** What a side gets for one Benchmark run. Nothing in it tells of the hidden tests or the real change. */
export interface SideRequest {
  readonly task: Pick<BenchmarkTask, "id" | "request">;
  /** Made afresh for this run. All the side does is in `copy.clone`. */
  readonly copy: TaskCopy;
  /** The sandbox image, the same for every side of a task. */
  readonly image: string;
  /** The most the Benchmark run may cost, whatever Runs it takes, in Claude Code's estimated dollars. */
  readonly capUsd: number;
  /**
   * Call it each time this changes: the most the run may have cost so far,
   * which is its reported Cost plus the whole budget of every agent at work,
   * since a turn that is cut off reports nothing. It is on disk when the call
   * returns. If the command dies, the run counts for this or its cap,
   * whichever is more.
   */
  readonly spent: (mostUsd: number) => void;
}

/**
 * How a side's work on a task ended. Only `finished` work can be solved.
 * - `stopped at its cap`, `ended early`: not solved, whatever the tests say.
 * - `broke off`: the Baseline's one session was cut off (an API error, a dropped connection, a kill), which
 *   may not be its doing. The factory would try such a Ticket again by itself, so there is no score, and a later
 *   command starts the run again. The third time it is `ended early`.
 * - `not run`: not the side's doing (Docker, the sandbox, its image), so no score.
 * - `refused by Claude`: the account's credit, credential or plan limit. No score, and the Benchmark stops.
 */
export type Ending =
  | { readonly kind: "finished" }
  | { readonly kind: "stopped at its cap" }
  | { readonly kind: "ended early"; readonly reason: string }
  | { readonly kind: "broke off"; readonly reason: string }
  | { readonly kind: "not run"; readonly reason: string }
  | { readonly kind: "refused by Claude"; readonly reason: string };

export interface SideOutcome {
  readonly ending: Ending;
  /** The branch in `copy.clone` that holds all its work, committed. None: it left nothing to score. */
  readonly branch?: string;
  /** What Claude Code reported, however the run ended. */
  readonly costUsd: number;
  /** False when some of the run was cut off before it reported its Cost: it may have spent more, up to its cap. */
  readonly costKnown: boolean;
  /** Every model that worked, as Claude Code reported them. */
  readonly modelsUsed: readonly string[];
  /** Anything else the report should say of this run, a sentence each. */
  readonly notes?: readonly string[];
}

/** One way of working on a task. The runner of the Benchmark makes the copy, times the run, scores it and keeps it. */
export interface Side {
  readonly name: SideName;
  /** The models it asks for, by who works on them: known before it starts, for the plan and the report. */
  readonly models: Readonly<Record<string, string>>;
  /** Its agents, when it has several: those at work as it reaches its cap go on costing, so the plan says by how much it can go over. */
  readonly agents?: {
    /** What one Run may cost, whatever the cap. */
    readonly runBudgetUsd: number;
    /** The most that work at once. */
    readonly atOnce: number;
  };
  /** Works on the task to its end. It takes down all it started before it resolves; scoring comes after. */
  run(request: SideRequest): Promise<SideOutcome>;
}
