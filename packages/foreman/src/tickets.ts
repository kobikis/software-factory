/** The Roles a Ticket can carry. The PM Role cuts Tickets; it never works one (ADR-0002). */
export const TICKET_ROLES = ["backend", "frontend", "data", "devops"] as const;

export type TicketRole = (typeof TICKET_ROLES)[number];

/** The tracker label that scopes a Ticket to its Order, so the Order's Frontier is one label query. */
export function orderLabel(orderId: string): string {
  return `order:${orderId}`;
}

/** The tracker label for one of a Ticket's Roles. */
export function roleLabel(role: string): string {
  return `role:${role}`;
}

/** One Ticket as a Ticketing Run proposes it, before the tracker gives it an id. */
export interface ProposedTicket {
  /** The Run's own name for the Ticket, used only to declare blockers. */
  readonly key: string;
  readonly title: string;
  /** Markdown. */
  readonly body: string;
  readonly roles: readonly TicketRole[];
  /** Keys of Tickets earlier in the list. */
  readonly blockedBy: readonly string[];
}

/**
 * Reads the Tickets a Ticketing Run ended with: a JSON array, in a ```json
 * block or on its own, blockers first. Blockers may only name earlier Tickets,
 * which also rules out cycles.
 */
export function parseProposedTickets(text: string): { tickets: ProposedTicket[] } | { error: string } {
  const blocks = [...text.matchAll(/```json\s*\n([\s\S]*?)```/g)].map((match) => match[1]!);
  const source = blocks.at(-1) ?? text;
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return { error: "it didn't end with a JSON array of Tickets." };
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return { error: "it proposed no Tickets." };

  const tickets: ProposedTicket[] = [];
  for (const [index, candidate] of parsed.entries()) {
    const position = `Ticket ${index + 1}`;
    if (typeof candidate !== "object" || candidate === null) return { error: `${position} isn't an object.` };
    const { key, title, body, roles, blockedBy = [] } = candidate as Record<string, unknown>;
    if (typeof key !== "string" || key.trim() === "") return { error: `${position} has no key.` };
    if (tickets.some((ticket) => ticket.key === key)) return { error: `${position} repeats the key ${key}.` };
    if (typeof title !== "string" || title.trim() === "") return { error: `${position} has no title.` };
    if (typeof body !== "string") return { error: `${position} has no body.` };
    if (!Array.isArray(roles) || roles.length === 0 || !roles.every(isTicketRole)) {
      return { error: `${position} needs one or more Roles from ${TICKET_ROLES.join(", ")}.` };
    }
    if (!Array.isArray(blockedBy) || !blockedBy.every((blocker) => tickets.some((ticket) => ticket.key === blocker))) {
      return { error: `${position} is blocked by a Ticket that doesn't come before it.` };
    }
    tickets.push({
      key,
      title: title.trim(),
      body,
      roles: [...new Set(roles)],
      blockedBy: [...new Set(blockedBy as string[])],
    });
  }
  return { tickets };
}

export function isTicketRole(value: unknown): value is TicketRole {
  return (TICKET_ROLES as readonly unknown[]).includes(value);
}
