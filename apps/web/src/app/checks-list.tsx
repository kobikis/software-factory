import type { Check } from "@software-factory/foreman";

/**
 * A PR's Checks, each linked to its details when the host gave a link. A
 * Check the factory ran itself (a Local repo's `local tests`) shows why it
 * failed and the end of its output.
 */
export function ChecksList({ checks }: { checks: readonly Check[] }) {
  if (checks.length === 0) return <p data-testid="checks">No Checks on this repo.</p>;
  return (
    <ul className="checks" aria-label="Checks" data-testid="checks">
      {checks.map((check) => (
        <li key={check.name} className={`check check-${check.state}`}>
          {check.url ? (
            <a href={check.url} target="_blank" rel="noreferrer">
              {check.name}
            </a>
          ) : (
            check.name
          )}
          : <span data-testid="check-state">{check.state}</span>
          {check.reason && <p data-testid="check-reason">{check.reason}</p>}
          {check.output && (
            <details open={check.state === "failed"}>
              <summary>Output</summary>
              <pre className="spec" data-testid="check-output">
                {check.output}
              </pre>
            </details>
          )}
        </li>
      ))}
    </ul>
  );
}
