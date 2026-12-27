import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { CLONE_LOCKS } from "@software-factory/agent-runner-sandcastle";
import { GitBrainStore } from "@software-factory/brain-git";
import {
  createForeman,
  LENSES,
  FileStateStore,
  NO_CODING_HOURS,
  plural,
  systemClock,
  TICKET_ROLES,
  usd,
  type BrainStore,
  type Clock,
  type Cost,
  type EvidenceStore,
  type Foreman,
  type ForemanCommand,
  type ForemanPorts,
  type OrderView,
  type SupervisorModel,
  type Timer,
} from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { GitRepo, LocalRepoDocs } from "@software-factory/repo-git";
import { FileTracker } from "@software-factory/tracker-file";
import type { BrainServer } from "../brain-server.ts";
import type { FactorySettings } from "../factory-settings.ts";
import { hasCommit } from "../git.ts";
import { durationText } from "../report.ts";
import type { TaskCopies } from "../task-copy.ts";
import { orderLeash, type OrderLeash, type OrderRunner } from "./order-leash.ts";
import { scriptedOwner } from "./scripted-owner.ts";
import type { Ending, Side, SideName, SideOutcome, SideRequest } from "./side.ts";

export interface FactoryOptions {
  readonly runner: OrderRunner;
  readonly supervisor: SupervisorModel;
  /** The copies as Local repos: no GitHub adapter is behind them. */
  readonly copies: Pick<TaskCopies, "localRepos" | "repoHost">;
  readonly evidence: EvidenceStore;
  /** Where its agents' Brain is reached. */
  readonly brain: Pick<BrainServer, "serve">;
  /** The owner's, so an Order works as it would for them. */
  readonly settings: Omit<FactorySettings, "from">;
  /** The Benchmark's own state folder. Each Order's own is in it, at `orders/<task>-<side>/`. */
  readonly dataDir: string;
  /** The factory without Reviewers: the same Order, in which no Ticket gets a Role Reviewer or a Lens. */
  readonly withoutReviewers?: true;
  /** Default: the system's. */
  readonly clock?: Clock;
  /** The longest an Order may take: a last resort, since a silent Run is stopped by the Foreman and an idle Order ends here. Default: MAX_ORDER_MS. */
  readonly maxOrderMs?: number;
  /** How long the Order's last sandboxes may take to stop. Default: MAX_STOP_MS. */
  readonly maxStopMs?: number;
}

const MAX_ORDER_MS = 8 * 60 * 60_000;
const MAX_STOP_MS = 5 * 60_000;

/**
 * The factory: a normal Order from grilling to its merge Gate, on a Foreman
 * of its own with a script for its owner. Nothing is merged, so no Retro runs.
 * With `withoutReviewers` it is a side of its own, to show what review is worth.
 */
export function factory(options: FactoryOptions): Side {
  const name = options.withoutReviewers === true ? "factory-without-reviewers" : "factory";
  const { supervisor, reviewer, ...models } = options.settings.models;
  return {
    name,
    models: { ...models, ...(options.withoutReviewers !== true && { reviewer }), ...(options.settings.supervisor.enabled !== false && { supervisor }) },
    // One Ticket is worked on at a time, and all its Reviewers at once: at most one for each Role and Lens.
    agents: { runBudgetUsd: options.settings.runBudgetUsd, atOnce: options.withoutReviewers === true ? 1 : TICKET_ROLES.length + LENSES.length },
    run: (request) => runOrder(name, options, request),
  };
}

async function runOrder(name: SideName, options: FactoryOptions, { task, copy, image, capUsd, spent }: SideRequest): Promise<SideOutcome> {
  const clock = options.clock ?? systemClock;
  // Emptied first, so nothing of an earlier Order is in its Brain, tracker or state. Kept after, to look into.
  const folder = join(options.dataDir, "orders", `${task.id}-${name}`);
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const brainStore = new GitBrainStore({ path: join(folder, "brain") });

  const news = newsOf();
  const runBudgetUsd = Math.min(options.settings.runBudgetUsd, capUsd);
  const leash = orderLeash({ runner: options.runner, supervisor: options.supervisor, clock, runBudgetUsd, capUsd, spent }, news.tell);
  const foreman = createForeman(orderPorts(options, leash, brainStore, folder), {
    settings: {
      models: options.settings.models,
      supervisor: options.settings.supervisor,
      runBudgetUsd,
      orderCapUsd: capUsd,
      // Its spend starts at nothing and is only this Order's: the cap is what stops it.
      monthlyCeilingUsd: Number.MAX_SAFE_INTEGER,
      maxConcurrentRuns: 1,
      codingHours: NO_CODING_HOURS,
      newRunsPaused: false,
    },
    ...(options.withoutReviewers === true && { withoutReviewers: true }),
    // The image every side of the task gets, whatever the Foreman would build.
    sandboxImage: image,
    // The merge Gate never merges, and an Order at rest must look so.
    reconcileEveryMs: 0,
    supervisor: { assessEveryMs: options.settings.assessEveryMs },
  });
  let proposals = 0;
  const unsubscribe = foreman.subscribe((event) => {
    if (event.type === "InboxItemOpened" && event.item.kind === "BrainChange") proposals += 1;
    news.tell();
  });
  // The system clock's timers don't keep the process alive, and a retry may be all there is to wait for.
  const awake = setInterval(() => {}, 60_000);
  const maxStopMs = options.maxStopMs ?? MAX_STOP_MS;
  let ending: Ending;
  let stopped = true;
  let orderId: string | undefined;
  try {
    options.brain.serve({ search: (query, found) => foreman.search(query, found), readPage: (path) => brainStore.read(path) });
    const maxOrderMs = options.maxOrderMs ?? MAX_ORDER_MS;
    const work = async (): Promise<Ending> => {
      await foreman.ready();
      const started = await foreman.execute({ type: "StartOrder", request: task.request, targetRepos: [copy.targetRepo] });
      if (!started.ok) return { kind: "not run", reason: `The Order couldn't start: ${started.error}` };
      orderId = started.orderId;
      return follow(foreman, leash, news, started.orderId, capUsd);
    };
    ending = (await within(clock, maxOrderMs, work())) ?? { kind: "ended early", reason: `it was still at work after ${durationText(maxOrderMs)}, the longest an Order may take` };
  } finally {
    news.end();
    await leash.letGo();
    // What the Foreman was in the middle of may still have started a Run, which is stopped as it starts.
    const end = async () => {
      await settled(foreman);
      await leash.gone();
      // The last assessments' Cost.
      await settled(foreman);
      return true;
    };
    stopped = (await within(systemClock, maxStopMs, end())) === true;
    // Its Readiness check's sandbox works in the same clone and spends nothing, so one that is slow to end says nothing of the Cost.
    await within(systemClock, maxStopMs, leash.checksOver());
    options.brain.serve(undefined);
    unsubscribe();
    clearInterval(awake);
  }

  const order = foreman.orders().find((candidate) => candidate.id === orderId);
  const branch = order?.integrationBranch;
  const reportedUsd = order?.cost.total.estimatedUsd ?? 0;
  return {
    ending,
    ...(branch !== undefined && (await hasCommit(copy.clone, `refs/heads/${branch}`)) && { branch }),
    costUsd: reportedUsd,
    costKnown: stopped && leash.unreported === 0,
    modelsUsed: [...leash.modelsUsed].sort(),
    notes: [
      ...(order === undefined ? [] : costByWork(order)),
      ...cutShortText(leash.unreported, reportedUsd, runBudgetUsd),
      ...(proposals > 0 ? [`${plural(proposals, "Brain change")} ${proposals === 1 ? "was" : "were"} proposed and turned down.`] : []),
      ...(stopped ? [] : [`Its last agents hadn't stopped after ${durationText(maxStopMs)} and may have gone on spending. Look for their sandboxes with docker ps.`]),
    ],
  };
}

/** Answers what waits on the owner until the run is over: at the merge Gate, on something no rule goes on from, or with nothing left to wait for. */
async function follow(foreman: Foreman, leash: OrderLeash, news: News, orderId: string, capUsd: number): Promise<Ending> {
  const answered = new Map<string, number>();
  /** A command the Foreman refused: it may have been out of date, so it is only wrong if it is still the answer. */
  let refused: { readonly command: string; readonly error: string } | undefined;
  while (!news.ended) {
    const { count } = news;
    const next = news.next();
    await settled(foreman);
    const order = foreman.orders().find((candidate) => candidate.id === orderId)!;
    const move = scriptedOwner({ order, inbox: foreman.inbox(), capUsd, atCap: leash.atCap, answered, failures: leash.failures });
    if (move === undefined) {
      // Whatever happened since the Foreman settled is looked at first.
      if (news.count === count && !leash.pending && !order.runs.some((run) => run.status === "Running")) return atRest(order, leash);
      await next;
      continue;
    }
    if ("ending" in move) return move.ending;
    const command = JSON.stringify(move.command);
    if (refused?.command === command) return { kind: "ended early", reason: `the Foreman refused the scripted owner's answer: ${refused.error}` };
    const asking = askedBy(move.command, order, foreman);
    const result = await foreman.execute(move.command);
    refused = result.ok ? undefined : { command, error: result.error };
    if (result.ok && asking !== undefined) answered.set(asking, (answered.get(asking) ?? 0) + 1);
  }
  return { kind: "ended early", reason: "it was stopped" };
}

/** The Order stopped with nothing for its owner to do, which a Foreman says only in the conversation. */
function atRest(order: OrderView, { startProblem }: OrderLeash): Ending {
  if (startProblem !== undefined) return { kind: "not run", reason: `A Run couldn't start: ${startProblem}` };
  const last = order.conversation.findLast((message) => message.author === "Factory")?.text;
  return { kind: "ended early", reason: `it stopped in ${order.phase} with nothing waiting on the owner${last === undefined ? "" : `. The factory's last words: ${last}`}` };
}

/** What counts for the turns no one knows the Cost of, beside what was reported. */
function cutShortText(turns: number, reportedUsd: number, runBudgetUsd: number): string[] {
  if (turns === 0) return [];
  const [counts, those] = [turns * runBudgetUsd, turns === 1 ? "that turn" : "those turns"];
  return [
    `${plural(turns, "turn")} ${turns === 1 ? "was" : "were"} cut short, by the Supervisor or by a stop, before giving a Cost. ${usd(reportedUsd + counts)} counts for this Benchmark run: ${usd(reportedUsd)} that was reported, and ${usd(counts)} for ${those}, the whole ${usd(runBudgetUsd)} budget of a Run${turns === 1 ? "" : " for each"}.`,
  ];
}

/** What each step of the factory cost: what a Benchmark is there to weigh. */
function costByWork({ runs }: OrderView): string[] {
  const costs = new Map<string, number>();
  const add = (what: string, cost: Cost | undefined) => cost !== undefined && costs.set(what, (costs.get(what) ?? 0) + cost.estimatedUsd);
  for (const run of runs) {
    add(run.lens !== undefined ? "Lenses" : run.reviewer === true ? "Reviewers" : run.ticketId !== undefined ? "Implementers" : run.role === "pm" ? "PM" : run.role === "verifier" ? "Verifier" : run.role, run.cost);
    add("Supervisor", run.supervision?.cost);
  }
  return costs.size === 0 ? [] : [`Its Cost: ${[...costs].map(([what, cost]) => `${what} ${usd(cost)}`).join(", ")}.`];
}

/** The Run whose question the command answers. */
function askedBy(command: ForemanCommand, order: OrderView, foreman: Foreman): string | undefined {
  if (command.type === "Answer") return order.runs.findLast((run) => run.status === "WaitingOnOwner" && run.ticketId === undefined)?.id;
  const item = command.type === "AnswerQuestion" ? foreman.inbox().find(({ id }) => id === command.itemId) : undefined;
  return item !== undefined && "runId" in item ? item.runId : undefined;
}

/** Resolves once the Foreman has done all it was asked so far. Cancelling a restart no one asked for is the command that changes nothing. */
async function settled(foreman: Foreman): Promise<void> {
  await foreman.execute({ type: "CancelDrain", from: "cli" });
}

/**
 * Everything a Foreman needs, none of it the live factory's: its own state,
 * tracker and Brain, and in memory, empty and reaching nothing, whatever an
 * Order here never has (secrets, connections, Skills to add, its own images).
 */
function orderPorts({ copies, evidence }: FactoryOptions, leash: OrderLeash, brainStore: BrainStore, folder: string): ForemanPorts {
  const { localRepos, repoHost } = copies;
  const repoDir = (targetRepo: string) => localRepos.clone(targetRepo);
  const tracker = new FileTracker({ dir: join(folder, "tracker") });
  return {
    ...createFakePorts(),
    ...leash.ports,
    tracker,
    repo: new GitRepo({ repoDir, locks: CLONE_LOCKS }),
    repoHost,
    localRepos,
    repoDocs: new LocalRepoDocs({ repoDir, localRepos }),
    brainStore,
    evidenceStore: evidence,
    stateStore: new FileStateStore({ path: join(folder, "foreman.json") }),
  };
}

/** Wakes whoever waits once something happened. */
interface News {
  /** How much happened so far. */
  readonly count: number;
  /** Set once the run is over: no one should wait or answer any more. */
  readonly ended: boolean;
  /** The next thing that happens. */
  next(): Promise<void>;
  tell(): void;
  end(): void;
}

function newsOf(): News {
  let count = 0;
  let ended = false;
  let wake = () => {};
  const waiting = () => new Promise<void>((resolve) => (wake = resolve));
  let next = waiting();
  const tell = () => {
    count += 1;
    wake();
    next = waiting();
  };
  return {
    get count() {
      return count;
    },
    get ended() {
      return ended;
    },
    next: () => next,
    tell,
    end() {
      ended = true;
      tell();
    },
  };
}

/** What `promise` gives, or undefined once `ms` have passed without it. */
async function within<T>(clock: Clock, ms: number, promise: Promise<T>): Promise<T | undefined> {
  let timer: Timer | undefined;
  const late = new Promise<undefined>((resolve) => (timer = clock.setTimer(ms, () => resolve(undefined))));
  try {
    return await Promise.race([promise, late]);
  } finally {
    timer?.cancel();
    // It may still fail, with no one listening.
    promise.catch(() => {});
  }
}
