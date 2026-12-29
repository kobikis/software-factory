"use client";

import type { Check, EvidenceFile, InboxItem } from "@software-factory/foreman";
import { LOOK_HERE_KINDS, moreText, NOTHING_KNOWN, checksSummary, holdoutSummary, isImageEvidence, mergeGateChangeSize, mergeGateDeliveredText, needsReviewText, outdatedScenariosText, plural, scenarioVerdict, usd } from "@software-factory/foreman/client";
import { CheckCircle2, CircleDashed, History, Scale, XCircle } from "lucide-react";
import type { ReactNode } from "react";
import { Markdown, webLink } from "@/components/markdown";
import { GLANCE_TONES, SCENARIO_VERDICTS, TONE_CLASSES } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { evidenceUrl } from "../evidence-files";
import { InboxWords } from "../inbox-words";
import { Delivered } from "./delivered-branch";

type MergeGateItem = Extract<InboxItem, { kind: "MergeGate" }>;

const VERDICT_ICONS: Readonly<Record<ReturnType<typeof scenarioVerdict>, ReactNode>> = {
  passed: <CheckCircle2 aria-hidden className="size-3.5 text-done" />,
  failed: <XCircle aria-hidden className="size-3.5 text-failed" />,
  outdated: <History aria-hidden className="size-3.5 text-needs-you" />,
  "contradicts the spec": <Scale aria-hidden className="size-3.5 text-needs-you" />,
  "set aside": <Scale aria-hidden className="size-3.5 text-muted-foreground" />,
};

/**
 * A merge Gate: tiles for its Checks, Holdout pass rate and change size, the
 * Check list with any output, the Holdout results with the Verifier's
 * evidence, and the PR on GitHub or the Delivered branch to merge by hand.
 */
export function MergeGateDetail({ item }: { item: MergeGateItem }) {
  const { delivered } = item.pullRequest;
  const checks = checksSummary(item.checks);
  const holdout = holdoutSummary(item.holdout);
  const outdated = outdatedScenariosText(item.holdout);
  const size = mergeGateChangeSize(item);
  return (
    <div className="flex flex-col gap-[18px]">
      {item.needsReview && (
        <p className="m-0 rounded-xl border border-needs-you/45 bg-card px-4 py-3 text-sm leading-relaxed break-words" data-testid="gate-needs-review">
          <InboxWords text={needsReviewText(item.pullRequest)} />
        </p>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Tile label="Checks">
          <span className={TONE_CLASSES[GLANCE_TONES[checks.state]].text}>{checks.text}</span>
        </Tile>
        <Tile label="Holdout Scenarios">
          <span className={TONE_CLASSES[GLANCE_TONES[holdout.state]].text} data-testid="gate-holdout">
            {holdout.text}
          </span>
        </Tile>
        <Tile label="Change">
          {size ? (
            <span data-testid="gate-change">
              <span className="text-done">+{size.insertions}</span> <span className="text-failed">−{size.deletions}</span>{" "}
              <span className="text-sm text-muted-foreground">· {plural(size.files, "file")}</span>
            </span>
          ) : delivered ? (
            <span className="text-muted-foreground">No changes</span>
          ) : (
            <a href={item.pullRequest.url} target="_blank" rel="noreferrer" className="text-base text-link">
              On the PR
            </a>
          )}
        </Tile>
      </div>

      {item.lookHereFirst !== undefined && <LookHereFirst list={item.lookHereFirst} />}

      <ChecksCard checks={item.checks} />

      <div className="flex flex-col gap-2 rounded-xl border border-border-subtle bg-card px-4 py-3.5">
        <span className="text-xs text-muted-foreground">Verifier evidence</span>
        {item.holdout.boot && (
          <div className="text-sm" data-testid="gate-boot">
            <p className="m-0">
              <strong className={item.holdout.boot.passed ? "text-done" : "text-failed"}>{item.holdout.boot.passed ? "Booted" : "Didn't boot"}</strong> from the
              Run Recipe:
            </p>{" "}
            <Markdown source={item.holdout.boot.evidence} renderLink={webLink} compact className="leading-relaxed" />
          </div>
        )}
        {outdated !== undefined && (
          <p className="m-0 text-sm text-needs-you" data-testid="gate-outdated">
            {outdated}
          </p>
        )}
        <EvidenceGrid runId={item.holdout.runId} files={item.holdout.files} />
        <ul aria-label="Holdout evidence" className="m-0 flex list-none flex-col gap-2 p-0">
          {item.holdout.results.map((result) => (
            <li key={result.scenarioId} className="flex flex-col gap-1.5 border-t border-border-subtle pt-2">
              <span className="flex items-center gap-2 text-sm">
                {VERDICT_ICONS[scenarioVerdict(result)]}
                <strong>{result.scenarioId}</strong> {SCENARIO_VERDICTS[scenarioVerdict(result)].word}
              </span>
              <Markdown source={result.evidence} renderLink={webLink} compact className="text-sm leading-relaxed text-muted-foreground" />
              <EvidenceGrid runId={item.holdout.runId} files={result.files} />
            </li>
          ))}
        </ul>
      </div>

      {delivered ? (
        <>
          <p className="m-0">
            <InboxWords text={mergeGateDeliveredText(delivered)} />
          </p>
          <Delivered delivered={delivered} />
          <span className="text-xs text-muted-foreground">The factory notices when you merge it and closes this item.</span>
        </>
      ) : (
        <p className="m-0">
          <a href={item.pullRequest.url} target="_blank" rel="noreferrer" className="text-link">
            PR #{item.pullRequest.number}
          </a>{" "}
          from the Integration Branch to main. Merging it is yours alone.
        </p>
      )}
      <p className="m-0 text-xs text-muted-foreground" data-testid="gate-cost">
        Cost: {usd(item.cost.estimatedUsd)} estimated
      </p>
    </div>
  );
}

function Tile({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-border-subtle bg-card p-3.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-xl font-semibold">{children}</span>
    </div>
  );
}

const CHECK_ICONS = { passed: CheckCircle2, failed: XCircle, pending: CircleDashed } as const;

/**
 * The PR's Checks, each linked to its details when the host gave a link. A
 * Check the factory ran itself (a Local repo's `local tests`) shows why it
 * failed and the end of its output.
 */
function ChecksCard({ checks }: { checks: readonly Check[] }) {
  if (checks.length === 0) {
    return (
      <p className="m-0 rounded-xl border border-border-subtle bg-card px-4 py-3 text-sm text-muted-foreground" data-testid="checks">
        No Checks on this repo.
      </p>
    );
  }
  return (
    <ul aria-label="Checks" data-testid="checks" className="m-0 list-none rounded-xl border border-border-subtle bg-card p-0">
      {checks.map((check) => {
        const Icon = CHECK_ICONS[check.state];
        return (
          <li key={check.name} className="flex flex-col gap-1.5 border-b border-border-subtle px-3.5 py-2.5 last:border-b-0">
            <span className="flex items-center justify-between gap-3">
              <span className="flex items-center gap-2.5">
                <Icon aria-hidden className={cn("size-3.5", TONE_CLASSES[GLANCE_TONES[check.state]].text)} />
                {check.url ? (
                  <a href={check.url} target="_blank" rel="noreferrer" className="text-link">
                    {check.name}
                  </a>
                ) : (
                  check.name
                )}
              </span>
              <span className="text-xs text-muted-foreground" data-testid="check-state">
                {check.state}
              </span>
            </span>
            {check.reason && (
              <p className="m-0 text-sm text-muted-foreground" data-testid="check-reason">
                {check.reason}
              </p>
            )}
            {check.output && (
              <details open={check.state === "failed"}>
                <summary className="cursor-pointer text-xs text-muted-foreground">Output</summary>
                <pre className="mt-1.5 max-h-80 overflow-auto rounded-lg bg-background p-3 font-mono text-xs whitespace-pre-wrap" data-testid="check-output">
                  {check.output}
                </pre>
              </details>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** A Verifier Run's evidence files: screenshots as thumbnails, everything else as a link. */
function EvidenceGrid({ runId, files }: { runId: string | undefined; files: readonly EvidenceFile[] | undefined }) {
  if (runId === undefined || files === undefined || files.length === 0) return null;
  return (
    <ul aria-label="Evidence files" className="m-0 grid list-none grid-cols-2 gap-2.5 p-0 sm:grid-cols-3">
      {files.map((file) => {
        const url = evidenceUrl(runId, file.path);
        return (
          <li key={file.path} className="flex flex-col gap-1">
            {isImageEvidence(file) && (
              // eslint-disable-next-line @next/next/no-img-element -- evidence is served as is, not optimised
              <img src={url} alt={file.path} loading="lazy" className="h-[86px] w-full rounded-md bg-accent object-cover" />
            )}
            <a href={url} target="_blank" rel="noreferrer" className="truncate font-mono text-xs text-link">
              {file.path}
            </a>
          </li>
        );
      })}
    </ul>
  );
}

/** What deserves the owner's attention first, as the pull request's description opens with (#359). */
function LookHereFirst({ list }: { list: NonNullable<MergeGateItem["lookHereFirst"]> }) {
  return (
    <section aria-label="Look here first" className="flex flex-col gap-3 rounded-xl border border-border-subtle bg-card px-4 py-3.5">
      <h3 className="m-0 text-sm font-semibold">Look here first</h3>
      {list.length === 0 && <p className="m-0 text-sm text-muted-foreground">{NOTHING_KNOWN}</p>}
      {list.map((entry) => {
        const more = moreText(entry);
        return (
          <div key={entry.kind} className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">{LOOK_HERE_KINDS[entry.kind].title}</span>
            <ul aria-label={LOOK_HERE_KINDS[entry.kind].title} className="m-0 flex list-disc flex-col gap-1 pl-5 text-sm leading-relaxed">
              {entry.lines.map((line, index) => (
                <li key={index}>
                  <Markdown source={line} renderLink={webLink} compact />
                </li>
              ))}
              {more !== undefined && <li className="text-muted-foreground">{more}</li>}
            </ul>
          </div>
        );
      })}
    </section>
  );
}
