import type { InboxItem } from "./inbox.ts";
import type { BrainLesson } from "./lessons.ts";
import type { OrderView, RunView } from "./orders.ts";
import { RETRO_ROLE } from "./phase-roles.ts";

/**
 * Retiring lessons: the Retro proposes to delete a Brain lesson that is
 * fixed, repeated by another or contradicted, so the ones that still matter
 * reach the Runs they are for. The owner approves each one. Pure.
 */

/** The most lessons one Order's Retro may propose to retire. */
export const RETIREMENTS_PER_ORDER = 3;

/** Asks the Retro for the lessons to retire, or nothing when the Brain has none. */
export function retireRequest(lessons: readonly BrainLesson[]): string[] {
  if (lessons.length === 0) return [];
  return [
    "### Lessons to retire",
    "",
    "A Run is given only a few lessons, so one that no longer helps keeps a useful one out. Propose retiring a lesson listed in this prompt when the problem it describes is fixed, when another lesson already says the same, or when it contradicts one that is right:",
    '<brain-proposal>{"kind": "lesson", "retires": "<lesson id>", "text": "why, with the evidence"}</brain-proposal>',
    "First read its page in the Brain (`lessons/<lesson id>.md`, with read_brain_page), and the other lesson's when there is one. Say in the text which of the three it is, with the evidence: what fixed it, or the id of the other lesson. If two lessons contradict each other and you can't tell which is right, leave both and say so in the retro.",
    `Propose at most ${RETIREMENTS_PER_ORDER}. Approving one deletes the lesson from the Brain.`,
    "",
  ];
}

/** Why the Run can't propose to retire the lesson, if it can't. `items` are the open Inbox items and the recently resolved ones. */
export function retirementRefusal(lessonId: string, order: OrderView, run: RunView, items: readonly InboxItem[]): string | undefined {
  if (run.role !== RETRO_ROLE) return "only the Retro may propose to retire a lesson";
  const retirements = items.flatMap((item) => (item.kind === "BrainChange" && item.proposal.kind === "lesson" && item.proposal.retires !== undefined ? [{ item, lessonId: item.proposal.retires }] : []));
  if (retirements.some((waiting) => waiting.lessonId === lessonId && !waiting.item.resolution)) return `the lesson ${lessonId} already waits in the Inbox to be retired`;
  if (retirements.filter(({ item }) => item.orderId === order.id).length >= RETIREMENTS_PER_ORDER) {
    return `it can't retire ${lessonId} too: a Retro proposes at most ${RETIREMENTS_PER_ORDER} lessons to retire in one Order`;
  }
  return undefined;
}
