import type { OrderView, SmallOrderPlan, TicketView } from "./orders.ts";
import { takeProposedRepo } from "./proposed-repo.ts";
import { takeTaggedBlock } from "./tagged-block.ts";
import { parseProposedTickets, ticketsBlock } from "./tickets.ts";

/**
 * Small Orders (ADR-0026): when the grilling PM judges that one Implementer
 * can finish the request as one Ticket, its last message carries a short spec
 * and that Ticket. The rules here decide whether the plan is used; one that
 * isn't sends the Order to the to-spec Run, as if no plan had been given.
 */

const TAG = "small-order";

/** Why the Order can't be planned as small, whatever its plan says; undefined while it can. */
function ruledOut(order: OrderView): string | undefined {
  if (order.targetRepos.length !== 1) return "the Order changes several Target Repos.";
  // Not after a rejected or an approved spec, nor for an Order from before small Orders.
  if (order.planning !== "undecided") return "only an Order's first plan can be a small one.";
  return undefined;
}

/**
 * The Roles whose Reviewers judge the Ticket's work: all of the Ticket's,
 * except for the one a small Order was planned with, which gets none. The
 * Order's later Tickets, cut because that one's work wasn't enough, get theirs.
 * Lenses are chosen apart from this (lens-routing.ts), for every Ticket alike.
 */
export function reviewingRoles(order: Pick<OrderView, "planning" | "tickets">, ticket: Pick<TicketView, "id" | "roles">): readonly string[] {
  return order.planning === "small" && order.tickets[0]?.id === ticket.id ? [] : ticket.roles;
}

/** Whether the grilling PM is offered to plan the Order as a small one. */
export function mayBeSmall(order: OrderView): boolean {
  return ruledOut(order) === undefined;
}

/**
 * What the grilling PM of an Order that may be small is asked for on top of
 * grilling. `ticketRules` and `ticketShape` are what a Ticketing Run is told
 * of its Tickets, since the one Ticket is read the same way.
 */
export function smallOrderRequest(ticketRules: readonly string[], ticketShape: string): string {
  return [
    "Also judge whether this is a small Order: one that one Implementer can finish as one Ticket in one sitting. Several files, or a medium risk, don't rule it out. High-risk work does, and so does a change to another repo.",
    "Being small is no reason to leave a question open: grill the owner first, as you would for any Order.",
    "If it is small, plan it yourself, in the same final message, before the Holdout Scenarios, in one block:",
    `<${TAG}>`,
    "# Title",
    "",
    "the short spec, in markdown",
    "",
    "```json",
    "[the one Ticket]",
    "```",
    `</${TAG}>`,
    "Keep the spec short, but let it say what changes, the acceptance criteria, what is out of scope, and where the tests go. The Ticket's body holds what its Implementer needs.",
    "Never repeat or hint at a Holdout Scenario in the spec or the Ticket: Implementers read both.",
    ...ticketRules,
    `The block holds exactly one Ticket, as a JSON array of one, with no "blockedBy": ${ticketShape}`,
    "The owner approves the spec and the Ticket together, and building starts at once, so don't ask them to approve anything here.",
    "If the Order isn't small, leave the block out: later Runs write its spec and cut its Tickets.",
  ].join("\n");
}

/** A small Order's plan as the PM wrote it, not read yet. */
export type WrittenPlan = { readonly text: string } | { readonly problem: string };

/**
 * Takes the small Order's plan out of the grilling PM's words, from which the
 * Holdout Scenarios are already gone. The rest is what the owner sees:
 * whatever was in the block never reaches it, even when a tag is missing.
 * Only the first block counts; any later one is dropped too.
 */
export function takeSmallOrderPlan(text: string): { readonly rest: string; readonly written?: WrittenPlan } {
  const { rest, block } = takeTaggedBlock(text, TAG);
  if (block === undefined) return { rest };
  return { rest, written: block.missing === undefined ? { text: block.body } : { problem: `its block has no ${block.missing}.` } };
}

/**
 * Reads the plan and checks it against the rules for a small Order. `said` is
 * the PM's whole message without its Holdout Scenarios, and `hidden` are the
 * texts of the Order's, undefined when they can't all be known. Refused with
 * the reason, a sentence for the owner.
 */
export function readSmallOrderPlan(
  order: OrderView,
  written: WrittenPlan,
  said: string,
  hidden: readonly string[] | undefined,
): { readonly plan: SmallOrderPlan } | { readonly refused: string } {
  const refused = ruledOut(order);
  if (refused !== undefined) return { refused };
  if (takeProposedRepo(said).proposed !== undefined || repoLeftUnanswered(order)) {
    return { refused: "the PM also proposed another Target Repo, which you haven't answered." };
  }
  if ("problem" in written) return { refused: written.problem };
  const block = ticketsBlock(written.text);
  const spec = (block?.before ?? written.text).trim();
  if (spec === "") return { refused: "it has no spec." };
  const parsed = parseProposedTickets(block?.json ?? "", { targetRepos: order.targetRepos });
  if ("error" in parsed) return { refused: parsed.error };
  const [ticket, ...more] = parsed.tickets;
  if (ticket === undefined || more.length > 0) return { refused: `it has ${parsed.tickets.length} Tickets, and a small Order has one.` };
  if (ticket.risk === "high") return { refused: "its Ticket is high risk." };
  if (hidden === undefined) return { refused: "the Holdout Scenarios couldn't be read, so nothing shows that it doesn't repeat one." };
  const implementersRead = plain([spec, ticket.title, ticket.body].join("\n"));
  if (hidden.some((scenario) => implementersRead.includes(plain(scenario)))) {
    return { refused: "it repeats a Holdout Scenario, which Implementers must never see." };
  }
  return { plan: { spec, ticket } };
}

/** Whether the latest Target Repo the PM proposed never got the owner's answer, e.g. because its grilling was cut off. */
function repoLeftUnanswered(order: OrderView): boolean {
  const proposed = order.conversation.findLastIndex((message) => message.round?.proposedRepo !== undefined);
  return proposed !== -1 && !order.conversation.slice(proposed + 1).some((message) => message.author === "Owner");
}

/** Only the letters and digits of `text`, in lower case: a link's address goes too, as markdown marks, punctuation and spacing do. */
function plain(text: string): string {
  return text
    .replace(/\]\([^)]*\)/g, "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "");
}
