import type { TicketView } from "@software-factory/foreman";

/** What each Ticket's Run landed on the Order's Integration Branch, Ticket by Ticket. */
export function TicketCommits({
  integrationBranch,
  tickets,
}: {
  integrationBranch: string;
  tickets: readonly TicketView[];
}) {
  return (
    <section aria-labelledby="commits-heading">
      <h2 id="commits-heading">Commits</h2>
      <p className="status">
        Integration Branch: <code>{integrationBranch}</code>
      </p>
      {tickets.map((ticket) => (
        <div key={ticket.id} className="ticket-commits" data-testid="ticket-commits">
          <h3>
            #{ticket.id} {ticket.title}
          </h3>
          {ticket.commits && ticket.commits.length > 0 ? (
            <ol className="commits" aria-label={`Commits of Ticket #${ticket.id}`}>
              {ticket.commits.map((commit) => (
                <li key={commit.sha}>
                  <code title={commit.sha}>{commit.sha.slice(0, 7)}</code> {commit.subject}
                </li>
              ))}
            </ol>
          ) : (
            <p className="status">{ticket.state === "Done" ? "Landed no commits." : "Nothing landed yet."}</p>
          )}
        </div>
      ))}
    </section>
  );
}
