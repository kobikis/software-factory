import type { ReviewVerdict } from "./orders.ts";
import { plural } from "./text.ts";

/**
 * Verdicts that match their findings: a Reviewer marks each finding
 * `[blocking]` or `[non-blocking]`, and a verdict that contradicts its
 * findings (changes requested without a blocking finding, or the work passed
 * with one) gets the Reviewer asked once more, then counts as a failed review.
 */

/** How a Reviewer marks a finding the work can't land with. */
export const BLOCKING_MARK = "[blocking]";
/** How a Reviewer marks a finding the Implementer may leave. */
export const NON_BLOCKING_MARK = "[non-blocking]";

/** A finding: a top-level list item, numbered or bulleted. */
const FINDING = /^ ?(?:\d+[.)]|[-*+])\s+(.*)$/;

/** How many of the findings block the work. An unmarked finding blocks under a "changes" verdict and doesn't under "pass". */
export function blockingFindings(findings: string, verdict: ReviewVerdict): number {
  let blocking = 0;
  for (const line of findings.split("\n")) {
    const item = FINDING.exec(line)?.[1]?.toLowerCase();
    if (item === undefined) continue;
    if (item.includes(BLOCKING_MARK)) blocking++;
    else if (!item.includes(NON_BLOCKING_MARK) && !item.includes("[nit]") && verdict === "ChangesRequested") blocking++;
  }
  return blocking;
}

/** The findings marked as ones the Implementer may leave: each one's first line, without its mark. */
export function nonBlockingFindings(findings: string): readonly string[] {
  return findings.split("\n").flatMap((line) => {
    const item = FINDING.exec(line)?.[1];
    if (item === undefined || !/\[(?:non-blocking|nit)\]/i.test(item)) return [];
    const text = item.replace(/\**\[(?:non-blocking|nit)\]\**:?/gi, "").trim();
    return text === "" ? [] : [text];
  });
}

/** How the verdict contradicts its findings, e.g. "it requested changes without a blocking finding", or undefined if it doesn't. */
export function verdictContradiction(review: { readonly verdict: ReviewVerdict; readonly findings: string }): string | undefined {
  const blocking = blockingFindings(review.findings, review.verdict);
  if (review.verdict === "ChangesRequested" && blocking === 0) return "it requested changes without a blocking finding";
  if (review.verdict === "Passed" && blocking > 0) return `it passed the work with ${plural(blocking, "blocking finding")}`;
  return undefined;
}

/** What a Reviewer's prompt says about marking findings. */
export const FINDING_MARKS = `Start each finding with ${BLOCKING_MARK} if the work can't land until it's fixed, or ${NON_BLOCKING_MARK} if the Implementer may leave it. Requesting changes needs at least one ${BLOCKING_MARK} finding, and passing the work allows none: a verdict that contradicts its findings is asked again once, then counts as a failed review.`;
