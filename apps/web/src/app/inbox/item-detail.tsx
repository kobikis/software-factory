"use client";

import type { AssistantGitHubWrite, DiffLine, InboxItem, OrderView } from "@software-factory/foreman";
import {
  brainChangeDestination,
  createRepoText,
  unknownSenderText,
  inboxItemSubject,
  INBOX_KIND_LABELS,
  isAimedLesson,
  isDeliveredItem,
  lessonChangeNote,
  lessonTags,
  lessonTagsText,
  plural,
  resolutionSummary,
  scheduleWhen,
  usd,
} from "@software-factory/foreman/client";
import Link from "next/link";
import type { ReactNode, Ref } from "react";
import { Markdown } from "@/components/markdown";
import { cn } from "@/lib/utils";
import { InboxWords } from "../inbox-words";
import { Delivered } from "./delivered-branch";
import { ItemControls, type ItemControlsHandle } from "./item-controls";
import { TONE_CLASSES } from "@/lib/tones";
import { kindStyle } from "./kind-style";
import { MergeGateDetail } from "./merge-gate-detail";

/**
 * The selected item in full: its kind, title and Order, what it holds (each
 * kind its own view), and its controls. A resolved item is read-only and
 * says how and where it ended, e.g. "Resolved in Slack".
 */
export function ItemDetail({
  item,
  orders,
  onResolved,
  controls,
}: {
  item: InboxItem;
  orders: readonly OrderView[];
  onResolved: (itemId: string) => void;
  controls?: Ref<ItemControlsHandle> | undefined;
}) {
  const order = orders.find((candidate) => candidate.id === item.orderId);
  const { tone } = kindStyle(item);
  const resolution = resolutionSummary(item);
  return (
    <article aria-labelledby={`inbox-item-${item.id}`} className="flex flex-col gap-[18px] px-4 py-[22px] md:px-7">
      <header className="flex flex-col gap-1.5">
        <span className={cn("text-xs font-medium", TONE_CLASSES[tone].text)}>
          {INBOX_KIND_LABELS[item.kind]}
          {isDeliveredItem(item) && " · Delivered branch"}
        </span>
        <h2 id={`inbox-item-${item.id}`} className="m-0 text-xl font-semibold">
          {item.title}
        </h2>
        <span className="flex flex-wrap gap-x-1.5 text-xs text-muted-foreground">
          {order ? (
            <Link href={`/orders/${order.id}`} className="text-link">
              {order.request}
            </Link>
          ) : (
            <span>{inboxItemSubject(item, orders)}</span>
          )}
          {order && (
            <>
              <span aria-hidden>·</span>
              <span className="font-mono text-foreground/80">{order.targetRepo}</span>
            </>
          )}
          <span aria-hidden>·</span>
          <time dateTime={item.openedAt}>{new Date(item.openedAt).toLocaleString()}</time>
        </span>
      </header>
      {resolution && (
        <div role="status" className="flex flex-col gap-1 rounded-xl border border-border bg-card px-4 py-3">
          <span>
            <strong>{resolution.where}</strong>: {resolution.outcome}
            {resolution.comment === undefined ? "." : ":"}
          </span>
          {resolution.comment !== undefined && <q className="text-muted-foreground">{resolution.comment}</q>}
        </div>
      )}
      <KindDetail item={item} order={order} />
      {!item.resolution && <ItemControls key={item.id} item={item} subject={inboxItemSubject(item, orders)} onResolved={onResolved} ref={controls} />}
    </article>
  );
}

/** A spec's links open in a new tab, so the Inbox stays where it is. */
function externalLink(href: string, content: ReactNode): ReactNode {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="text-link">
      {content}
    </a>
  );
}

/** A card holding an item's text: a spec, a Brain change, a proposed message. */
function TextCard({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <div className="max-h-[480px] overflow-auto rounded-xl border border-border-subtle bg-card p-4 leading-relaxed whitespace-pre-wrap" data-testid={testId}>
      {children}
    </div>
  );
}

/** A GitHub action (ADR-0015): each field, and the text whole and unformatted, exactly as the gateway would post it. */
function GitHubActionDetail({ github }: { github: AssistantGitHubWrite }) {
  const rows: [string, string][] =
    github.op === "comment"
      ? [
          ["Repo", github.repo],
          ["Issue or PR", `#${github.number}`],
        ]
      : [["Repo", github.repo], ["Title", github.title], ...(github.body === "" ? [["Text", "None"] as [string, string]] : [])];
  return (
    <div className="flex flex-col gap-3">
      <Para>
        {github.op === "comment"
          ? "The Assistant would comment on a GitHub issue or pull request. Nothing is posted unless you approve; then the factory posts exactly this, once."
          : "The Assistant would open a GitHub issue. Nothing is posted unless you approve; then the factory posts exactly this, once."}
      </Para>
      <dl aria-label="What would be posted" className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-1.5 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="m-0 font-mono break-words">{value}</dd>
          </div>
        ))}
      </dl>
      {github.body !== "" && <TextCard testId="github-text">{github.body}</TextCard>}
    </div>
  );
}

function Para({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <p className="m-0 leading-relaxed text-foreground/90" data-testid={testId}>
      {children}
    </p>
  );
}

function When({ at, testId }: { at: string; testId?: string }) {
  return (
    <time dateTime={at} data-testid={testId}>
      {new Date(at).toLocaleString()}
    </time>
  );
}

function KindDetail({ item, order }: { item: InboxItem; order: OrderView | undefined }) {
  switch (item.kind) {
    case "SpecGate":
      return (
        <>
          <Para>
            <a href={item.spec.url} target="_blank" rel="noreferrer" className="text-link">
              Spec (Ticket #{item.spec.ticketId})
            </a>
            : {item.spec.title}
          </Para>
          <div className="max-h-[560px] overflow-auto rounded-xl border border-border-subtle bg-card p-4">
            <Markdown source={item.spec.body} renderLink={externalLink} />
          </div>
        </>
      );
    case "Question":
    case "SeamCheck":
      return (
        <div className="flex flex-col gap-3">
          {item.kind === "Question" && (
            <Para>
              Ticket #{item.ticketId} · the Run waits for your answer.
            </Para>
          )}
          {item.preamble && <Para>{item.preamble}</Para>}
          <ol aria-label="Questions" className="m-0 flex flex-col gap-2.5 pl-5">
            {item.questions.map((question, index) => (
              <li key={index} className="leading-relaxed">
                <p className="m-0">{question.question}</p>
                {question.recommendedAnswer !== undefined && <p className="m-0 text-sm text-muted-foreground">Recommended: {question.recommendedAnswer}</p>}
              </li>
            ))}
          </ol>
        </div>
      );
    case "Onboarding":
      return (
        <div className="flex flex-col gap-3">
          {item.pullRequest?.delivered ? (
            <Delivered delivered={item.pullRequest.delivered} />
          ) : (
            <Para>
              {item.pullRequest ? (
                <a href={item.pullRequest.url} target="_blank" rel="noreferrer" className="text-link">
                  Onboarding PR #{item.pullRequest.number}
                </a>
              ) : (
                "Nothing to change: approving records the repo as onboarded"
              )}
            </Para>
          )}
          {item.summary !== "" && <TextCard>{item.summary}</TextCard>}
        </div>
      );
    case "MergeGate":
      return <MergeGateDetail item={item} />;
    case "FailedTicket":
      return (
        <ol aria-label="Failed attempts" className="m-0 flex list-none flex-col rounded-xl border border-border-subtle bg-card p-0">
          {item.attempts.map(({ runId, attempt, reason }) => (
            <li key={runId} className="border-b border-border-subtle px-4 py-2.5 last:border-b-0">
              <strong>Attempt {attempt}:</strong> {reason}
            </li>
          ))}
        </ol>
      );
    case "VerifyingEscalation":
      return (
        <Para>
          {item.failedRounds} Verifying rounds failed in a row. {item.passed} of {item.scenarioCount} Holdout Scenarios passed in the last round. Its fix
          Tickets are filed but not built.
        </Para>
      );
    case "VerifierFailed":
      return (
        <Para>
          The Verifier couldn&apos;t judge Verifying round {item.round} ({plural(item.attempts, "failed attempt")}): {item.reason}
        </Para>
      );
    case "OrderCap":
      return (
        <Para>
          Cost so far <strong>{usd(item.costUsd)}</strong> of its {usd(item.capUsd)} cap
          {order ? ` (${plural(order.tickets.length, "Ticket")})` : ""}.
        </Para>
      );
    case "MonthlyCeiling":
      return (
        <Para>
          Cost <strong>{usd(item.costUsd)}</strong> this month ({item.month}) of the {usd(item.ceilingUsd)} ceiling. Running Runs finish; no new Run starts
          until you continue, the month ends, or the ceiling is raised in{" "}
          <Link href="/settings" className="text-link">
            Settings
          </Link>
          .
        </Para>
      );
    case "PlanLimit":
      return (
        <Para>
          <em>{item.message}</em> The paused Orders resume on their own at <When at={item.resetsAt} testId="plan-limit-reset" />
          {item.resetKnown ? "" : " (a guess: the agent didn't say when the limit resets)"}.
        </Para>
      );
    case "BrainChange": {
      const { proposal, proposedBy } = item;
      const destination = brainChangeDestination(proposal);
      return (
        <div className="flex flex-col gap-3">
          <Para>
            Proposed by the {proposedBy.role.toUpperCase()} Run. Approving writes it to <code className="font-mono text-sm">{destination}</code>
            {proposal.kind === "decision" && proposal.corrects && (
              <>
                , correcting{" "}
                <Link href={`/brain/${proposal.corrects}`} className="text-link">
                  {proposal.corrects}
                </Link>
              </>
            )}
            .
          </Para>
          {isAimedLesson(proposal) && <Para testId="lesson-tags">{lessonTagsText(lessonTags(proposal))}</Para>}
          {proposal.kind === "lesson" && proposal.repeats !== undefined && <Para testId="lesson-repeat">{lessonChangeNote(proposal)}</Para>}
          {proposal.kind === "lesson" && proposal.enforces !== undefined && <Para testId="lesson-destination">{lessonChangeNote(proposal)}</Para>}
          {proposal.kind === "lesson" && proposal.scope === "repo" && proposal.enforces === undefined && (
            <Para testId="lesson-destination">
              Approving opens a pull request adding it to the Target Repo&apos;s{" "}
              {proposal.path ? <code className="font-mono text-sm">{proposal.path}</code> : "agent instructions (CLAUDE.md or AGENTS.md)"}.
            </Para>
          )}
          <PageDiff path={item.diff?.path ?? destination} lines={item.diff?.lines ?? proposal.text.split("\n").map((text) => ({ kind: "added", text }))} />
        </div>
      );
    }
    case "CredentialRequest":
      return (
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1 rounded-xl border border-failed/50 bg-failed/8 px-4 py-3">
            <span className="text-xs font-semibold tracking-wide text-failed uppercase">Production tier</span>
            <span>
              Real credentials for <span className="font-mono">{item.targetRepo}</span>:{" "}
              {item.secrets.map((name, index) => (
                <span key={name}>
                  {index > 0 && ", "}
                  <code className="font-mono text-sm">{name}</code>
                </span>
              ))}
            </span>
          </div>
          <Para>Why: {item.reason}</Para>
          <Para>
            Approving gives them to the Run for this one turn; it must ask again for any later turn. Denying fails the Run.
          </Para>
        </div>
      );
    case "AssistantAction":
      if (item.action.github !== undefined) return <GitHubActionDetail github={item.action.github} />;
      return (
        <div className="flex flex-col gap-3">
          <Para>
            The Assistant would {item.action.kind} this ({item.action.target}). Nothing happens unless you approve.
          </Para>
          {item.action.body !== "" && <TextCard>{item.action.body}</TextCard>}
        </div>
      );
    case "OrderSuggestion":
      return (
        <Para>
          {item.suggestion.reason !== "" && (
            <>
              Why: {item.suggestion.reason}
              <br />
            </>
          )}
          No Order starts unless you approve. Only the request and the Target Repo below reach the factory.
        </Para>
      );
    case "CreateRepo":
      return (
        <Para>
          <InboxWords text={createRepoText(item.targetRepo)} />
        </Para>
      );
    case "Schedule":
      return (
        <div className="flex flex-col gap-3">
          <TextCard>{item.text}</TextCard>
          <Para>When: {scheduleWhen(item)}</Para>
          <Para>
            Asked for in {item.from === "ui" ? "the UI" : "Slack"}. It never runs until you approve; nothing the Assistant reads can make a
            schedule.
          </Para>
        </div>
      );
    case "UnknownSender":
      return (
        <Para>
          <InboxWords text={unknownSenderText(item)} />
        </Para>
      );
    case "DeliveryRefused":
      return (
        <Para testId="delivery-refused">
          Couldn&apos;t deliver branch <code className="font-mono text-sm">{item.branch}</code> into your folder ({plural(item.tries, "try", "tries")}):{" "}
          {item.reason} The factory tries again at <When at={item.nextTryAt} testId="delivery-next-try" />.
        </Para>
      );
    case "SandboxGatewayDown":
      return <Para testId="gateway-down">{item.reason}</Para>;
  }
}

/** A Brain change's text as a diff: every line is new. */
const DIFF_MARKS: Readonly<Record<DiffLine["kind"], { readonly sign: string; readonly spoken: string; readonly className: string }>> = {
  same: { sign: " ", spoken: "", className: "text-muted-foreground" },
  removed: { sign: "−", spoken: "Removed: ", className: "bg-failed/10 [&>[data-sign]]:text-failed" },
  added: { sign: "+", spoken: "Added: ", className: "bg-done/10 [&>[data-sign]]:text-done" },
};

/** A Brain change's page, before and after: kept lines plain, removed ones marked −, added ones +. */
function PageDiff({ path, lines }: { path: string; lines: readonly DiffLine[] }) {
  return (
    <figure className="m-0 flex flex-col overflow-hidden rounded-xl border border-border-subtle bg-card">
      <figcaption className="border-b border-border-subtle px-4 py-2 font-mono text-xs text-muted-foreground">{path}</figcaption>
      {/* Focusable, so a long diff can be scrolled from the keyboard. */}
      <pre
        aria-label={`Changes to ${path}`}
        tabIndex={0}
        className="m-0 max-h-[480px] overflow-auto py-3 font-mono text-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        {lines.map((line, index) => {
          const mark = DIFF_MARKS[line.kind];
          return (
            <span key={index} data-diff={line.kind} className={cn("block px-4 whitespace-pre-wrap", mark.className)}>
              <span data-sign aria-hidden className="select-none">
                {mark.sign}{" "}
              </span>
              {mark.spoken && <span className="sr-only">{mark.spoken}</span>}
              {line.text}
            </span>
          );
        })}
      </pre>
    </figure>
  );
}
