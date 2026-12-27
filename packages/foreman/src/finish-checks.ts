import type { ForemanContext } from "./context.ts";
import { foundBeforeTestsText } from "./finish-check-hook.ts";
import { ONBOARDING_FILES } from "./onboarding.ts";
import { ticketRepo, type OrderView, type RunView } from "./orders.ts";
import type { FinishCheck, FinishCheckRequest, ForemanPorts, PassedTree, RepoHost, Tracker } from "./ports/index.ts";
import { withActivity } from "./retries.ts";
import { lintCommand, testCommand } from "./run-recipe.ts";
import { finishCheckCommand } from "./run-recipe-docs.ts";
import { clockTime, errorText, timeLimitWords } from "./text.ts";

/** What the finish checks need from the Foreman. */
export interface FinishChecksContext extends Pick<ForemanContext, "now" | "save" | "emit"> {
  readonly ports: ForemanPorts;
  readonly ticketTracker: (order: OrderView, ticketId: string) => Tracker;
}

/** An Implementer Run's finish check, before it starts: the test command to run, or why there is none. */
export type FinishCheckPlan =
  | { readonly request: FinishCheckRequest; readonly skipped?: undefined }
  | { readonly request?: undefined; readonly skipped: FinishCheck };

const NO_TEST_SECTION = `The Run Recipe (${ONBOARDING_FILES.runRecipe}) on the default branch has no Test section, so nothing checks the tests before the Implementer finishes. Add one (see the README's "Finish check").`;
/** Said after NO_TEST_SECTION when the recipe has a Lint section all the same. */
const LINT_ALONE = " Its Lint section didn't run either: Lint only runs before the tests or the generated-doc checks.";

/** " of 10 minutes", or nothing without a time limit. */
export function timeLimit(seconds: number | undefined): string {
  if (seconds === undefined) return "";
  return ` of ${timeLimitWords(seconds)}`;
}

/** One line on how a finish check went, for a Ticket comment or a Reviewer's prompt. */
export function describeFinishCheck(check: FinishCheck): string {
  switch (check.outcome) {
    case "passed": {
      const unchanged =
        check.unchangedSince === undefined ? "" : `, unchanged since they passed at ${clockTime(check.unchangedSince, { timeZone: "UTC" })} UTC, so they didn't run again`;
      const lint = check.lint === undefined ? "" : `Lint (\`${check.lint.command}\`) and `;
      return `Finish check passed: ${lint}the repo's tests (\`${check.command ?? "the test command"}\`) pass${unchanged}.`;
    }
    case "skipped":
      return `Finish check skipped: ${check.reason ?? "no test command."}`;
    case "failed": {
      if (check.foundBeforeTests !== undefined && check.foundBeforeTests.length > 0) {
        return `Finish check: ${foundBeforeTestsText(check.foundBeforeTests)} found problems before the tests, which didn't run:\n\n${check.output ?? ""}`.trimEnd();
      }
      if (check.lint?.outcome === "failed") {
        const lint = check.lint;
        const how = lint.timedOut === true ? `runs past its time limit${timeLimit(lint.timeLimitSeconds)}` : "fails";
        const output = lint.output === undefined || lint.output === "" ? "" : `\n\nThe end of Lint's output:\n\n\`\`\`\n${lint.output}\n\`\`\``;
        return `Finish check failed: Lint (\`${lint.command}\`) still ${how}, so the tests didn't run.${output}`;
      }
      const how = check.timedOut === true ? `run past their time limit${timeLimit(check.timeLimitSeconds)}` : "fail";
      const output = check.output === undefined || check.output === "" ? "" : `\n\nThe end of the test output:\n\n\`\`\`\n${check.output}\n\`\`\``;
      const lintPassed = check.lint === undefined ? "" : "Lint passed, but ";
      return `Finish check failed: ${lintPassed}the repo's tests (\`${check.command ?? "the test command"}\`) still ${how}.${output}`;
    }
  }
}

/** The tree a passing check's tests passed on, and since when: a check that didn't run them again keeps the first time. */
function passedTreeOf(check: FinishCheck, at: string): { passedTree: PassedTree } | Record<string, never> {
  if (check.outcome !== "passed" || check.tree === undefined || check.command === undefined) return {};
  return { passedTree: { tree: check.tree, command: check.command, at: check.unchangedSince ?? at } };
}

/** The Target Repo's test command, or why there is none: its Run Recipe couldn't be read, or has no runnable Test section. */
export type TestCommand =
  | { readonly request: FinishCheckRequest; readonly unreadable?: undefined }
  /** `lintAlone`: the recipe has a Lint command, but nothing for it to run ahead of. */
  | { readonly request?: undefined; readonly unreadable?: string; readonly lintAlone?: true };

/**
 * The Target Repo's test command, from the Run Recipe's Test section on its
 * default branch, so no branch's own changes can alter or disable it. `read`
 * picks the command from the recipe: the Test section's by default.
 */
export async function readTestCommand(
  repoHost: RepoHost,
  targetRepo: string,
  read: (recipe: string) => FinishCheckRequest | undefined = testCommand,
): Promise<TestCommand> {
  let recipe: string | undefined;
  try {
    recipe = await repoHost.readFile(targetRepo, ONBOARDING_FILES.runRecipe);
  } catch (error) {
    return { unreadable: errorText(error) };
  }
  const request = recipe === undefined ? undefined : read(recipe);
  if (request) return { request };
  return recipe !== undefined && lintCommand(recipe) !== undefined ? { lintAlone: true } : {};
}

/**
 * The finish check (the sandbox's side is finish-check-hook.ts): an
 * Implementer Run gets its Target Repo's test command from the Run Recipe's
 * Test section, then its Docs section's generated-doc checks
 * (`finishCheckCommand`), read on the default branch so a Ticket's own
 * changes can never alter or disable it. The runner reports each check as Run activity;
 * the turn's last one is kept on the Run, commented on the Ticket and shown
 * to the Reviewers.
 */
export function createFinishChecks(context: FinishChecksContext) {
  async function comment(order: OrderView, ticketId: string, body: string): Promise<void> {
    try {
      await context.ticketTracker(order, ticketId).comment(ticketId, body);
    } catch (error) {
      console.error(`Foreman could not comment the finish check on Ticket ${ticketId}`, error);
    }
  }

  return {
    /**
     * The finish check for an Implementer Run of its Ticket's Target Repo; for a
     * Ticket's pass, with the tree its tests last passed on in an earlier pass.
     */
    async plan(order: OrderView, ticketId?: string): Promise<FinishCheckPlan> {
      const test = await readTestCommand(context.ports.repoHost, ticketRepo(order, ticketId), finishCheckCommand);
      if (test.request) {
        const passedTree = ticketId === undefined ? undefined : order.runs.findLast((run) => run.ticketId === ticketId && run.passedTree !== undefined)?.passedTree;
        return { request: { ...test.request, ...(passedTree !== undefined && { passedTree }) } };
      }
      const reason = test.unreadable === undefined ? `${NO_TEST_SECTION}${test.lintAlone ? LINT_ALONE : ""}` : `The Run Recipe couldn't be read: ${test.unreadable}`;
      return { skipped: { outcome: "skipped", reason } };
    },

    /** An Implementer Run started without a finish check: its activity and its Ticket say why. */
    async started(order: OrderView, runId: string, plan: FinishCheckPlan): Promise<void> {
      if (plan.skipped === undefined) return;
      await this.reported(order, order.runs.find((run) => run.id === runId)!, plan.skipped);
    },

    /** A finish check of the Run: kept as its activity and its latest check; the turn's last goes on the Ticket. */
    async reported(order: OrderView, run: RunView, check: FinishCheck): Promise<OrderView> {
      const at = context.now();
      const updated = context.save({
        ...order,
        runs: order.runs.map((candidate) =>
          candidate.id === run.id ? { ...candidate, ...withActivity(candidate, { kind: "finishCheck", check }, at), finishCheck: check, ...passedTreeOf(check, at) } : candidate,
        ),
      });
      await context.emit({ type: "RunProgressed", at, order: updated, runId: run.id });
      if (run.ticketId !== undefined && check.continuation === undefined) await comment(updated, run.ticketId, describeFinishCheck(check));
      return updated;
    },
  };
}

export type FinishChecks = ReturnType<typeof createFinishChecks>;
