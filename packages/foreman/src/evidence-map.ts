/**
 * Evidence maps: an Implementer ends its pass with a fenced `evidence-map`
 * block naming, for each of its Ticket's acceptance criteria (by number), the
 * committed test or file that proves it and the commit it is in. The Foreman
 * checks the map against the Ticket and the work on the Ticket's branch (its
 * commits since the Integration Branch) before any Reviewer runs. Plain values only: browser code reads the
 * map through `@software-factory/foreman/client`.
 */

import { criterionMark, type CitedTests } from "./cited-test-marks.ts";

/** The info string of the fenced block an Implementer ends with. */
export const EVIDENCE_MAP_FENCE = "evidence-map";

/** One proof of a criterion: a committed file, the commit it is in, and what it shows. */
export interface EvidenceProof {
  /** Relative to the repo root. */
  readonly path: string;
  /** The commit, as the Implementer cited it (a sha or a prefix of one, at least 7 characters). */
  readonly commit: string;
  readonly note?: string;
}

/** One acceptance criterion of the Ticket, with its proofs. */
export interface EvidenceCriterion {
  /** 1 for the Ticket's first acceptance criterion. */
  readonly number: number;
  readonly text: string;
  readonly proofs: readonly EvidenceProof[];
}

/** A checked evidence map: every acceptance criterion of the Ticket, in order, with its proofs. */
export interface EvidenceMap {
  readonly criteria: readonly EvidenceCriterion[];
}

/**
 * The Ticket branch's work: its commits the Integration Branch doesn't have
 * yet, by any pass of any attempt, and the files they changed. The only files
 * and commits a map may cite.
 */
export interface AttemptWork {
  readonly changedFiles: readonly string[];
  readonly commits: readonly string[];
}

/** How a pass's evidence map checked out. Either way, `rest` is the summary without its evidence maps. */
export type EvidenceCheck =
  | { readonly ok: true; readonly map: EvidenceMap; readonly rest: string }
  | { readonly ok: false; readonly problems: readonly string[]; readonly rest: string };

const CRITERIA_HEADING = /^#{1,6}\s+acceptance criteria\s*$/i;
const HEADING = /^#{1,6}\s/;
const CRITERION = /^\s*(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)(.+?)\s*$/;
const MAP_BLOCK = new RegExp(String.raw`^\`\`\`${EVIDENCE_MAP_FENCE}[^\S\n]*\n([\s\S]*?)^\`\`\`[^\S\n]*$`, "gm");
const PROOF = /^(\d+)[.):]?\s+`?([^\s`]+)`?\s+@\s*([0-9a-fA-F]{7,40})(?:\s+(?:—|–|--?)\s+(.+?))?\s*$/;

/** How much deeper than a criterion a list item sits, in columns, when it is nested under it. */
const NESTED_BY = 2;

/**
 * The Ticket's acceptance criteria, in order: the top-level list items under
 * its "Acceptance criteria" heading. An item nested under one belongs to it.
 */
export function acceptanceCriteria(body: string): string[] {
  const criteria: string[] = [];
  let inSection = false;
  /** The indentation of the last top-level item, none before a list starts. */
  let top: number | undefined;
  let afterBlank = false;
  for (const line of body.split("\n")) {
    if (HEADING.test(line)) {
      inSection = CRITERIA_HEADING.test(line.trim());
      top = undefined;
      continue;
    }
    if (!inSection) continue;
    if (line.trim() === "") {
      afterBlank = true;
      continue;
    }
    const indent = /^\s*/.exec(line)![0].replaceAll("\t", "    ").length;
    if (top === undefined || indent < top + NESTED_BY) {
      const item = CRITERION.exec(line);
      if (item) {
        criteria.push(item[1]!);
        top = indent;
        // A paragraph after the list ends it, so the next list has its own indentation.
      } else if (afterBlank) top = undefined;
    }
    afterBlank = false;
  }
  return criteria;
}

/**
 * Reads the last evidence map in an Implementer's summary and checks it
 * (criteria given only by count, as the finish-check hook has them, are empty texts):
 * every criterion has a proof, every cited criterion is the Ticket's, and every
 * cited file and commit is one the Ticket branch's work changed and made.
 */
export function checkEvidenceMap(summary: string, criteria: readonly string[], work: AttemptWork): EvidenceCheck {
  const blocks = [...summary.matchAll(MAP_BLOCK)];
  const rest = summary
    .replace(MAP_BLOCK, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const block = blocks.at(-1);
  if (!block) return { ok: false, rest, problems: [`There is no evidence map: end your final message with a fenced \`\`\`${EVIDENCE_MAP_FENCE} block.`] };
  const lines = block[1]!.split("\n").map((line) => line.trim());
  if (lines.every((line) => line === "")) return { ok: false, rest, problems: ["The evidence map is empty."] };

  const problems: string[] = [];
  const proofs = new Map<number, EvidenceProof[]>();
  lines.forEach((line, index) => {
    if (line === "") return;
    const proof = PROOF.exec(line);
    if (!proof) {
      problems.push(`Line ${index + 1} of the evidence map (${JSON.stringify(line)}) doesn't read as "<criterion>. <file> @ <commit>".`);
      return;
    }
    const [, number, path, commit, note] = proof;
    const criterion = Number(number);
    if (criterion < 1 || criterion > criteria.length) {
      problems.push(`Criterion ${criterion} isn't one of the Ticket's ${criteria.length} acceptance criteria.`);
      return;
    }
    if (!work.changedFiles.includes(path!)) problems.push(`${path} (criterion ${criterion}) isn't a file this Ticket's branch changed.`);
    const sha = commit!.toLowerCase();
    if (!work.commits.some((made) => made.toLowerCase().startsWith(sha))) problems.push(`Commit ${commit} (criterion ${criterion}) isn't on this Ticket's branch, or is already on the Integration Branch.`);
    proofs.set(criterion, [...(proofs.get(criterion) ?? []), { path: path!, commit: commit!, ...(note !== undefined && { note }) }]);
  });
  criteria.forEach((text, index) => {
    if (!proofs.has(index + 1)) problems.push(`Acceptance criterion ${index + 1}${text === "" ? "" : ` (${JSON.stringify(text)})`} has no proof in the evidence map.`);
  });
  if (problems.length > 0) return { ok: false, rest, problems };
  return { ok: true, rest, map: { criteria: criteria.map((text, index) => ({ number: index + 1, text, proofs: proofs.get(index + 1)! })) } };
}

/** "`src/theme.test.ts` @ 1a2b3c4 — saving on change" */
export function proofText(proof: EvidenceProof): string {
  return `\`${proof.path}\` @ ${proof.commit}${proof.note === undefined ? "" : ` — ${proof.note}`}`;
}

/** " (passed before the change)", or nothing for a criterion whose tests weren't checked. */
function markText(criterion: EvidenceCriterion, cited: CitedTests | undefined): string {
  const mark = cited === undefined ? undefined : criterionMark(criterion, cited);
  if (mark === undefined) return "";
  return mark === "failed before" || mark === "passed before" ? ` (${mark} the change)` : mark === "not a test" ? " (proved by a file, not a test)" : " (couldn't tell whether it failed before the change)";
}

/** The map in a Reviewer's prompt: each criterion, and under it the proofs to check. */
export function evidenceMapForReviewers(map: EvidenceMap): readonly string[] {
  return [
    "The Implementer's evidence map: each acceptance criterion, and the committed files it says prove it. Check that each proof really proves its criterion, and request changes for one that doesn't:",
    ...map.criteria.flatMap((criterion) => [
      `${criterion.number}. ${criterion.text}`,
      ...criterion.proofs.map((proof) => `   - ${proof.path} @ ${proof.commit}${proof.note === undefined ? "" : ` — ${proof.note}`}`),
    ]),
  ];
}

/** The map as Markdown, for the Ticket's landing comment: one numbered line per criterion, with its proofs and how its tests did on the old code. */
export function describeEvidenceMap(map: EvidenceMap, cited?: CitedTests): string {
  return [
    "**Evidence map**",
    "",
    ...map.criteria.map((criterion) => `${criterion.number}. ${criterion.text}${markText(criterion, cited)}: ${criterion.proofs.map(proofText).join("; ")}`),
    ...(cited?.problem === undefined ? [] : ["", cited.problem]),
  ].join("\n");
}
