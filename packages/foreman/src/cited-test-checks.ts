import { citedTestsBranch } from "./branches.ts";
import type { CitedTestMark, CitedTests } from "./cited-test-marks.ts";
import type { ForemanContext } from "./context.ts";
import { readDiffCheckSettings } from "./diff-checks.ts";
import { ONBOARDING_FILES } from "./onboarding.ts";
import { ticketRepo, type OrderView, type TicketView } from "./orders.ts";
import { pathMatchesAny } from "./path-globs.ts";
import type { CitedTestsResult, ForemanPorts } from "./ports/index.ts";
import { oneFileTestCommand, syncStep } from "./run-recipe.ts";
import { errorText } from "./text.ts";
import type { TestImage } from "./merge-gate.ts";

/** What the check needs from the Foreman it runs in. */
export interface CitedTestChecksDeps extends Pick<ForemanContext, "order" | "serially"> {
  readonly ports: ForemanPorts;
  /** The sandbox image the Target Repo's tests run in now, or why there is none. */
  testImage(targetRepo: string): Promise<TestImage>;
  readonly changeTicket: (order: OrderView, ticketId: string, change: Partial<TicketView>) => Promise<OrderView>;
}

/** How long past its own time limit the check may keep a pass waiting, for its sandbox to start and stop, before the pass goes on without it. */
export const CITED_TESTS_GRACE_MS = 5 * 60_000;

const NO_SECTION = `The Run Recipe (${ONBOARDING_FILES.runRecipe}) on the default branch has no Test (one file) section, so the cited tests weren't run on the old code.`;

/** The check while it runs: the image its sandbox uses, by Ticket. */
export interface CitedTestChecks {
  /**
   * An Implementer pass is about to be reviewed: its cited tests run on the
   * code from before the Ticket, their marks go on the Ticket, and then
   * `next` starts the review. Whatever the check finds, and if it breaks,
   * `next` is called once, unless the Ticket moved on meanwhile.
   */
  beforeReview(order: OrderView, runId: string, ticketId: string, branch: string | undefined, next: () => Promise<void>): Promise<void>;
  imagesInUse(): readonly string[];
}

export function createCitedTestChecks(deps: CitedTestChecksDeps): CitedTestChecks {
  const { ports } = deps;
  /** The checks under way, by Order, Ticket and Run. */
  const running = new Map<string, string>();

  /** The cited files to run now, the marks that hold without a run, and what the sandbox needs to lay the old code out. */
  async function plan(order: OrderView, ticket: TicketView, branch: string, into: string) {
    const targetRepo = ticketRepo(order, ticket.id);
    const { rules } = await readDiffCheckSettings(ports.repoHost, targetRepo);
    const cited = [...new Set(ticket.evidenceMap!.criteria.flatMap((criterion) => criterion.proofs.map((proof) => proof.path)))];
    const isTest = (path: string) => pathMatchesAny(path, rules.testFiles);
    const known: Record<string, CitedTestMark> = Object.fromEntries(cited.filter((path) => !isTest(path)).map((path) => [path, "not a test"]));
    const tests = cited.filter(isTest);
    const commits = (await ports.repo.log(targetRepo, branch, into)).map(({ sha }) => sha);
    const earlier = ticket.citedTests;
    if (earlier?.commits !== undefined) {
      // An earlier pass's result still holds for a test no commit has touched since. One nobody could tell is worth another try.
      const changed = await ports.repo.changedFiles(targetRepo, commits.filter((sha) => !earlier.commits!.includes(sha)));
      for (const path of tests) {
        const mark = earlier.files[path];
        if ((mark === "failed before" || mark === "passed before") && !changed.includes(path)) known[path] = mark;
      }
    }
    const toRun = tests.filter((path) => known[path] === undefined);
    const own = await ports.repo.changedFiles(targetRepo, commits);
    return { targetRepo, known, toRun, commits, keep: [...new Set([...own.filter(isTest), ...toRun])] };
  }

  return {
    async beforeReview(order, runId, ticketId, branch, next) {
      const key = `${order.id}#${ticketId}#${runId}`;
      const into = order.integrationBranch;
      const ticket = order.tickets.find((candidate) => candidate.id === ticketId);
      if (running.has(key)) return;
      if (ticket?.evidenceMap === undefined || branch === undefined || into === undefined) return next();

      let settled = false;
      /** The marks go on the Ticket and the review starts, once. */
      const goOn = async (result: CitedTests) => {
        if (settled) return;
        settled = true;
        running.delete(key);
        const latest = deps.order(order.id) as OrderView | undefined;
        const current = latest?.tickets.find((candidate) => candidate.id === ticketId);
        // InReview: a round that was held, or about to start, when the factory went down.
        if (latest === undefined || (current?.state !== "Running" && current?.state !== "InReview") || current.runId !== runId) return;
        await deps.changeTicket(latest, ticketId, { citedTests: result });
        await next();
      };

      let known: Readonly<Record<string, CitedTestMark>> = {};
      try {
        const planned = await plan(order, ticket, branch, into);
        const { targetRepo, toRun, commits, keep } = planned;
        known = planned.known;
        const at = { commits };
        if (toRun.length === 0) return await goOn({ files: known, ...at });
        const recipe = await ports.repoHost.readFile(targetRepo, ONBOARDING_FILES.runRecipe);
        const test = recipe === undefined ? undefined : oneFileTestCommand(recipe);
        if (test === undefined) return await goOn({ files: known, ...at, problem: NO_SECTION });
        const unknown = (problem: string): CitedTests => ({ files: { ...known, ...Object.fromEntries(toRun.map((path) => [path, "couldn't tell" as const])) }, ...at, problem });
        const run = ports.agentRunner.runCitedTests?.bind(ports.agentRunner);
        if (run === undefined) return await goOn(unknown("This agent runner can't run the cited tests."));
        const chosen = await deps.testImage(targetRepo);
        if (!("image" in chosen)) return await goOn(unknown(`There was no sandbox image to run the cited tests in: ${"wait" in chosen ? chosen.wait : chosen.unavailable}`));

        running.set(key, chosen.image);
        const sync = syncStep(recipe!);
        const ended = (result: CitedTestsResult): Promise<void> => {
          const marks = toRun.map((path) => {
            const outcome = Object.hasOwn(result.files, path) ? result.files[path] : undefined;
            return [path, outcome === "failed" ? "failed before" : outcome === "passed" ? "passed before" : "couldn't tell"] as const;
          });
          const problem = result.error ?? (result.timedOut === true ? "The cited tests ran past their time limit." : undefined);
          return goOn({ files: { ...known, ...Object.fromEntries(marks) }, ...at, ...(problem !== undefined && { problem }) });
        };
        const limit = test.timeoutSeconds + (sync?.timeoutSeconds ?? 0);
        // A runner that never reports mustn't hold the Ticket up.
        ports.clock.setTimer(limit * 1000 + CITED_TESTS_GRACE_MS, () => deps.serially(() => goOn(unknown("The cited tests' sandbox never reported back."))));
        await run(
          { orderId: order.id, targetRepo, branch, testBranch: citedTestsBranch(order.id), integrationBranch: into, files: toRun, keep, test, image: chosen.image, ...(sync !== undefined && { sync }) },
          (result) => deps.serially(() => ended(result)),
        );
      } catch (error) {
        console.error(`Foreman could not check the tests Ticket ${ticketId} cites`, error);
        await goOn({ files: known, problem: `The cited tests couldn't be checked: ${errorText(error)}` });
      }
    },
    imagesInUse: () => [...running.values()],
  };
}
