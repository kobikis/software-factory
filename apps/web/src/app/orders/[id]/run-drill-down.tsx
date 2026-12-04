import type { FinishCheck, OrderView, RunActivityEntry, RunSupervision, RunView } from "@software-factory/foreman";
import { SUPERVISOR_CHECKS } from "@software-factory/foreman/client";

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
  // A Run that failed to start its sandbox is started again as the same attempt, pass or review; it's named apart.
  const sandboxFailed = run.status === "SandboxFailed" ? ", sandbox failed to start" : "";
  if (run.reviewer) return `${attempt}, ${run.role} review${sandboxFailed}`;
  const pass =
    earlier.filter(
      (candidate) => !candidate.reviewer && candidate.status !== "SandboxFailed" && (candidate.attempt ?? 1) === (run.attempt ?? 1),
    ).length + 1;
  return `${pass === 1 ? attempt : `${attempt}, pass ${pass}`}${sandboxFailed}`;
}

function RunItem({ run, name }: { run: RunView; name: string }) {
  const activity = run.activity ?? [];
  return (
    <li className={`run run-${run.status.toLowerCase()}`} aria-label={name}>
      <span className="run-head">
        <strong>{name}</strong>
        <span className="role">{run.role}</span>
        <span className="run-status" data-testid="run-status">
          {run.status === "SandboxFailed" ? "Sandbox failed to start" : run.status}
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
        ) : run.status === "SandboxFailed" ? (
          <p className="run-interruption">Sandbox failed to start, not a failed attempt: {run.failure}</p>
        ) : (
          <p className="run-failure">{run.failure}</p>
        ))}
      {run.finishCheck && <FinishCheckResult check={run.finishCheck} />}
      {run.supervision && <Supervision supervision={run.supervision} />}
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
    case "finishCheck":
      return finishCheckText(entry.check);
  }
}

/** One line on a finish check: the Target Repo's tests when the Implementer said it was done. */
function finishCheckText(check: FinishCheck): string {
  const command = check.command === undefined ? "" : ` (${check.command})`;
  switch (check.outcome) {
    case "passed":
      return `Finish check passed: the tests pass${command}.`;
    case "skipped":
      return `Finish check skipped: ${check.reason ?? "no test command."}`;
    case "failed": {
      const how = check.timedOut === true ? "ran past their time limit" : "fail";
      const next =
        check.continuation === undefined ? "The tests are still failing." : `The agent keeps working (continuation ${check.continuation} of 2).`;
      return `Finish check failed: the tests ${how}${command}. ${next}`;
    }
  }
}

/** The Run's latest finish check, with the tail of a failing run's output. */
function FinishCheckResult({ check }: { check: FinishCheck }) {
  return (
    <div className={`finish-check finish-check-${check.outcome}`} data-testid="run-finish-check">
      <p className="status">{finishCheckText(check)}</p>
      {check.output && (
        <details>
          <summary>Test output (the end)</summary>
          <pre>{check.output}</pre>
        </details>
      )}
    </div>
  );
}

const INTERVENTION_LABELS = { steer: "Steered", stop: "Stopped", ask: "Asked the owner" } as const;

/** What the Supervisor made of the Run: its latest scores, and each steer, stop or Question with its reason. */
function Supervision({ supervision }: { supervision: RunSupervision }) {
  const latest = supervision.latest;
  return (
    <div className="supervision" data-testid="run-supervision">
      {supervision.interventions.length > 0 && (
        <ol className="supervisor-interventions" aria-label="Supervisor interventions">
          {supervision.interventions.map((intervention, index) => (
            <li key={index} data-testid="supervisor-intervention">
              <time dateTime={intervention.at}>{new Date(intervention.at).toLocaleTimeString()}</time> Supervisor:{" "}
              {INTERVENTION_LABELS[intervention.action]}. {intervention.reason}
            </li>
          ))}
        </ol>
      )}
      {supervision.off && <p className="status">Supervisor: {supervision.off}</p>}
      {latest && (
        <details>
          <summary>
            Supervisor, last assessed at {new Date(latest.at).toLocaleTimeString()} ({supervision.assessments}{" "}
            {supervision.assessments === 1 ? "assessment" : "assessments"})
          </summary>
          {latest.scores ? (
            <dl className="supervisor-scores" data-testid="supervisor-scores">
              {SUPERVISOR_CHECKS.map((check) => (
                <div key={check}>
                  <dt>{check.replaceAll("_", " ")}</dt>
                  <dd>{latest.scores![check].toFixed(2)}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="status">{latest.reason}</p>
          )}
          {latest.omitted.length > 0 && <p className="status">Left out: {latest.omitted.join("; ")}</p>}
        </details>
      )}
    </div>
  );
}
