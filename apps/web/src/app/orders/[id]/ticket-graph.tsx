import type { TicketView } from "@software-factory/foreman";
import { tokenBreakdown, tokens, usd } from "../../cost-format";

/**
 * The Order's Tickets as a graph: one column per wave, where a Ticket sits one
 * column right of its last blocker. Each card names its blockers, so the edges
 * read left to right. States come straight from the Foreman.
 */
export function TicketGraph({ tickets }: { tickets: readonly TicketView[] }) {
  const done = tickets.filter((ticket) => ticket.state === "Done").length;
  const waves = toWaves(tickets);

  return (
    <section aria-labelledby="tickets-heading">
      <h2 id="tickets-heading">Tickets</h2>
      <p className="status" data-testid="tickets-progress">
        {done} of {tickets.length} done
      </p>
      <div className="ticket-graph">
        {waves.map((wave, index) => (
          <ol key={index} className="ticket-wave" aria-label={`Wave ${index + 1}`}>
            {wave.map((ticket) => (
              <li key={ticket.id} className={`ticket ticket-${ticket.state.toLowerCase()}`} aria-label={`Ticket #${ticket.id}`}>
                <span className="ticket-head">
                  <span className="ticket-id">#{ticket.id}</span>
                  <span className="ticket-state" data-testid="ticket-state">
                    {ticket.state}
                  </span>
                </span>
                <strong className="ticket-title">{ticket.title}</strong>
                <span className="ticket-roles">
                  {ticket.roles.map((role) => (
                    <span key={role} className="role">
                      {role}
                    </span>
                  ))}
                </span>
                {ticket.cost && (
                  <span className="ticket-cost" title={tokenBreakdown(ticket.cost)}>
                    {usd(ticket.cost.estimatedUsd)} · {tokens(ticket.cost)}
                  </span>
                )}
                {ticket.state === "Retrying" && ticket.retryAt && (
                  <span className="ticket-retry">
                    Next attempt at <time dateTime={ticket.retryAt}>{new Date(ticket.retryAt).toLocaleTimeString()}</time>
                  </span>
                )}
                {ticket.blockedBy.length > 0 && (
                  <span className="ticket-blockers">Blocked by {ticket.blockedBy.map((id) => `#${id}`).join(", ")}</span>
                )}
              </li>
            ))}
          </ol>
        ))}
      </div>
    </section>
  );
}

/** Groups Tickets by how many blockers deep they are. Blockers outside the Order are ignored. */
function toWaves(tickets: readonly TicketView[]): TicketView[][] {
  const byId = new Map(tickets.map((ticket) => [ticket.id, ticket]));
  const depths = new Map<string, number>();
  const depth = (ticket: TicketView, seen: ReadonlySet<string>): number => {
    const known = depths.get(ticket.id);
    if (known !== undefined) return known;
    const blockers = ticket.blockedBy.flatMap((id) => {
      const blocker = byId.get(id);
      return blocker && !seen.has(id) ? [blocker] : [];
    });
    const value = Math.max(-1, ...blockers.map((blocker) => depth(blocker, new Set([...seen, ticket.id])))) + 1;
    depths.set(ticket.id, value);
    return value;
  };
  const waves: TicketView[][] = [];
  for (const ticket of tickets) (waves[depth(ticket, new Set([ticket.id]))] ??= []).push(ticket);
  return waves.filter((wave) => wave !== undefined);
}
