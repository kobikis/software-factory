import type { OrderView, RunActivityEntry, RunView } from "@software-factory/foreman";

/**
 * Every Run the Order started, grouped by what it worked on: the PM's Runs,
 * then each Ticket's attempts in order, each with its outcome and its latest
 * activity. Everything comes straight from the Foreman's Run views.
 */
export function RunDrillDown({ order }: { order: OrderView }) {
  if (order.runs.length === 0) return null;
  const pmRuns = order.runs.filter((run) => run.ticketId === undefined);
  const ticketGroups = order.tickets
    .map((ticket) => ({ ticket, runs: order.runs.filter((run) => run.ticketId === ticket.id) }))
    .filter((group) => group.runs.length > 0);

  return (
    <section aria-labelledby="runs-heading">
      <h2 id="runs-heading">Runs</h2>
      {pmRuns.length > 0 && (
        <RunGroup label="Order phases (PM)">
          {pmRuns.map((run, index) => (
            <RunItem key={run.id} run={run} name={`PM Run ${index + 1}`} />
          ))}
        </RunGroup>
      )}
      {ticketGroups.map(({ ticket, runs }) => (
        <RunGroup key={ticket.id} label={`Ticket #${ticket.id}: ${ticket.title}`}>
          {runs.map((run, index) => (
            <RunItem key={run.id} run={run} name={ticketRunName(run, runs.slice(0, index))} />
          ))}
        </RunGroup>
      ))}
    </section>
  );
}

function RunGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="run-group">
      <h3>{label}</h3>
      <ol className="runs" aria-label={`Runs for ${label}`}>
        {children}
      </ol>
    </div>
  );
}

/**
 * "Attempt 2" for an attempt's first Implementer Run, "Attempt 2, pass 2" for
 * a later pass after its Reviewers' findings, "Attempt 2, backend review" for a Reviewer.
 */
function ticketRunName(run: RunView, earlier: readonly RunView[]): string {
  const attempt = `Attempt ${run.attempt ?? 1}`;
  if (run.reviewer) return `${attempt}, ${run.role} review`;
  const pass = earlier.filter((candidate) => !candidate.reviewer && (candidate.attempt ?? 1) === (run.attempt ?? 1)).length + 1;
  return pass === 1 ? attempt : `${attempt}, pass ${pass}`;
}

function RunItem({ run, name }: { run: RunView; name: string }) {
  const activity = run.activity ?? [];
  return (
    <li className={`run run-${run.status.toLowerCase()}`} aria-label={name}>
      <span className="run-head">
        <strong>{name}</strong>
        <span className="role">{run.role}</span>
        <span className="run-status" data-testid="run-status">
          {run.status}
        </span>
      </span>
      {run.verdict && (
        <p className="status" data-testid="run-verdict">
          {run.verdict === "Passed" ? "Passed review" : "Requested changes"}
        </p>
      )}
      {run.failure &&
        (run.status === "Interrupted" ? (
          <p className="run-interruption">Interrupted, not a failed attempt: {run.failure}</p>
        ) : (
          <p className="run-failure">{run.failure}</p>
        ))}
      {activity.length === 0 ? (
        <p className="status">No activity reported.</p>
      ) : (
        <details>
          <summary>
            Activity ({activity.length}
            {run.lastActivityAt && <>, last at {new Date(run.lastActivityAt).toLocaleTimeString()}</>})
          </summary>
          <ol className="run-activity" aria-label={`${name} activity`}>
            {activity.map((entry, index) => (
              <li key={index}>
                <time dateTime={entry.at}>{new Date(entry.at).toLocaleTimeString()}</time> {describe(entry)}
              </li>
            ))}
          </ol>
        </details>
      )}
    </li>
  );
}

function describe(entry: RunActivityEntry): string {
  switch (entry.kind) {
    case "text":
      return entry.text;
    case "toolCall":
      return `${entry.name} ${entry.args}`.trimEnd();
  }
}
