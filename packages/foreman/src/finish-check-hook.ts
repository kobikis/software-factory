import type { FinishCheck, FinishCheckStage } from "./ports/index.ts";

/**
 * The finish check (an idea from thruwire/foreman's stop-hook completion
 * check; no code taken): a Claude Code Stop hook, baked into the sandbox
 * image, that won't let an Implementer finish its Ticket while the Target
 * Repo's tests fail.
 *
 * It runs inside the sandbox only: it reads the Run's test command from the
 * agent process's environment (set by the runner for Implementer Runs, from
 * the Run Recipe on the default branch), runs it in the repo, and never
 * writes to the repo or commits. Before the tests it makes the cheap checks
 * the Foreman makes after the Run, the Diff check and the evidence-map check,
 * so a one-line finding is fixed in the same turn. It keeps its continuation
 * count, and the tree hash the tests last passed on (so it doesn't run them
 * again on an unchanged tree), in a temp folder outside the repo. Each result goes to stderr as one
 * report line, which Claude Code's stream-json carries out as a
 * `hook_response` event.
 *
 * The script itself is finish-check-stop-hook.ts, bundled with the Foreman's
 * own Diff check and evidence-map parser into one file of plain Node by
 * finish-check-hook-script.ts, which the Base image's Dockerfile carries.
 */

/** The environment variable that carries the Run's test command; a Run without it isn't checked. */
export const FINISH_CHECK_COMMAND_VAR = "FACTORY_FINISH_CHECK_COMMAND";
/** The environment variable that carries the test command's time limit, in seconds. */
export const FINISH_CHECK_TIMEOUT_VAR = "FACTORY_FINISH_CHECK_TIMEOUT_SECONDS";
/**
 * The environment variables that carry the Run Recipe's `## Lint` command and
 * its own time limit, in seconds. The hook runs it before the tests at every
 * stop; a failure stops the tests. A Run without them has no Lint.
 */
export const FINISH_CHECK_LINT_COMMAND_VAR = "FACTORY_FINISH_CHECK_LINT_COMMAND";
export const FINISH_CHECK_LINT_TIMEOUT_VAR = "FACTORY_FINISH_CHECK_LINT_TIMEOUT_SECONDS";
/** The environment variable that carries the Integration Branch the pass started from, which the Diff check diffs against. */
export const FINISH_CHECK_BASE_BRANCH_VAR = "FACTORY_FINISH_CHECK_BASE_BRANCH";
/** The environment variable that carries the pass's Diff check rules, as JSON (`DiffCheckRules`). */
export const FINISH_CHECK_DIFF_RULES_VAR = "FACTORY_FINISH_CHECK_DIFF_RULES";
/** The environment variable that carries how many acceptance criteria the Ticket has, which its evidence map must cover. */
export const FINISH_CHECK_CRITERIA_VAR = "FACTORY_FINISH_CHECK_CRITERIA";
/**
 * The environment variable that carries the Run Recipe's `## Test (failed
 * first)` command, which reruns only the tests that failed: after a failure
 * the hook runs it first, and the full test command only once it passes.
 */
export const FINISH_CHECK_FAILED_FIRST_VAR = "FACTORY_FINISH_CHECK_FAILED_FIRST_COMMAND";
/**
 * The environment variables that carry the tree an earlier pass of the Ticket
 * passed its tests on (`git write-tree` of its worktree), with the test
 * command it ran and when (ISO-8601). Kept by the Foreman, outside the
 * sandbox; the hook skips the tests when the worktree's tree and the command match.
 */
export const FINISH_CHECK_PASSED_TREE_VAR = "FACTORY_FINISH_CHECK_PASSED_TREE";
export const FINISH_CHECK_PASSED_COMMAND_VAR = "FACTORY_FINISH_CHECK_PASSED_COMMAND";
export const FINISH_CHECK_PASSED_AT_VAR = "FACTORY_FINISH_CHECK_PASSED_AT";
/** How many times one turn may be continued because the tests fail, before the turn ends with them failing. */
export const MAX_FINISH_CHECK_CONTINUATIONS = 2;
/** Where the sandbox image installs the hook script, root-owned, out of the agent's reach. */
export const FINISH_CHECK_HOOK_PATH = "/opt/factory/finish-check.mjs";
/**
 * Claude Code's managed settings on Linux. Hooks there can't be disabled by a
 * repo's own `.claude/settings.json` (not even with `disableAllHooks`), unlike
 * hooks in user-level settings, and the file is root-owned in the image.
 */
export const FINISH_CHECK_SETTINGS_PATH = "/etc/claude-code/managed-settings.json";

/** What starts the hook's report line on its stderr. */
export const FINISH_CHECK_REPORT_PREFIX = "FACTORY_FINISH_CHECK ";

/**
 * The hook's entry in Claude Code's settings. Its own timeout (25 minutes)
 * outlasts the longest Lint time limit (3 minutes) and the longest test time
 * limit (15 minutes) together, with time for the cheap checks.
 */
export const FINISH_CHECK_SETTINGS = `${JSON.stringify(
  { hooks: { Stop: [{ hooks: [{ type: "command", command: `node ${FINISH_CHECK_HOOK_PATH}`, timeout: 1500 }] }] } },
  null,
  2,
)}\n`;

const STAGE_NAMES: Readonly<Record<FinishCheckStage, string>> = { diffCheck: "the Diff check", evidenceMap: "the evidence map check" };

/** "the Diff check", "the Diff check and the evidence map check": the checks that found something before the tests. */
export function foundBeforeTestsText(stages: readonly FinishCheckStage[]): string {
  return stages.map((stage) => STAGE_NAMES[stage]).join(" and ");
}

/** The finish check the hook reported on its stderr, if it reported one. */
export function parseFinishCheckReport(stderr: string): FinishCheck | undefined {
  const line = stderr
    .split("\n")
    .reverse()
    .find((candidate) => candidate.startsWith(FINISH_CHECK_REPORT_PREFIX));
  if (line === undefined) return undefined;
  try {
    const check = JSON.parse(line.slice(FINISH_CHECK_REPORT_PREFIX.length)) as FinishCheck;
    return check.outcome === "passed" || check.outcome === "failed" ? check : undefined;
  } catch {
    return undefined;
  }
}
