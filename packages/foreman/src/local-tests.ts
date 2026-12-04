import { timeLimit, type TestCommand } from "./finish-checks.ts";
import { ONBOARDING_FILES } from "./onboarding.ts";
import type { Check, FinishCheckRequest, TestRunResult } from "./ports/index.ts";

/**
 * A Local repo has no CI, so its merge Gate's one Check is `local tests`: the
 * Run Recipe's Test command, run by the agent runner in a sandbox on the
 * Integration Branch, with no credentials. A failed or missing check blocks
 * Done, as a failed GitHub Check blocks merging.
 */
export const LOCAL_TESTS = "local tests";

/** The most of the tests' output a Check keeps: its end, where test runners sum up. */
export const MAX_CHECK_OUTPUT = 4000;

/** The check while the tests run. */
export const PENDING_LOCAL_TESTS: Check = { name: LOCAL_TESTS, state: "pending" };

/** The check when there is no test command to run: the Run Recipe has no Test section, or couldn't be read. */
export function unrunnableLocalTests(test: TestCommand): Check {
  const reason =
    test.unreadable === undefined
      ? `The Run Recipe (${ONBOARDING_FILES.runRecipe}) on the default branch has no Test section, so there are no local tests to run. Add one (see the README's "Finish check").`
      : `The Run Recipe couldn't be read, so the local tests can't run: ${test.unreadable}`;
  return { name: LOCAL_TESTS, state: "failed", reason };
}

/** The check once the tests ran, keeping the end of their output; or once their sandbox failed to start `sandboxFailures` times in a row. */
export function localTestsCheck(test: FinishCheckRequest, result: TestRunResult, sandboxFailures = 0): Check {
  const output = result.output === undefined || result.output === "" ? {} : { output: result.output.slice(-MAX_CHECK_OUTPUT) };
  const tests = `The local tests (\`${test.command}\`)`;
  if (result.sandbox === true) {
    const times = sandboxFailures > 1 ? ` ${sandboxFailures} times in a row` : "";
    return { name: LOCAL_TESTS, state: "failed", reason: `The sandbox failed to start${times}, so the local tests (\`${test.command}\`) couldn't run: ${result.error ?? "no reason given."}`, ...output };
  }
  if (result.error !== undefined) {
    return { name: LOCAL_TESTS, state: "failed", reason: `The sandbox couldn't run the local tests (\`${test.command}\`): ${result.error}`, ...output };
  }
  if (result.outcome === "passed") return { name: LOCAL_TESTS, state: "passed", ...output };
  const reason =
    result.timedOut === true
      ? `${tests} ran past their time limit${timeLimit(test.timeoutSeconds)} on the Integration Branch.`
      : `${tests} fail on the Integration Branch.`;
  return { name: LOCAL_TESTS, state: "failed", reason, ...output };
}

/** What the conversation says once the tests ran. */
export function localTestsText(test: FinishCheckRequest, check: Check): string {
  return check.state === "passed"
    ? `The local tests (\`${test.command}\`) pass on the Integration Branch.`
    : `${check.reason ?? "The local tests failed."} Done stays blocked until they pass.`;
}

/** How the merge Gate's opening line describes a Delivered branch's local tests. */
export function localTestsPhrase(checks: readonly Check[]): string {
  switch (checks.find((check) => check.name === LOCAL_TESTS)?.state) {
    case "pending":
      return "whose local tests are running";
    case "passed":
      return "whose local tests pass";
    case "failed":
      return "whose local tests failed";
    default:
      return "with no local tests";
  }
}

/** Why Done is blocked at a Local repo's merge Gate, or undefined once its local tests pass. */
export function localTestsBlock(checks: readonly Check[]): string | undefined {
  const check = checks.find((candidate) => candidate.name === LOCAL_TESTS);
  if (check?.state === "passed") return undefined;
  if (check?.state === "pending") {
    return "The local tests are still running on the Integration Branch; Done waits until they pass. (Merging the branch yourself is still up to you.)";
  }
  const reason = check?.reason ?? "The local tests haven't passed.";
  return `${reason} Done is blocked until they pass: reject the Gate back to Building to fix them, or merge the branch yourself.`;
}
