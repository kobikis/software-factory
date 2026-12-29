import type { EvidenceCriterion, EvidenceMap } from "./evidence-map.ts";

/**
 * What the check of the cited tests found (#358): before review, the factory
 * runs each test file an evidence map cites against the code from before the
 * Ticket. A test that passes there too can't show that the change works. It
 * only ever warns. Plain values only: browser code reads them.
 */

/**
 * How one cited file did on the old code. "couldn't tell": it couldn't be
 * loaded, ran no test, or the check ran out of time or broke.
 */
export type CitedTestMark = "failed before" | "passed before" | "couldn't tell" | "not a test";

export interface CitedTests {
  /** Each cited file's mark, by path. A test file that wasn't checked has none, and `problem` says why. */
  readonly files: Readonly<Record<string, CitedTestMark>>;
  /** The Ticket's commits when it was checked, by sha: a later pass checks only the tests that later commits changed. */
  readonly commits?: readonly string[];
  /** Why some or all of them weren't run. */
  readonly problem?: string;
}

/** A criterion's mark: its best proof's. One test that failed before is enough. Undefined when none of its tests was checked. */
export function criterionMark(criterion: Pick<EvidenceCriterion, "proofs">, cited: Pick<CitedTests, "files">): CitedTestMark | undefined {
  const marks = criterion.proofs.map((proof) => (Object.hasOwn(cited.files, proof.path) ? cited.files[proof.path] : undefined));
  if (marks.includes("failed before")) return "failed before";
  if (marks.includes(undefined)) return undefined;
  return (["couldn't tell", "passed before", "not a test"] as const).find((mark) => marks.includes(mark));
}

/** The criteria whose tests all passed on the old code, with those tests. */
export function passedBefore(map: EvidenceMap, cited: Pick<CitedTests, "files">): readonly { readonly criterion: EvidenceCriterion; readonly paths: readonly string[] }[] {
  return map.criteria.flatMap((criterion) =>
    criterionMark(criterion, cited) === "passed before"
      ? [{ criterion, paths: [...new Set(criterion.proofs.map((proof) => proof.path))].filter((path) => cited.files[path] === "passed before") }]
      : [],
  );
}

/** What the Reviewers are told, below the evidence map: how each cited test did on the old code, and what to make of one that already passed there. */
export function citedTestsForReviewers(map: EvidenceMap, cited: CitedTests | undefined): readonly string[] {
  if (cited === undefined) return [];
  const lines = map.criteria.flatMap((criterion) =>
    [...new Set(criterion.proofs.map((proof) => proof.path))].map((path) => ({
      mark: Object.hasOwn(cited.files, path) ? cited.files[path]! : ("not checked" as const),
      text: `criterion ${criterion.number} (${criterion.text}): ${path}`,
    })),
  );
  const alreadyPassed = lines.some(({ mark }) => mark === "passed before");
  return [
    "",
    "Before this review, the factory ran the cited tests against the code from before this Ticket:",
    ...lines.map(({ mark, text }) => `- ${mark}: ${text}`),
    ...(cited.problem === undefined ? [] : [cited.problem]),
    ...(alreadyPassed
      ? ["A test that passed before doesn't show that the change works. That is right for a refactor, or for a test that pins behaviour which was there before. Otherwise its criterion needs another proof; judge which it is."]
      : []),
  ];
}
