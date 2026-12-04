import type { HoldoutView, VerifyingRound } from "@software-factory/foreman";
import Link from "next/link";
import { EvidenceFiles } from "../../evidence-files";

/**
 * The Order's Holdout Scenarios as Verifying judged them: the latest round's
 * pass rate and each scenario's evidence, with earlier rounds folded away.
 * The scenarios' text stays on their Brain page.
 */
export function HoldoutResults({ holdout }: { holdout: HoldoutView }) {
  const judged = holdout.rounds.filter((round) => round.results !== undefined);
  const latest = judged.at(-1);
  const pending = holdout.rounds.at(-1)?.results === undefined ? holdout.rounds.at(-1) : undefined;

  return (
    <section aria-labelledby="holdout-heading">
      <h2 id="holdout-heading">Holdout Scenarios</h2>
      <p>
        <span data-testid="holdout-pass-rate">
          {latest ? `${passCount(latest)} of ${latest.results!.length} pass` : `${holdout.scenarioCount} not verified yet`}
        </span>
        {latest && ` in Verifying round ${latest.number}`}
        {pending &&
          (pending.retryAt === undefined
            ? ` · the Verifier is checking round ${pending.number}…`
            : ` · the Verifier failed round ${pending.number} ${pending.failures ?? 1}×; retrying…`)}
        {" · "}
        <Link href={`/brain/${holdout.path}`}>Scenarios in the Brain</Link>
      </p>
      {latest && <RoundResults round={latest} />}
      {judged.slice(0, -1).reverse().map((round) => (
        <details key={round.number}>
          <summary>
            Round {round.number}: {passCount(round)} of {round.results!.length} passed
          </summary>
          <RoundResults round={round} />
        </details>
      ))}
    </section>
  );
}

function passCount(round: VerifyingRound): number {
  return round.results!.filter((result) => result.passed).length;
}

function RoundResults({ round }: { round: VerifyingRound }) {
  return (
    <>
      {round.boot && (
        <div className={round.boot.passed ? "holdout-boot holdout-pass" : "holdout-boot holdout-fail"}>
          <p data-testid="holdout-boot">
            <strong>{round.boot.passed ? "Booted" : "Didn't boot"}</strong> from the Run Recipe: {round.boot.evidence}
            {round.boot.fixTicketId !== undefined && <span> · fix Ticket #{round.boot.fixTicketId}</span>}
          </p>
          <EvidenceFiles runId={round.runId} files={round.files} />
        </div>
      )}
      {!round.boot && <EvidenceFiles runId={round.runId} files={round.files} />}
      <ul className="holdout-results" aria-label={`Verifying round ${round.number}`}>
        {round.results!.map((result) => (
          <li key={result.scenarioId} className={result.passed ? "holdout-pass" : "holdout-fail"}>
            <strong>{result.scenarioId}</strong> <span data-testid="holdout-verdict">{result.passed ? "Pass" : "Fail"}</span>
            {result.fixTicketId !== undefined && <span> · fix Ticket #{result.fixTicketId}</span>}
            <p data-testid="holdout-evidence">{result.evidence}</p>
            <EvidenceFiles runId={round.runId} files={result.files} />
          </li>
        ))}
      </ul>
    </>
  );
}
