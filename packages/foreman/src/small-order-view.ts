import type { OrderView } from "./orders.ts";
import type { ProposedTicket } from "./tickets.ts";

/**
 * A small Order (ADR-0026) in the words every Surface and the Dossier use.
 * Plain values only, so browser code can import them from
 * `@software-factory/foreman/client`.
 */

/** Says that the Order was planned as a small one, from its spec Gate on; undefined for any other Order. */
export function smallOrderText(order: Pick<OrderView, "planning">): string | undefined {
  return order.planning === "small" ? "Planned as a small Order: its first spec and Ticket came from one PM Run." : undefined;
}

/** A small Order's spec Gate: the heading over its Ticket, what approving does, and what the planned Ticket is beside its title and text. */
export function plannedTicketText({ roles, risk, areas }: Pick<ProposedTicket, "roles" | "risk" | "areas">): {
  readonly heading: string;
  readonly lead: string;
  readonly facts: readonly { readonly label: string; readonly value: string }[];
} {
  return {
    heading: "Small Order: its one Ticket",
    lead: "Approving the spec approves this Ticket too, and building it starts with no further PM Run. Its work gets no Role Reviewer; the Verifier still checks it before the merge Gate.",
    facts: [
      { label: "Roles", value: roles.join(", ") },
      { label: "Risk", value: risk },
      { label: "Areas", value: areas.length === 0 ? "none named" : areas.join(", ") },
    ],
  };
}
