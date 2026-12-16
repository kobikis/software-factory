import type { OrderView, ProposedRepo } from "./orders.ts";

const OPEN_TAG = "<proposed-repo>";
const CLOSE_TAG = "</proposed-repo>";

/** What the grilling PM is asked for on top of grilling, while the Order's Target Repos may still change. */
export const PROPOSED_REPO_REQUEST = [
  "If the change also needs a repo that isn't a Target Repo of this Order, you may propose adding it, at most one per round:",
  `put ${OPEN_TAG}owner/name: why the change needs it${CLOSE_TAG} in the message that asks the round's questions.`,
  "The owner accepts or declines it with their answers; it is added only if they accept.",
].join("\n");

/**
 * Takes the proposed Target Repo out of a grilling round's lead-in. The rest
 * is what the owner sees. Only the first block counts; any later one is
 * dropped too. `owner/name: why` (or `owner/name why`).
 */
export function takeProposedRepo(text: string): { readonly rest: string; readonly proposed?: ProposedRepo } {
  const start = text.indexOf(OPEN_TAG);
  if (start === -1) return { rest: text };
  const end = text.indexOf(CLOSE_TAG, start);
  const body = text.slice(start + OPEN_TAG.length, end === -1 ? undefined : end).trim();
  const after = end === -1 ? "" : text.slice(end + CLOSE_TAG.length);
  const rest = takeProposedRepo(`${text.slice(0, start)}${after}`).rest.trim();
  const [, repo = "", why = ""] = /^(\S+?):?(?:\s+([\s\S]*))?$/.exec(body) ?? [];
  if (repo === "") return { rest };
  const reason = why.replace(/^[:\-–—\s]+/, "").trim();
  return { rest, proposed: { targetRepo: repo, ...(reason !== "" && { reason }) } };
}

/** The proposed Target Repo of the grilling round the Order waits on the owner's answer to, if it has one. */
export function proposedRepoOf(order: OrderView): ProposedRepo | undefined {
  if (!order.awaitingAnswer) return undefined;
  return order.conversation.findLast((message) => message.round !== undefined)?.round?.proposedRepo;
}

/**
 * Whether the Order's Target Repos are fixed: once its spec Gate is
 * approved, which starts its Dossier and then cuts its Tickets. A merge Gate
 * rejected back to grilling finds them fixed.
 */
export function targetReposFixed(order: OrderView): boolean {
  return order.dossier !== undefined || order.tickets.length > 0;
}
