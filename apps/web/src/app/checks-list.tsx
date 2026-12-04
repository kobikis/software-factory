import type { Check } from "@software-factory/foreman";

/** A PR's Checks, each linked to its details when the host gave a link. */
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
        </li>
      ))}
    </ul>
  );
}
