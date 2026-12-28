"use client";

import type { EvidenceFile, HoldoutView, OrderView, VerifyingRound } from "@software-factory/foreman";
import { isImageEvidence, plural, scenarioVerdict, ticketName, verifyingRoundSummary } from "@software-factory/foreman/client";
import Link from "next/link";
import { SCENARIO_VERDICTS, TONE_CLASSES } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { evidenceUrl } from "../../evidence-files";
import { Card } from "./parts";

/**
 * The Verifier's evidence per Verifying round (screenshots inline, logs and
 * scripts as files) and each Holdout Scenario's verdict. The scenarios' text
 * stays on their Brain page, which only the Verifier reads.
 */
export function EvidenceTab({ order }: { order: OrderView }) {
  const holdout = order.holdout;
  if (!holdout) {
    return (
      <Card className="px-4 py-3.5 leading-normal text-muted-foreground">
        No Holdout Scenarios yet. The PM writes them as grilling ends; once the Tickets land, the Verifier checks them and its screenshots, logs
        and scripts appear here.
      </Card>
    );
  }
  const judged = holdout.rounds.filter((round) => round.results !== undefined);
  const latest = judged.at(-1);
  return (
    <section aria-labelledby="holdout-heading" className="flex flex-col gap-3.5">
      <h2 id="holdout-heading" className="sr-only">
        Holdout Scenarios
      </h2>
      <PassRate holdout={holdout} latest={latest} />
      {holdout.rounds.length === 0 && (
        <Card className="px-4 py-3.5 leading-normal text-muted-foreground">
          Verifying hasn&apos;t started. Once the Tickets land, the Verifier boots the app from its Run Recipe and checks the{" "}
          {plural(holdout.scenarioCount, "Holdout Scenario")}; screenshots, logs and scripts appear here.
        </Card>
      )}
      {latest && <RoundResults order={order} round={latest} />}
      {judged
        .slice(0, -1)
        .reverse()
        .map((round) => (
          <details key={round.number} className="rounded-xl border border-border-subtle bg-card px-4 py-3">
            <summary className="cursor-pointer">
              Round {round.number}: {verifyingRoundSummary(round)!.text}
            </summary>
            <div className="mt-3">
              <RoundResults order={order} round={round} />
            </div>
          </details>
        ))}
    </section>
  );
}

function PassRate({ holdout, latest }: { holdout: HoldoutView; latest: VerifyingRound | undefined }) {
  const pending = holdout.rounds.at(-1)?.results === undefined ? holdout.rounds.at(-1) : undefined;
  return (
    <Card className="flex flex-wrap items-baseline gap-x-2 px-4 py-3">
      <strong data-testid="holdout-pass-rate" className="font-semibold">
        {latest ? verifyingRoundSummary(latest)!.text : `${holdout.scenarioCount} not verified yet`}
      </strong>
      <span className="text-muted-foreground">
        {latest && `in Verifying round ${latest.number}`}
        {pending &&
          (pending.retryAt === undefined
            ? ` · the Verifier is checking round ${pending.number}…`
            : ` · the Verifier failed round ${pending.number} ${pending.failures ?? 1}×; retrying…`)}
      </span>
      <Link href={`/brain/${holdout.path}`} className="ml-auto text-xs text-link">
        Scenarios in the Brain
      </Link>
    </Card>
  );
}

function RoundResults({ order, round }: { order: OrderView; round: VerifyingRound }) {
  return (
    <div className="flex flex-col gap-3">
      {round.boot ? (
        <Card className={cn("flex flex-col gap-2 px-4 py-3", round.boot.passed ? "" : "border-failed/45")}>
          <p data-testid="holdout-boot" className="m-0">
            <strong className={round.boot.passed ? "text-done" : "text-failed"}>{round.boot.passed ? "Booted" : "Didn't boot"}</strong> from the Run
            Recipe: {round.boot.evidence}
            {round.boot.fixTicketId !== undefined && <span className="text-muted-foreground"> · fix Ticket {ticketName(order, round.boot.fixTicketId)}</span>}
          </p>
          <Files runId={round.runId} files={round.files} />
        </Card>
      ) : (
        <Files runId={round.runId} files={round.files} />
      )}
      <ul aria-label={`Verifying round ${round.number}`} className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3 p-0">
        {round.results!.map((result) => (
          <li
            key={result.scenarioId}
            className={cn("flex flex-col gap-2 rounded-[10px] border bg-card p-3", result.passed ? "border-border-subtle" : TONE_CLASSES[SCENARIO_VERDICTS[scenarioVerdict(result)].tone].border)}
          >
            <span className="flex justify-between gap-2">
              <strong className="font-mono">{result.scenarioId}</strong>
              <span data-testid="holdout-verdict" className={cn("font-medium", TONE_CLASSES[SCENARIO_VERDICTS[scenarioVerdict(result)].tone].text)}>
                {SCENARIO_VERDICTS[scenarioVerdict(result)].word}
              </span>
            </span>
            {result.fixTicketId !== undefined && <span className="text-xs text-muted-foreground">Fix Ticket {ticketName(order, result.fixTicketId)}</span>}
            <p data-testid="holdout-evidence" className="m-0 text-xs leading-normal text-foreground/85">
              {result.evidence}
            </p>
            <Files runId={round.runId} files={result.files} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A round's evidence files, each linked, with screenshots shown inline. */
function Files({ runId, files }: { runId: string | undefined; files: readonly EvidenceFile[] | undefined }) {
  if (runId === undefined || files === undefined || files.length === 0) return null;
  return (
    <ul aria-label="Evidence files" className="m-0 flex list-none flex-wrap gap-3 p-0 text-xs">
      {files.map((file) => {
        const url = evidenceUrl(runId, file.path);
        return (
          <li key={file.path} className="flex flex-col gap-1">
            {isImageEvidence(file) && (
              // eslint-disable-next-line @next/next/no-img-element -- evidence is served as is, not optimised
              <img src={url} alt={file.path} loading="lazy" className="max-h-24 max-w-[200px] rounded-md border border-border-subtle object-contain" />
            )}
            <a href={url} target="_blank" rel="noreferrer" className="font-mono text-xs text-link">
              {file.path}
            </a>
          </li>
        );
      })}
    </ul>
  );
}
