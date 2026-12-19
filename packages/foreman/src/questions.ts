import type { QuestionItem } from "./inbox.ts";
import { surfacePlace, type OrderView, type Surface, type TicketView } from "./orders.ts";
import type { AgentQuestion } from "./ports/agent-runner.ts";
import { isLens } from "./lenses.ts";

/** The Inbox headline for a Ticket Run's Question: its Implementer's, or a read-only Reviewer's or Lens's (`reviewer`). */
export function questionTitle(role: string, ticket: TicketView, reviewer = false, name = `#${ticket.id}`): string {
  const who = !reviewer ? "Implementer" : isLens(role) ? "Lens" : "Reviewer";
  return `Answer the ${role.toUpperCase()} ${who} on Ticket ${name}: ${ticket.title}`;
}

/** The Question as a tracker comment on its Ticket, so the Ticket's history holds it. */
export function questionComment(item: Pick<QuestionItem, "preamble" | "questions">): string {
  return [
    "**The Implementer is stuck and asked the owner:**",
    ...(item.preamble ? ["", item.preamble] : []),
    "",
    ...numbered(item.questions),
  ].join("\n");
}

/** The owner's answer as a tracker comment on the Ticket. */
export function answerComment(text: string, from: Surface): string {
  return `**The owner answered (via ${surfacePlace(from)}):**\n\n${text}`;
}

function numbered(questions: readonly AgentQuestion[]): string[] {
  return questions.map(({ question, recommendedAnswer }, index) => {
    const recommended = recommendedAnswer === undefined ? "" : ` _(recommended: ${recommendedAnswer})_`;
    return `${index + 1}. ${question}${recommended}`;
  });
}

/**
 * True when nothing in the Order can move until the owner answers: every
 * remaining Ticket waits on a Question itself, or on the owner's decision on
 * one of its Runs' MCP calls (`waitsOnAsk`, an Ask item), or is blocked
 * behind Tickets that do. A Ticket working, Ready for a free Run, or failed
 * keeps the Order going.
 */
export function waitsOnlyOnQuestions(order: OrderView, waitsOnAsk: (ticketId: string) => boolean = () => false): boolean {
  const remaining = order.tickets.filter((ticket) => ticket.state !== "Done");
  const waits = (ticket: TicketView) => ticket.state === "NeedsInfo" || ((ticket.state === "Running" || ticket.state === "InReview") && waitsOnAsk(ticket.id));
  return remaining.some(waits) && remaining.every((ticket) => waits(ticket) || ticket.state === "Blocked");
}
