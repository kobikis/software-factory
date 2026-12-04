import type { QuestionItem } from "./inbox.ts";
import type { OrderView, Surface, TicketView } from "./orders.ts";
import type { AgentQuestion } from "./ports/agent-runner.ts";

/**
 * The tracker label on a Ticket whose Run waits on the owner's answer. It
 * follows the triage labels (docs/agents/triage-labels.md) and Sandcastle's
 * proposed ask-a-human pattern, so other tools read it the same way.
 */
export const NEEDS_INFO = "needs-info";

const SURFACE_NAMES: Record<Surface, string> = { slack: "Slack", ui: "the UI" };

/** The Inbox headline for an Implementer's Question about a Ticket. */
export function questionTitle(role: string, ticket: TicketView): string {
  return `Answer the ${role.toUpperCase()} Implementer on Ticket #${ticket.id}: ${ticket.title}`;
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
  return `**The owner answered (via ${SURFACE_NAMES[from]}):**\n\n${text}`;
}

function numbered(questions: readonly AgentQuestion[]): string[] {
  return questions.map(({ question, recommendedAnswer }, index) => {
    const recommended = recommendedAnswer === undefined ? "" : ` _(recommended: ${recommendedAnswer})_`;
    return `${index + 1}. ${question}${recommended}`;
  });
}

/**
 * True when nothing in the Order can move until the owner answers: every
 * remaining Ticket waits on a Question itself, or is blocked behind Tickets
 * that do. A Ticket working, Ready for a free Run, or failed keeps the Order going.
 */
export function waitsOnlyOnQuestions(order: OrderView): boolean {
  const remaining = order.tickets.filter((ticket) => ticket.state !== "Done");
  return (
    remaining.some((ticket) => ticket.state === "NeedsInfo") &&
    remaining.every((ticket) => ticket.state === "NeedsInfo" || ticket.state === "Blocked")
  );
}
