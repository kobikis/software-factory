import { diffCheckFailed } from "./diff-check.ts";
import type { RunView } from "./orders.ts";

/**
 * What kind of failure ended an attempt (spec #175, change 2): a conflict
 * with the Integration Branch a conflict pass didn't resolve, failing tests
 * at the finish check, a Diff check finding, or anything else (its reason).
 */
export type FailureKind = "conflict" | "tests" | "diffCheck" | "reason";

/**
 * A failed attempt's signature: its kind and its subject, the sorted
 * conflicted paths, the sorted failing test ids, the sorted Diff-check
 * findings as "rule path", or the reason text. Two attempts in a row with
 * the same signature stop the Ticket: a retry would fail the same way.
 */
export interface FailureSignature {
  readonly kind: FailureKind;
  readonly subject: readonly string[];
}

/**
 * The failure a Ticket stopped on after it happened twice in a row (or
 * `times` in a row, for conflict passes on the same paths caused by different
 * work): its signature and the reason the last time.
 */
export interface RepeatedFailure extends FailureSignature {
  readonly reason: string;
  readonly times?: number;
}

/** "twice in a row", or "3 times in a row". */
export function timesInARow(repeated: RepeatedFailure): string {
  return repeated.times === undefined || repeated.times <= 2 ? "twice in a row" : `${repeated.times} times in a row`;
}

/** A conflict pass's signature: the sorted conflicted paths. */
export function conflictSignature(paths: readonly string[]): FailureSignature {
  return { kind: "conflict", subject: sortedUnique(paths) };
}

/**
 * The signature of a Ticket Run's failure: its failing Diff check's
 * findings, the failing test ids of its last finish check, or else the reason.
 */
export function failureSignature(run: RunView, reason: string): FailureSignature {
  if (run.diffCheck !== undefined && diffCheckFailed(run.diffCheck)) {
    const findings = run.diffCheck.findings.filter((finding) => finding.severity === "fail");
    return { kind: "diffCheck", subject: sortedUnique(findings.map((finding) => (finding.path === undefined ? finding.rule : `${finding.rule} ${finding.path}`))) };
  }
  const check = run.finishCheck;
  if (check?.outcome === "failed" && check.continuation === undefined && check.foundBeforeTests === undefined) {
    const tests = failingTestIds(check.output ?? "");
    if (tests.length > 0) return { kind: "tests", subject: tests };
  }
  return { kind: "reason", subject: [reason] };
}

export function sameSignature(a: FailureSignature, b: FailureSignature): boolean {
  return a.kind === b.kind && a.subject.length === b.subject.length && a.subject.every((item, index) => item === b.subject[index]);
}

/**
 * The signature of the Ticket's attempt before `attempt`: that of the Run that
 * failed it (the first to fail), if it has one.
 */
export function previousAttemptSignature(runs: readonly RunView[], ticketId: string, attempt: number): FailureSignature | undefined {
  // A second vendor that couldn't review failed no attempt.
  const failed = runs.filter((run) => run.ticketId === ticketId && run.status === "Failed" && run.secondVendor === undefined && (run.attempt ?? 1) < attempt);
  const previous = Math.max(0, ...failed.map((run) => run.attempt ?? 1));
  return failed.find((run) => (run.attempt ?? 1) === previous)?.failureSignature;
}

// Strips terminal colours, which test runners print around names.
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*m/g;

/** One way a test runner names a failing test in its output, each a regex whose first group is the test id. */
const FAILING_TEST_LINES: readonly RegExp[] = [
  // pytest's short summary: "FAILED tests/test_x.py::test_y - AssertionError" (and ERROR for a broken one).
  /^(?:FAILED|ERROR)\s+(\S+::\S+)/,
  // Vitest: " FAIL  src/a.test.ts > group > name"; Jest prints "FAIL src/a.test.ts" per file.
  /^\s*FAIL\s+(\S+(?:\s+>\s+.+)?)$/,
  // Go: "--- FAIL: TestName (0.00s)".
  /^\s*--- FAIL:\s+(\S+)/,
  // Cargo: "test module::name ... FAILED".
  /^test\s+(\S+)\s+\.\.\.\s+FAILED/,
  // RSpec: "rspec ./spec/x_spec.rb:12 # description".
  /^rspec\s+(\S+)/,
];

/**
 * The failing tests a test run's output names, sorted, each once: the ids
 * pytest, Vitest, Jest, Go, Cargo and RSpec print for them. None when the
 * output names none the factory recognises.
 */
export function failingTestIds(output: string): string[] {
  const ids: string[] = [];
  for (const line of output.replace(ANSI, "").split("\n")) {
    for (const pattern of FAILING_TEST_LINES) {
      const id = pattern.exec(line.trimEnd())?.[1];
      if (id !== undefined) {
        ids.push(id.trim());
        break;
      }
    }
  }
  return sortedUnique(ids);
}

/** What failed twice, in a few words: "conflict", "failing tests", … */
export const FAILURE_KIND_WORDS: Readonly<Record<FailureKind, string>> = {
  conflict: "conflict",
  tests: "failing tests",
  diffCheck: "Diff check finding",
  reason: "failure",
};

/**
 * Why the Ticket stopped, naming what repeated and why a Retry wouldn't help,
 * as every Surface shows it on the FailedTicket item.
 */
export function repeatedFailureText(repeated: RepeatedFailure): string {
  const list = repeated.subject.join(", ");
  switch (repeated.kind) {
    case "conflict":
      if (repeated.times !== undefined && repeated.times > 2) {
        return `${repeated.times} conflict passes in a row left the branch conflicting with the Integration Branch in the same files: ${list}, though different work caused each conflict. More passes would most likely keep chasing the Integration Branch, so the factory stopped instead of retrying.`;
      }
      return `Two conflict passes in a row left the branch conflicting with the Integration Branch in the same files: ${list}. Another pass with the same prompt would most likely end the same way, so the factory stopped instead of retrying.`;
    case "tests":
      return `Two attempts in a row ended with the same tests failing: ${list}. A Retry would start the same work against the same failing tests, so the factory stopped instead of retrying.`;
    case "diffCheck":
      return `Two attempts in a row failed the Diff check with the same findings: ${list}. A Retry would most likely bring the same findings back, so the factory stopped instead of retrying.`;
    case "reason":
      return `Two attempts in a row failed the same way: ${repeated.reason} A Retry would most likely fail the same way again, so the factory stopped instead of retrying.`;
  }
}

function sortedUnique(items: readonly string[]): string[] {
  return [...new Set(items)].sort();
}
