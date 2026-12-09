"use client";

import type { DiffCheckResult, FinishCheck, OrderView, RunSummary, RunSupervision, RunView } from "@software-factory/foreman";
import {
  clockTime,
  diffCheckFailed,
  diffCheckFindingText,
  diffCheckText,
  durationText,
  finishCheckText,
  orderRuns,
  plural,
  runLog,
  shortSkillVersion,
  SUPERVISOR_CHECKS,
  tokenBreakdown,
  tokenCount,
  usd,
} from "@software-factory/foreman/client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { LOG_TONES, RUN_STATUS_TONES, TONE_CLASSES, type Tone } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { Card, useNow } from "./parts";

/** "14:43:58": a log's times go to the second. */
const logTime = (at: string) => clockTime(at, { seconds: true });

/**
 * Every Run the Order started, newest first (`?run=` selects one, else the
 * newest working Run), beside the selected Run's log: what its agent did,
 * with timestamps, and inline its finish checks, the Supervisor's
 * interventions, its Diff check, and why it stopped. The log updates live.
 */
export function RunsTab({ order }: { order: OrderView }) {
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const now = useNow(1000);
  const runs = orderRuns(order, now);
  if (runs.length === 0) {
    return <Card className="px-4 py-3.5 text-muted-foreground">No Runs yet. Each agent Run appears here as it starts, with its live log.</Card>;
  }
  const wanted = searchParams.get("run");
  const selected = runs.find(({ run }) => run.id === wanted) ?? runs.find(({ run }) => run.status === "Running") ?? runs[0]!;

  return (
    <Card className="flex flex-wrap overflow-hidden">
      <ul aria-label="Runs" className="m-0 flex max-h-[640px] flex-[1_1_240px] list-none flex-col overflow-y-auto border-r border-border-subtle p-0">
        {runs.map((summary) => (
          <li key={summary.run.id} className="border-b border-border-subtle/70">
            <Link
              href={`${pathname}?tab=runs&run=${encodeURIComponent(summary.run.id)}`}
              replace
              scroll={false}
              aria-current={summary === selected ? "true" : undefined}
              className={cn(
                "flex flex-col gap-0.5 px-3.5 py-2.5 text-foreground no-underline hover:bg-accent/60",
                summary === selected && "bg-popover shadow-[inset_2px_0_0_var(--primary)]",
              )}
            >
              <span className="flex justify-between gap-2">
                <span className="font-medium">{summary.name}</span>{" "}
                <span className={cn("text-xs", TONE_CLASSES[RUN_STATUS_TONES[summary.run.status]].text)}>{summary.status}</span>
              </span>{" "}
              <span className="text-xs text-muted-foreground">{runMeta(summary)}</span>
            </Link>
          </li>
        ))}
      </ul>
      <RunLog summary={selected} order={order} />
    </Card>
  );
}

/** "attempt 1 · 6m · $0.24", or for a Run of no Ticket its start time instead of an attempt. */
function runMeta({ run, attempt, durationMs }: RunSummary): string {
  return [
    attempt ?? (run.startedAt === undefined ? undefined : clockTime(run.startedAt)),
    durationMs === undefined ? undefined : durationText(durationMs),
    run.cost ? usd(run.cost.estimatedUsd) : undefined,
    run.status === "SandboxFailed" ? "not a failed attempt" : undefined,
  ]
    .filter((part) => part !== undefined)
    .join(" · ");
}

function RunLog({ summary, order }: { summary: RunSummary; order: OrderView }) {
  const { run } = summary;
  const log = runLog(run);
  const ticket = run.ticketId === undefined ? undefined : order.tickets.find((candidate) => candidate.id === run.ticketId);
  return (
    <section aria-label="Run log" className="flex min-w-0 flex-[999_1_380px] flex-col">
      <div className="flex items-center justify-between gap-3 border-b border-border-subtle px-4 py-3">
        <h2 className="m-0 text-sm font-semibold">
          {summary.name}
          {summary.attempt && ` · ${summary.attempt}`}
        </h2>
        {run.status === "Running" ? (
          <span className="flex items-center gap-1.5 text-xs text-working">
            <span aria-hidden className="size-[7px] rounded-full bg-working" />
            Live
          </span>
        ) : (
          <span data-testid="run-status" className={cn("text-xs", TONE_CLASSES[RUN_STATUS_TONES[run.status]].text)}>
            {summary.status}
          </span>
        )}
      </div>
      <p className="m-0 flex flex-wrap gap-x-3 px-4 pt-2.5 text-xs text-muted-foreground">
        <span>Role: {run.role}</span>
        {ticket && <span>{ticket.title}</span>}
        {run.startedAt && <span>Started {logTime(run.startedAt)}</span>}
        <span title={run.cost ? tokenBreakdown(run.cost) : undefined}>
          {run.cost ? `${usd(run.cost.estimatedUsd)} · ${tokenCount(run.cost)}` : "No Cost yet"}
        </span>
        {run.commits && run.commits.length > 0 && <span>{plural(run.commits.length, "commit")}</span>}
      </p>
      {run.skills && run.skills.length > 0 && <SkillsUsed run={run} />}
      {log.length === 0 ? (
        <p className="m-0 px-4 py-3 text-muted-foreground">No activity reported yet.</p>
      ) : (
        <ol aria-label="Activity" className="m-0 list-none py-2 pl-0 font-mono text-xs">
          {log.map((entry, index) => (
            <li key={index} className="grid grid-cols-[64px_80px_minmax(0,1fr)] gap-3 px-4 py-1 text-foreground/85">
              {entry.at ? (
                <time dateTime={entry.at} className="text-muted-foreground">
                  {logTime(entry.at)}
                </time>
              ) : (
                <span className="text-muted-foreground">—</span>
              )}
              <span className={cn("truncate", TONE_CLASSES[LOG_TONES[entry.tone]].text)}>{entry.kind}</span>
              <span className="break-words whitespace-pre-wrap">{entry.text}</span>
            </li>
          ))}
        </ol>
      )}
      {run.finishCheck && <FinishCheckResult check={run.finishCheck} />}
      {run.diffCheck && <DiffCheck result={run.diffCheck} settingsProblem={run.diffCheckProblem} />}
      {run.supervision && <SupervisorScores supervision={run.supervision} />}
    </section>
  );
}

/** The Skill Library's Skills the Run's agent loaded, at the versions the Run started with, or that it loaded none of those it was given. */
function SkillsUsed({ run }: { run: RunView }) {
  const used = run.skillsUsed ?? [];
  return (
    <section aria-label="Skills used" className="flex flex-wrap items-baseline gap-x-2 gap-y-1 px-4 pt-1.5 text-xs text-muted-foreground">
      <span>Skills used:</span>
      {used.length === 0 ? (
        <span>none yet, of {plural(run.skills!.length, "Skill")} it was given</span>
      ) : (
        <ul className="m-0 flex list-none flex-wrap gap-x-3 p-0">
          {used.map((skill) => (
            <li key={skill.name}>
              <span className="font-mono text-foreground/85">{skill.name}</span> version <code title={skill.version}>{shortSkillVersion(skill.version)}</code>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const FINISH_CHECK_TONES: Readonly<Record<FinishCheck["outcome"], Tone>> = { passed: "done", failed: "failed", skipped: "needsYou" };

/** The Run's latest finish check, with the end of a failing run's output. */
function FinishCheckResult({ check }: { check: FinishCheck }) {
  return (
    <div className={cn("mx-4 mb-3 rounded-lg border px-3 py-2.5 text-xs leading-normal", TONE_CLASSES[FINISH_CHECK_TONES[check.outcome]].border, TONE_CLASSES[FINISH_CHECK_TONES[check.outcome]].tint)}>
      <p data-testid="run-finish-check" className="m-0">
        {finishCheckText(check)}
      </p>
      {check.output && (
        <details>
          <summary className="cursor-pointer text-muted-foreground">Test output (the end)</summary>
          <pre className="mt-1 max-h-72 overflow-auto font-mono text-xs whitespace-pre-wrap">{check.output}</pre>
        </details>
      )}
    </div>
  );
}

/** The pass's Diff check: clean, or each finding by file and line (never what matched); and why it used the defaults, if it did. */
function DiffCheck({ result, settingsProblem }: { result: DiffCheckResult; settingsProblem?: string | undefined }) {
  const tone: Tone = diffCheckFailed(result) ? "failed" : result.findings.length > 0 ? "needsYou" : "done";
  return (
    <section aria-label="Diff check" className={cn("mx-4 mb-3 rounded-lg border px-3 py-2.5 text-xs leading-normal", TONE_CLASSES[tone].border, TONE_CLASSES[tone].tint)}>
      <p data-testid="run-diff-check" className="m-0">
        {diffCheckText(result).split("\n")[0]}
      </p>
      {result.findings.length > 0 && (
        <ol aria-label="Diff check findings" className="m-0 mt-1 list-decimal pl-5">
          {result.findings.map((finding, index) => (
            <li key={index} className="break-words">
              {diffCheckFindingText(finding)}
            </li>
          ))}
        </ol>
      )}
      {settingsProblem !== undefined && (
        <p data-testid="run-diff-check-settings" className="m-0 mt-1 text-muted-foreground">
          {settingsProblem}
        </p>
      )}
    </section>
  );
}

/** The Supervisor's latest assessment of the Run: its scores, or why it had none. */
function SupervisorScores({ supervision }: { supervision: RunSupervision }) {
  const latest = supervision.latest;
  if (!latest) return null;
  return (
    <details className="mx-4 mb-4 text-xs">
      <summary className="cursor-pointer text-muted-foreground">
        Supervisor, last assessed at {logTime(latest.at)} ({plural(supervision.assessments, "assessment")})
      </summary>
      {latest.scores ? (
        <dl data-testid="supervisor-scores" className="m-0 mt-2 grid grid-cols-[auto_auto] justify-start gap-x-4 gap-y-0.5 font-mono text-xs">
          {SUPERVISOR_CHECKS.map((check) => (
            <div key={check} className="contents">
              <dt className="text-muted-foreground">{check.replaceAll("_", " ")}</dt>
              <dd className="m-0">{latest.scores![check].toFixed(2)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="m-0 mt-1 text-muted-foreground">{latest.reason}</p>
      )}
      {latest.omitted.length > 0 && <p className="m-0 mt-1 text-muted-foreground">Left out: {latest.omitted.join("; ")}</p>}
    </details>
  );
}
