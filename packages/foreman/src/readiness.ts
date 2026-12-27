import { READINESS_BRANCH_PREFIX, readinessBranch } from "./branches.ts";
import type { CommandResult, ResolveInboxItem } from "./commands.ts";
import type { ForemanContext } from "./context.ts";
import { readTestCommand } from "./finish-checks.ts";
import type { ReadinessFailedItem } from "./inbox.ts";
import { MAX_CHECK_OUTPUT } from "./local-tests.ts";
import type { OrderView } from "./orders.ts";
import type { FinishCheckRequest, ForemanPorts, TestRunResult } from "./ports/index.ts";
import { targetReposFixed } from "./proposed-repo.ts";
import { readinessFailedTitle, readyToBuild, repoReadiness, type RepoReadiness } from "./readiness-view.ts";
import { MAX_SANDBOX_FAILURES, SANDBOX_RETRY_BACKOFF_MS } from "./sandbox-failures.ts";
import { redactCredentials } from "./secret-shapes.ts";
import { errorText } from "./text.ts";

/** How many times a repo's tests may fail before the owner is asked: one flaky test doesn't stop an Order. */
export const READINESS_TRIES = 2;

/** The most of why a check couldn't run that its Inbox item keeps: its start. */
const MAX_ERROR = 1000;

export interface ReadinessDeps extends ForemanContext {
  readonly ports: Pick<ForemanPorts, "agentRunner" | "repo" | "repoHost">;
  /** The image the repo's Runs use, looked at just before: or why it isn't there yet, or why there is none. */
  testImage(targetRepo: string): Promise<{ readonly image: string } | { readonly wait: string } | { readonly unavailable: string }>;
  /** Runs `task` in the Foreman's turn once the repo's image is there. */
  whenImageReady(targetRepo: string, task: () => Promise<void>): void;
  /** Runs `task` in the Foreman's turn after `delayMs`. */
  later(delayMs: number, task: () => Promise<void>): void;
  /** Dispatches the Tickets that waited for a check. */
  reconcile(): Promise<void>;
}

/** One of an Order's Target Repos to check. */
interface Check {
  readonly orderId: string;
  readonly targetRepo: string;
}

/** A check whose sandbox is at work, and what it tests. */
interface RunningCheck extends Check {
  readonly test: FinishCheckRequest;
  readonly commit: string;
  readonly image: string;
}

/** What a check that failed for good, or couldn't run, tells the owner besides the repo. */
type Failure = Pick<ReadinessFailedItem, "problem" | "notRun" | "command" | "commit" | "error" | "output">;

/**
 * The Readiness check (spec #290): before an Order builds on a Target Repo,
 * code shows that the repo still works, with no agent and no tokens. It starts
 * when the Order goes on to grilling, whatever holds the Order's Runs (Coding
 * Hours, a pause, a cap), and runs beside it: the repo's image is there, and
 * its Run Recipe's Test command passes on its default branch, run as a Local
 * repo's `local tests` are. Only Building waits for it (`mayBuild`).
 *
 * Tests that fail run once more, on the default branch as it is then. A check
 * that couldn't run (a sandbox that didn't start, a host that can't be
 * reached) isn't the repo's failure: it is tried again after a backoff, up to
 * MAX_SANDBOX_FAILURES times in a row. After either, one Inbox item asks the
 * owner: Check again, or Go on anyway for this Order alone. An image that is
 * still building, or failed and has an item of its own, is waited for.
 *
 * One check at a time has a sandbox, in the whole factory: the others queue.
 * An abandoned Order's queued checks are dropped. One at work isn't stopped
 * midway: it keeps the sandbox until it ends, and its result is ignored.
 *
 * Where each check stands is on its Order, so in the checkpoint; the queue,
 * the sandbox and the tries are in memory, and `recover` starts an unfinished
 * check afresh after a restart.
 */
export function createReadiness(deps: ReadinessDeps) {
  const { ports } = deps;
  /** Checks waiting for the one sandbox, first come first served. */
  const queue: Check[] = [];
  /** The check whose sandbox is at work. */
  let running: RunningCheck | undefined;
  /**
   * Every check this process has in hand (queued, at work, waiting for an image or a backoff), by Order and repo, and how
   * it went so far: its tests' failures, and how often in a row it couldn't run.
   */
  const tries = new Map<string, { readonly failed: number; readonly notRun: number }>();

  const keyOf = ({ orderId, targetRepo }: Check) => `${orderId} ${targetRepo}`;
  const triesOf = (check: Check) => tries.get(keyOf(check)) ?? { failed: 0, notRun: 0 };

  /** The check's repo still waits for it: its Order may have been abandoned, or deleted, meanwhile. */
  function wanted({ orderId, targetRepo }: Check): boolean {
    const order = deps.order(orderId) as OrderView | undefined;
    return order !== undefined && order.phase !== "Abandoned" && order.phase !== "Closed" && repoReadiness(order, targetRepo)?.state === "checking";
  }

  /** Keeps how the check's repo stands on its Order. A repo keeps its number of runs, and its place among the Order's repos. */
  function set({ orderId, targetRepo }: Check, change: Partial<RepoReadiness> & Pick<RepoReadiness, "state">): OrderView {
    const order = deps.order(orderId);
    const readiness = order.readiness ?? [];
    const next = { targetRepo, runs: repoReadiness(order, targetRepo)?.runs ?? 0, ...change } as RepoReadiness;
    const known = readiness.some((candidate) => candidate.targetRepo === targetRepo);
    return deps.save({ ...order, readiness: known ? readiness.map((candidate) => (candidate.targetRepo === targetRepo ? next : candidate)) : [...readiness, next] });
  }

  async function say(order: OrderView, text: string, from?: ResolveInboxItem["from"]): Promise<void> {
    await deps.post(order, { author: "Factory", text, ...(from !== undefined && { from }) });
  }

  async function begin(check: Check): Promise<void> {
    tries.set(keyOf(check), { failed: 0, notRun: 0 });
    await say(set(check, { state: "checking" }), `Checking in the background that ${check.targetRepo} is ready to build on. Building waits for it.`);
    await enqueue(check);
  }

  async function enqueue(check: Check): Promise<void> {
    queue.push(check);
    await next();
  }

  /** Gives the sandbox to the next check that can use it. */
  async function next(): Promise<void> {
    while (running === undefined) {
      const check = queue.shift();
      if (check === undefined) return;
      if (wanted(check)) await run(check);
      else tries.delete(keyOf(check));
    }
  }

  /** Everything is read afresh each time: the image, the default branch's commit and the Test command. */
  async function run(check: Check): Promise<void> {
    const { orderId, targetRepo } = check;
    const chosen = await deps.testImage(targetRepo);
    if ("wait" in chosen) {
      deps.whenImageReady(targetRepo, () => enqueue(check));
      return;
    }
    if ("unavailable" in chosen) return notRun(check, "there is no sandbox image for it", chosen.unavailable);
    let commit: string;
    try {
      commit = await ports.repo.defaultBranchTip(targetRepo);
    } catch (error) {
      return notRun(check, "its default branch couldn't be fetched", errorText(error));
    }
    const { request: test, unreadable } = await readTestCommand(ports.repoHost, targetRepo);
    if (unreadable !== undefined) return notRun(check, "its Run Recipe couldn't be read", unreadable, { commit });
    if (test === undefined) return passed(check, commit, chosen.image, "skipped", `${targetRepo}'s Readiness check skipped its tests: its Run Recipe has no Test section.`);
    const runs = repoReadiness(deps.order(orderId), targetRepo)!.runs + 1;
    set(check, { state: "checking", runs });
    const started: RunningCheck = { ...check, test, commit, image: chosen.image };
    running = started;
    try {
      await ports.agentRunner.runTests(
        { orderId, targetRepo, branch: commit, testBranch: readinessBranch(orderId, runs), test, image: chosen.image },
        (result) => deps.serially(() => ended(started, result)),
      );
    } catch (error) {
      running = undefined;
      await notRun(check, "the sandbox couldn't start", errorText(error), { command: test.command, commit });
    }
  }

  async function ended(check: RunningCheck, result: TestRunResult): Promise<void> {
    running = undefined;
    if (wanted(check)) await tested(check, result);
    else tries.delete(keyOf(check));
    await next();
  }

  /** The tests ran, or their sandbox couldn't run them. */
  async function tested(check: RunningCheck, result: TestRunResult): Promise<void> {
    const { targetRepo, test, commit, image } = check;
    const ran = { command: test.command, commit };
    if (result.error !== undefined || result.sandbox === true) {
      return notRun(check, result.sandbox === true ? "the sandbox couldn't start" : "the sandbox couldn't run its tests", result.error ?? "no reason given.", ran);
    }
    if (result.outcome === "passed") return passed(check, commit, image, "passed", `${targetRepo} is ready to build on: its tests (\`${test.command}\`) pass.`);
    const failed = triesOf(check).failed + 1;
    tries.set(keyOf(check), { failed, notRun: 0 });
    if (failed < READINESS_TRIES) {
      queue.push(check);
      return;
    }
    // Redacted before it is cut, so no credential's end is left at the start of what is kept.
    const output = redactCredentials(result.output ?? "").slice(-MAX_CHECK_OUTPUT);
    await askOwner(check, { problem: result.timedOut === true ? "its tests ran past their time limit" : "its tests fail", ...ran, ...(output !== "" && { output }) });
  }

  /** It couldn't be checked, which isn't the repo's doing: tried again after a backoff, until its limit. */
  async function notRun(check: Check, problem: string, error: string, ran: Pick<Failure, "command" | "commit"> = {}): Promise<void> {
    const before = triesOf(check);
    const times = before.notRun + 1;
    if (times >= MAX_SANDBOX_FAILURES) return askOwner(check, { problem, notRun: true, error: redactCredentials(error).slice(0, MAX_ERROR), ...ran });
    tries.set(keyOf(check), { ...before, notRun: times });
    deps.later(SANDBOX_RETRY_BACKOFF_MS, () => enqueue(check));
  }

  async function passed(check: Check, commit: string, image: string, tests: "passed" | "skipped", text: string): Promise<void> {
    tries.delete(keyOf(check));
    await say(set(check, { state: "passed", commit, image, at: deps.now(), tests }), text);
    await build(check);
  }

  async function askOwner(check: Check, failure: Failure): Promise<void> {
    const { orderId, targetRepo } = check;
    tries.delete(keyOf(check));
    const title = readinessFailedTitle({ targetRepo, ...failure });
    await say(set(check, { state: "failed" }), `${title}. Building waits for you in the Inbox.`);
    await deps.openInboxItem({ kind: "ReadinessFailed", title, orderId, targetRepo, part: "tests", ...failure });
  }

  /** An Order in Building may have Tickets that waited for this. */
  async function build({ orderId }: Check): Promise<void> {
    if (deps.order(orderId).phase === "Building") await deps.reconcile();
  }

  /** The Order goes on to grilling: each of its Target Repos that wasn't checked for it yet is, in the background. */
  async function start(orderId: string): Promise<void> {
    for (const targetRepo of deps.order(orderId).targetRepos) {
      if (repoReadiness(deps.order(orderId), targetRepo) === undefined) await begin({ orderId, targetRepo });
    }
  }

  return {
    start,

    /**
     * First thing after a restart, once the sandboxes a killed factory left
     * are stopped: the throwaway branches its checks worked on go, in the
     * clone of every repo it was still checking, for an abandoned Order too.
     * One that can't be removed is only logged: no check uses its name again.
     */
    async removeLeftovers(orders: readonly OrderView[]): Promise<void> {
      const cutOff = orders.flatMap((order) => order.readiness ?? []).filter(({ state, runs }) => state === "checking" && runs > 0);
      for (const targetRepo of new Set(cutOff.map((readiness) => readiness.targetRepo))) {
        try {
          const { failed } = await ports.repo.deleteBranches(targetRepo, READINESS_BRANCH_PREFIX);
          for (const { branch, error } of failed) console.warn(`Foreman could not delete branch ${branch}, which a Readiness check left in ${targetRepo}: ${error}`);
        } catch (error) {
          console.warn(`Foreman could not delete the branches that Readiness checks left in ${targetRepo}: ${errorText(error)}`);
        }
      }
    },

    /**
     * After a restart, with the Runs of `orders` (every open Order) taken up
     * again: each check the factory went down on, wherever it was, runs again
     * from the start, with its two tries, and says nothing new. An open item
     * and the owner's Go on anyway were kept with the Order. An Order saved
     * before the check existed has none: one still in its first grilling gets
     * it now, and one past that builds without it.
     */
    async recover(orders: readonly OrderView[]): Promise<void> {
      for (const order of orders) {
        if (order.readiness === undefined && order.phase === "Grilling" && !targetReposFixed(order)) await start(order.id);
      }
      for (const { id: orderId, readiness } of orders) {
        for (const { targetRepo, state } of readiness ?? []) {
          const check = { orderId, targetRepo };
          if (state !== "checking" || tries.has(keyOf(check))) continue;
          tries.set(keyOf(check), { failed: 0, notRun: 0 });
          queue.push(check);
        }
      }
      await next();
    },

    /** Whether the Order may start Implementer Runs: every check of its Target Repos passed, or the owner let it through. */
    mayBuild(orderId: string): boolean {
      return readyToBuild(deps.order(orderId));
    },

    /** Check again starts the check afresh, with its two tries. Go on anyway lets this Order, and no other, build on the repo as it is. */
    async resolve(item: ReadinessFailedItem, command: ResolveInboxItem): Promise<CommandResult<ResolveInboxItem>> {
      const { orderId, targetRepo } = item;
      const check = { orderId, targetRepo };
      if (command.decision === "approve") {
        await deps.closeInboxItem(item, { outcome: "Approved", from: command.from });
        await begin(check);
        return { ok: true, orderId };
      }
      await deps.closeInboxItem(item, { outcome: "Rejected", from: command.from });
      await say(set(check, { state: "allowed" }), `Building goes on without ${targetRepo} passing its Readiness check, as you chose.`, command.from);
      await build(check);
      return { ok: true, orderId };
    },

    /** The image the check at work uses, which no clean-up may remove. */
    imagesInUse(): readonly string[] {
      return running === undefined ? [] : [running.image];
    },
  };
}

export type Readiness = ReturnType<typeof createReadiness>;
