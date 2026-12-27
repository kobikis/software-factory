import type { HoldoutScenario } from "./holdout.ts";
import type { OrderView } from "./orders.ts";
import { takeProposedRepo } from "./proposed-repo.ts";
import { parseProposedTickets, type ProposedTicket } from "./tickets.ts";

/**
 * Small Orders (ADR-0026): when the grilling PM judges that one Implementer
 * can finish the request as one Ticket, its last message carries a short spec
 * and that Ticket. The rules here decide whether the plan is used; one that
 * isn't sends the Order to the to-spec Run, as if no plan had been given.
 */
export interface SmallOrderPlan {
  /** Markdown, starting with its title. */
  readonly spec: string;
  readonly ticket: ProposedTicket;
}

const OPEN_TAG = "<small-order>";
const CLOSE_TAG = "</small-order>";

/** Why the Order can't be planned as small, whatever its plan says; undefined while it can. */
function ruledOut(order: OrderView): string | undefined {
  if (order.targetRepos.length !== 1) return "the Order changes several Target Repos.";
  // Not after a rejected or an approved spec, nor for an Order from before small Orders.
  if (order.planning !== "undecided") return "only an Order's first plan can be a small one.";
  return undefined;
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
    OPEN_TAG,
    "# Title",
    "",
    "the short spec, in markdown",
    "",
    "```json",
    "[the one Ticket]",
    "```",
    CLOSE_TAG,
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
  const start = text.indexOf(OPEN_TAG);
  const end = text.indexOf(CLOSE_TAG, Math.max(start, 0));
  if (start === -1 && end === -1) return { rest: text };
  const before = start === -1 ? "" : text.slice(0, start);
  const after = end === -1 ? "" : text.slice(end + CLOSE_TAG.length);
  const rest = takeSmallOrderPlan(`${before}${after}`).rest.trim();
  if (start === -1) return { rest, written: { problem: "its block has no beginning." } };
  if (end === -1) return { rest, written: { problem: "its block has no end." } };
  return { rest, written: { text: text.slice(start + OPEN_TAG.length, end).trim() } };
}

/**
 * Reads the plan and checks it against the rules for a small Order. `said` is
 * the PM's whole message without its Holdout Scenarios, and `scenarios` are
 * the Order's. Refused with the reason, a sentence for the owner.
 */
export function readSmallOrderPlan(
  order: OrderView,
  written: WrittenPlan,
  said: string,
  scenarios: readonly HoldoutScenario[],
): { readonly plan: SmallOrderPlan } | { readonly refused: string } {
  const refused = ruledOut(order);
  if (refused !== undefined) return { refused };
  if (takeProposedRepo(said).proposed !== undefined || repoLeftUnanswered(order)) {
    return { refused: "the PM also proposed another Target Repo, which you haven't answered." };
  }
  if ("problem" in written) return { refused: written.problem };
  // The Ticket is in the last ```json block, as parseProposedTickets reads it; the spec is what comes before.
  const ticketsAt = [...written.text.matchAll(/```json\s*\n/g)].at(-1)?.index ?? written.text.length;
  const spec = written.text.slice(0, ticketsAt).trim();
  if (spec === "") return { refused: "it has no spec." };
  const parsed = parseProposedTickets(written.text.slice(ticketsAt), { targetRepos: order.targetRepos });
  if ("error" in parsed) return { refused: parsed.error };
  const [ticket, ...more] = parsed.tickets;
  if (ticket === undefined || more.length > 0) return { refused: `it has ${parsed.tickets.length} Tickets, and a small Order has one.` };
  if (ticket.risk === "high") return { refused: "its Ticket is high risk." };
  const implementersRead = plain([spec, ticket.title, ticket.body].join("\n"));
  if (scenarios.some((scenario) => implementersRead.includes(plain(scenario.text)))) {
    return { refused: "it repeats a Holdout Scenario, which Implementers must never see." };
  }
  return { plan: { spec, ticket } };
}

/** Whether the latest Target Repo the PM proposed never got the owner's answer, e.g. because its grilling was cut off. */
function repoLeftUnanswered(order: OrderView): boolean {
  const proposed = order.conversation.findLastIndex((message) => message.round?.proposedRepo !== undefined);
  return proposed !== -1 && !order.conversation.slice(proposed + 1).some((message) => message.author === "Owner");
}

function plain(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}
