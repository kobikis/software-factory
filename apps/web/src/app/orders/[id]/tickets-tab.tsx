"use client";

import type { CitedTestMark, OrderView, TicketProgress, TicketView } from "@software-factory/foreman";
import {
  clockTime,
  criterionMark,
  lensVerdicts,
  plural,
  secondVendorVerdict,
  ticketAttempts,
  ticketName,
  ticketRating,
  ticketSequence,
  ticketWaves,
  tokenBreakdown,
  tokenCount,
  usd,
} from "@software-factory/foreman/client";
import { Eyebrow } from "@/components/eyebrow";
import { CITED_MARK_TONES, LENS_VERDICT_TONES, RISK_TONES, TICKET_TONES, TONE_CLASSES } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { Card } from "./parts";

/** The states whose card takes its colour on the border too: a Ticket working, in review, waiting on the owner or failed. */
const OUTLINED: ReadonlySet<TicketProgress> = new Set(["Running", "InReview", "NeedsInfo", "Failed"]);

/**
 * The Ticket graph in waves, left to right: a Ticket sits one wave right of
 * its last blocker, and names its blockers. Then the commits each Ticket
 * landed on the Integration Branch.
 */
export function TicketsTab({ order }: { order: OrderView }) {
  if (order.tickets.length === 0) {
    return (
      <Card className="px-4 py-3.5 leading-normal text-muted-foreground">
        {order.planning === "small"
          ? "No Tickets yet. The small Order's one Ticket is published once you approve it with the spec at the Spec Gate; it appears here, with its state live."
          : "No Tickets yet. The PM cuts them from the spec once you approve it at the Spec Gate; they appear here in waves, with their state live."}
      </Card>
    );
  }
  const waves = ticketWaves(order.tickets);
  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-3.5">
        {waves.map((wave, index) => (
          <div key={index} className="flex flex-col gap-2.5">
            <Eyebrow id={`wave-${index + 1}`}>Wave {index + 1}</Eyebrow>
            <ol aria-label={`Wave ${index + 1}`} className="m-0 flex list-none flex-col gap-2.5 p-0">
              {wave.map((ticket) => (
                <TicketCard key={ticket.id} order={order} ticket={ticket} />
              ))}
            </ol>
          </div>
        ))}
      </div>
      {order.integrationBranch !== undefined && <TicketCommits order={order} integrationBranch={order.integrationBranch} />}
      <EvidenceMaps order={order} />
    </div>
  );
}

function TicketCard({ order, ticket }: { order: OrderView; ticket: TicketView }) {
  const tone = TONE_CLASSES[TICKET_TONES[ticket.state]];
  const { attempts, sandboxRetries } = ticketAttempts(order, ticket.id);
  const commits = ticket.commits?.length ?? 0;
  const { risk, areas } = ticketRating(ticket);
  const lenses = lensVerdicts(order, ticket);
  const secondVendor = secondVendorVerdict(order, ticket);
  const sequence = ticketSequence(ticket, (id) => ticketName(order, id));
  return (
    <li aria-label={`Ticket #${ticket.id}`} className={cn("flex flex-col gap-2 rounded-[10px] border bg-card p-3", OUTLINED.has(ticket.state) ? tone.border : "border-border-subtle")}>
      <span className="flex justify-between gap-2 text-xs text-muted-foreground">
        <span className="font-mono">{ticketName(order, ticket.id)}</span>
        <span data-testid="ticket-state" className={cn("font-medium", tone.text)}>
          {ticket.state}
        </span>
      </span>
      <strong className="leading-snug font-medium">{ticket.title}</strong>
      <span className="flex flex-wrap gap-1.5">
        {ticket.roles.map((role) => (
          <span key={role} className="flex h-5 items-center rounded-[5px] bg-secondary px-[7px] text-2xs text-foreground/80">
            {role}
          </span>
        ))}
      </span>
      <span data-testid="ticket-rating" className="text-xs text-muted-foreground">
        <span className={cn("font-medium", TONE_CLASSES[RISK_TONES[risk]].text)}>{risk[0]!.toUpperCase() + risk.slice(1)} risk</span>
        {areas.length > 0 ? ` · ${areas.join(", ")}` : ""}
      </span>
      {lenses.length > 0 && (
        <dl aria-label={`Lenses of Ticket #${ticket.id}`} className="m-0 flex flex-col gap-1.5 text-xs">
          {lenses.map((lens) => (
            <div key={lens.lens} data-testid="ticket-lens" className="grid grid-cols-[1fr_auto] gap-x-2">
              <dt className="font-medium">{lens.lens} Lens</dt>
              <dd data-testid="lens-verdict" className={cn("m-0", TONE_CLASSES[LENS_VERDICT_TONES[lens.verdict]].text)}>
                {lens.verdict}
              </dd>
              <dd className="col-span-2 m-0 text-muted-foreground">{lens.fromChanges ? `Added: ${lens.reason}` : lens.reason}</dd>
            </div>
          ))}
        </dl>
      )}
      {secondVendor !== undefined && (
        <p data-testid="ticket-second-vendor" className="m-0 text-xs">
          {"missed" in secondVendor ? (
            <span className={TONE_CLASSES.needsYou.text}>{secondVendor.missed}</span>
          ) : (
            <span className="flex justify-between gap-2">
              <span className="font-medium">Second vendor (Codex)</span>
              <span className={TONE_CLASSES[LENS_VERDICT_TONES[secondVendor.verdict]].text}>{secondVendor.verdict}</span>
            </span>
          )}
        </p>
      )}
      <span className="flex flex-wrap gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
        {attempts > 0 && <span>Attempt {attempts}</span>}
        {sandboxRetries > 0 && <span>{plural(sandboxRetries, "sandbox retry", "sandbox retries")}</span>}
        {ticket.cost && (
          <span title={tokenBreakdown(ticket.cost)}>
            {usd(ticket.cost.estimatedUsd)} · {tokenCount(ticket.cost)}
          </span>
        )}
        {commits > 0 && (
          <a href={`#commits-${ticket.id}`} className="text-link">
            {plural(commits, "commit")}
          </a>
        )}
        {ticket.evidenceMap && (
          <a href={`#evidence-${ticket.id}`} className="text-link">
            Evidence map
          </a>
        )}
      </span>
      {ticket.state === "Retrying" && ticket.retryAt && (
        <span className="text-xs text-needs-you">
          Next attempt at <time dateTime={ticket.retryAt}>{clockTime(ticket.retryAt)}</time>
        </span>
      )}
      {sequence.touches.length > 0 && (
        <span data-testid="ticket-touches" className="text-xs break-all text-muted-foreground">
          Touches <span className="font-mono">{sequence.touches.join(", ")}</span>
        </span>
      )}
      {sequence.blockedBy.length > 0 && (
        <span className="text-xs text-muted-foreground">Blocked by {sequence.blockedBy.map((id) => ticketName(order, id)).join(", ")}</span>
      )}
      {sequence.after.map((line) => (
        <span key={line} data-testid="ticket-sequenced-after" className="text-xs text-muted-foreground">
          {line}
        </span>
      ))}
    </li>
  );
}

/**
 * Each Ticket's evidence map, from its latest checked Implementer pass: every
 * acceptance criterion with the committed files that prove it, so the owner
 * sees the proof at the merge Gate. Nothing until a Ticket has one.
 */
function EvidenceMaps({ order }: { order: OrderView }) {
  const { tickets } = order;
  const mapped = tickets.filter((ticket) => ticket.evidenceMap !== undefined);
  if (mapped.length === 0) return null;
  return (
    <Card className="px-[18px] py-4">
      <section aria-labelledby="evidence-maps-heading" className="flex flex-col gap-3">
        <h2 id="evidence-maps-heading" className="m-0 text-sm font-semibold text-muted-foreground">
          Evidence maps
        </h2>
        <p className="m-0 text-xs text-muted-foreground">Each acceptance criterion, and the committed test or file the Implementer cites as its proof. The factory checked every file and commit before review, and ran each cited test on the code from before the Ticket: one that already passed there doesn&apos;t show that the change works.</p>
        {mapped.map((ticket) => (
          <div key={ticket.id} id={`evidence-${ticket.id}`} className="flex scroll-mt-4 flex-col gap-1">
            <h3 className="m-0 text-xs font-medium">
              <span className="font-mono text-muted-foreground">{ticketName(order, ticket.id)}</span> {ticket.title}
            </h3>
            <ol aria-label={`Evidence map of Ticket #${ticket.id}`} className="m-0 flex list-none flex-col gap-1.5 p-0 text-xs">
              {ticket.evidenceMap!.criteria.map((criterion) => (
                <li key={criterion.number} className="flex flex-col gap-0.5">
                  <span>
                    {criterion.number}. {criterion.text}
                    <CitedMark mark={ticket.citedTests && criterionMark(criterion, ticket.citedTests)} />
                  </span>
                  <ul className="m-0 flex list-none flex-col gap-0.5 p-0 pl-4 text-muted-foreground">
                    {criterion.proofs.map((proof) => (
                      <li key={`${proof.path}@${proof.commit}`}>
                        <code className="font-mono text-xs text-foreground">{proof.path}</code> @{" "}
                        <code title={proof.commit} className="font-mono text-xs">
                          {proof.commit.slice(0, 7)}
                        </code>
                        {proof.note !== undefined && ` — ${proof.note}`}
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ol>
            {ticket.citedTests?.problem !== undefined && <p className="m-0 text-xs text-muted-foreground">{ticket.citedTests.problem}</p>}
          </div>
        ))}
      </section>
    </Card>
  );
}

/** How a criterion's tests did on the code from before the Ticket; nothing when they weren't checked. */
function CitedMark({ mark }: { mark: CitedTestMark | undefined }) {
  if (mark === undefined) return null;
  return (
    <span data-testid="cited-mark" className={cn("ml-1.5", TONE_CLASSES[CITED_MARK_TONES[mark]].text)}>
      {mark}
    </span>
  );
}

/** What each Ticket landed on the Order's Integration Branch, Ticket by Ticket. */
function TicketCommits({ order, integrationBranch }: { order: OrderView; integrationBranch: string }) {
  const { tickets } = order;
  return (
    <Card className="px-[18px] py-4">
      <section aria-labelledby="commits-heading" className="flex flex-col gap-3">
        <h2 id="commits-heading" className="m-0 text-sm font-semibold text-muted-foreground">
          Commits
        </h2>
        <p className="m-0 text-xs text-muted-foreground">
          Integration Branch: <code className="font-mono text-xs text-foreground">{integrationBranch}</code>
        </p>
        {tickets.map((ticket) => (
          <div key={ticket.id} id={`commits-${ticket.id}`} data-testid="ticket-commits" className="flex scroll-mt-4 flex-col gap-1">
            <h3 className="m-0 text-xs font-medium">
              <span className="font-mono text-muted-foreground">{ticketName(order, ticket.id)}</span> {ticket.title}
            </h3>
            {ticket.commits && ticket.commits.length > 0 ? (
              <ol aria-label={`Commits of Ticket #${ticket.id}`} className="m-0 flex list-none flex-col gap-0.5 p-0 text-xs">
                {ticket.commits.map((commit) => (
                  <li key={commit.sha}>
                    <code title={commit.sha} className="font-mono text-xs text-muted-foreground">
                      {commit.sha.slice(0, 7)}
                    </code>{" "}
                    {commit.subject}
                  </li>
                ))}
              </ol>
            ) : (
              <p className="m-0 text-xs text-muted-foreground">{ticket.state === "Done" ? "Landed no commits." : "Nothing landed yet."}</p>
            )}
          </div>
        ))}
      </section>
    </Card>
  );
}
