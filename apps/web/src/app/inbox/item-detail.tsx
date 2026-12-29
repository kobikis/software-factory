"use client";

import type { InboxItem, OrderView, ProposedTicket } from "@software-factory/foreman";
import {
  capEstimateText,
  brainChangeDestination,
  claudeAccountText,
  createRepoText,
  issueRequestText,
  mcpAskText,
  specConflictText,
  unknownSenderText,
  inboxItemSubject,
  INBOX_KIND_LABELS,
  factoryIssueText,
  isAimedLesson,
  isDeliveredItem,
  lessonChangeNote,
  lessonTags,
  lessonTagsText,
  unknownLessonTagsNote,
  plannedTicketText,
  plural,
  readinessFailedText,
  repeatedFailureText,
  resolutionSummary,
  runActivityLine,
  runFailedRetryText,
  sandboxBuildFailedText,
  sandboxDockerfileOldFormText,
  SANDBOX_IMAGES_DOCS_URL,
  SHORT_FORM_DOCKERFILE_EXAMPLE,
  usd,
  SETTINGS_PAGES,
  ticketName,
} from "@software-factory/foreman/client";
import Link from "next/link";
import type { ReactNode, Ref } from "react";
import { Markdown, webLink } from "@/components/markdown";
import { PageDiff } from "@/components/page-diff";
import { cn } from "@/lib/utils";
import { InboxWords } from "../inbox-words";
import { Delivered } from "./delivered-branch";
import { ItemControls, type ItemControlsHandle } from "./item-controls";
import { TONE_CLASSES } from "@/lib/tones";
import { kindStyle } from "./kind-style";
import { MergeGateDetail } from "./merge-gate-detail";
import { ChecksList } from "../checks-list";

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
              {/* A multi-repo Order's merge Gate is about one of its repos. */}
              <span className="font-mono text-foreground/80">{item.kind === "MergeGate" && item.targetRepo !== undefined ? item.targetRepo : order.targetRepo}</span>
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

/** What an agent wrote: compact Markdown, its links only to the web, opening in a new tab so the Inbox stays where it is. */
function Prose({ source, className }: { source: string; className?: string }) {
  return <Markdown source={source} renderLink={webLink} compact className={cn("leading-relaxed text-foreground/90", className)} />;
}

/** The end of what a command printed, which scrolls in a box of its own, or `none` when it printed nothing. */
function OutputEnd({ id, title, output, none, testId }: { id: string; title: string; output: string; none: string; testId: string }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-1.5">
      <h3 id={id} className="m-0 text-sm font-medium text-muted-foreground">
        {title}
      </h3>
      {output === "" ? (
        <Para>{none}</Para>
      ) : (
        <pre
          tabIndex={0}
          aria-label={title}
          data-testid={testId}
          className="m-0 max-h-80 overflow-auto rounded-xl border border-border-subtle bg-card p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words"
        >
          {output}
        </pre>
      )}
    </section>
  );
}

function Para({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <p className="m-0 leading-relaxed text-foreground/90" data-testid={testId}>
      {children}
    </p>
  );
}

/** A piece of the item with a small label over it. */
function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-border-subtle bg-card px-4 py-3">
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

function When({ at, testId }: { at: string; testId?: string }) {
  return (
    <time dateTime={at} data-testid={testId}>
      {new Date(at).toLocaleString()}
    </time>
  );
}

/** A small Order's one Ticket at its spec Gate, whole: exactly what approving builds. */
function PlannedTicket({ ticket, headingId }: { ticket: ProposedTicket; headingId: string }) {
  const { heading, lead, facts } = plannedTicketText(ticket);
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2.5 rounded-xl border border-border-subtle bg-card p-4">
      <h3 id={headingId} className="m-0 text-sm font-medium text-muted-foreground">
        {heading}
      </h3>
      <Para>{lead}</Para>
      <strong className="font-semibold">{ticket.title}</strong>
      <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
        {facts.map(({ label, value }) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="m-0">{value}</dd>
          </div>
        ))}
      </dl>
      <Prose source={ticket.body} />
    </section>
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
          {item.targetRepos && <Para testId="spec-gate-repos">Target Repos: {item.targetRepos.join(", ")}</Para>}
          {item.mergeOrder && (
            <div data-testid="spec-gate-merge-order" className="flex flex-col gap-1">
              <Para>Merge order, and why each repo is safe on its own in it:</Para>
              <Markdown source={item.mergeOrder} renderLink={webLink} />
            </div>
          )}
          {item.estimate && <Para testId="spec-gate-estimate">{capEstimateText(item.estimate)}</Para>}
          {item.plannedTicket && <PlannedTicket ticket={item.plannedTicket} headingId={`planned-ticket-${item.id}`} />}
          <div className="max-h-[560px] overflow-auto rounded-xl border border-border-subtle bg-card p-4">
            <Markdown source={item.spec.body} renderLink={webLink} />
          </div>
        </>
      );
    case "Question":
    case "SeamCheck":
      return (
        <div className="flex flex-col gap-3">
          {item.kind === "Question" && (
            <Para>
              Ticket {order ? ticketName(order, item.ticketId) : `#${item.ticketId}`} · the Run waits for your answer.
            </Para>
          )}
          {item.preamble && <Prose source={item.preamble} />}
          <ol aria-label="Questions" className="m-0 flex flex-col gap-2.5 pl-5">
            {item.questions.map((question, index) => (
              <li key={index} className="leading-relaxed">
                <Prose source={question.question} className="text-foreground" />
                {question.recommendedAnswer !== undefined && <Prose source={`Recommended: ${question.recommendedAnswer}`} className="text-sm text-muted-foreground" />}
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
          {item.summary !== "" && (
            <div className="max-h-[480px] overflow-auto rounded-xl border border-border-subtle bg-card p-4">
              <Prose source={item.summary} />
            </div>
          )}
        </div>
      );
    case "MergeGate":
      return <MergeGateDetail item={item} />;
    case "FailedTicket":
      return (
        <div className="flex flex-col gap-3">
          {item.repeated && <Para testId="failed-ticket-repeated">{repeatedFailureText(item.repeated)}</Para>}
          <ol aria-label="Failed attempts" className="m-0 flex list-none flex-col rounded-xl border border-border-subtle bg-card p-0">
            {item.attempts.map(({ runId, attempt, reason }) => (
              <li key={runId} className="border-b border-border-subtle px-4 py-2.5 last:border-b-0">
                <strong>Attempt {attempt}:</strong> {reason}
              </li>
            ))}
          </ol>
        </div>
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
    case "SpecConflict":
      return (
        <div className="flex flex-col gap-3">
          <Para>{specConflictText(item)}</Para>
          <Labelled label="The spec, as the Verifier quotes it">
            <Markdown source={item.point} renderLink={webLink} compact className="leading-relaxed" />
          </Labelled>
          <Labelled label="What the Verifier saw">
            <Markdown source={item.evidence} renderLink={webLink} compact className="leading-relaxed" />
          </Labelled>
          <Labelled label="What Change the spec builds">
            <strong>{item.fix.title}</strong>
            <Markdown source={item.fix.body} renderLink={webLink} compact className="leading-relaxed" />
          </Labelled>
        </div>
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
          <Link href={`${SETTINGS_PAGES.factory.path}#limits`} className="text-link">
            {SETTINGS_PAGES.factory.title}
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
    case "ClaudeAccount":
      return (
        <div className="flex flex-col gap-3">
          <Para testId="claude-account-message">
            <em>{item.message}</em>
          </Para>
          <Para>
            <InboxWords text={claudeAccountText(item.refusal)} />
          </Para>
          <Para>
            Opened <When at={item.openedAt} testId="claude-account-opened" />. Nothing resumes on its own; Runs already working carry on.
          </Para>
        </div>
      );
    case "BrainChange": {
      const { proposal, proposedBy } = item;
      const destination = brainChangeDestination(proposal);
      const issue = factoryIssueText(item);
      if (proposal.kind === "factory-issue" && issue !== undefined) {
        // The exact words that will be posted, so never rendered as Markdown.
        return (
          <div className="flex flex-col gap-3" data-testid="factory-issue">
            <Para>
              Proposed by the {proposedBy.role.toUpperCase()} Run. {issue.does}
            </Para>
            <p className="m-0 rounded-xl border border-failed/50 bg-failed/8 px-4 py-3">{issue.warning}</p>
            {[
              { label: "Title", value: proposal.title },
              { label: "Text", value: proposal.text },
            ].map(({ label, value }) => (
              <section key={label} aria-label={label} className="flex flex-col gap-1">
                <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{label}</span>
                <pre className="m-0 rounded-xl border border-border bg-muted/40 px-4 py-3 font-mono text-sm break-words whitespace-pre-wrap">{value}</pre>
              </section>
            ))}
          </div>
        );
      }
      if (proposal.kind === "lesson" && proposal.retires !== undefined) {
        return (
          <div className="flex flex-col gap-3">
            <Para testId="lesson-retired">
              Proposed by the {proposedBy.role.toUpperCase()} Run. {lessonChangeNote(proposal)}
            </Para>
            <Prose source={`Why: ${proposal.text}`} />
            <PageDiff path={destination} lines={item.diff?.lines ?? []} />
          </div>
        );
      }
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
          {isAimedLesson(proposal) && proposal.unknownTags && <Para testId="lesson-unknown-tags">{unknownLessonTagsNote(proposal.unknownTags)}</Para>}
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
          <Prose source={`Why: ${item.reason}`} />
          <Para>
            Approving gives them to the Run for this one turn; it must ask again for any later turn. Denying fails the Run.
          </Para>
        </div>
      );
    case "McpAsk": {
      // The exact arguments, whole: what Approve sends, never cut (an Ask call's are at most MCP_ASK_ARGUMENTS_LIMIT long).
      const { lead, fields, args } = mcpAskText(item);
      return (
        <div className="flex flex-col gap-3">
          <Para>{lead}</Para>
          <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
            {fields.map(({ label, value }) => (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="m-0 font-mono break-all">{value}</dd>
              </div>
            ))}
          </dl>
          <section aria-label="Arguments" className="flex flex-col gap-1">
            <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Arguments</span>
            <pre data-testid="mcp-arguments" className="m-0 max-h-96 overflow-auto rounded-xl border border-border bg-muted/40 px-4 py-3 font-mono text-sm whitespace-pre-wrap break-all">
              {args}
            </pre>
          </section>
        </div>
      );
    }
    case "IssueRequest":
      return (
        <div className="flex flex-col gap-3">
          <Para>{issueRequestText(item)}</Para>
          <ol aria-label="Issues to file" className="m-0 flex list-none flex-col gap-3 p-0">
            {item.issues.map((issue, index) => (
              <li key={index}>
                <Labelled label={issue.labels.join(", ")}>
                  <strong>
                    {index + 1}. {issue.title}
                  </strong>
                  {/* The text itself, not drawn as Markdown: an HTML comment or a link's address is posted too, so the owner must see it. */}
                  <pre className="m-0 font-mono text-sm whitespace-pre-wrap break-words">{issue.body}</pre>
                </Labelled>
              </li>
            ))}
          </ol>
        </div>
      );
    case "CreateRepo":
      return (
        <Para>
          <InboxWords text={createRepoText(item.targetRepo)} />
        </Para>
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
    case "PostMergeChecks":
      return (
        <div className="flex flex-col gap-3">
          <Para testId="post-merge-checks">
            <a href={item.pullRequest.url} target="_blank" rel="noreferrer">
              PR #{item.pullRequest.number}
            </a>{" "}
            merged into <code className="font-mono text-sm">{item.targetRepo}</code>&apos;s main, and its Checks there didn&apos;t pass. The merge Gate of{" "}
            {item.waiting.join(" and ")} waits for them.
          </Para>
          <ChecksList checks={item.checks} />
        </div>
      );
    case "ReadinessFailed":
      return (
        <div className="flex flex-col gap-3">
          <Para testId="readiness-failed">
            <InboxWords text={readinessFailedText(item)} />
          </Para>
          {item.notRun !== true && (
            <OutputEnd id={`readiness-output-${item.id}`} title="End of the output" output={item.output ?? ""} none="It printed nothing." testId="readiness-output" />
          )}
        </div>
      );
    case "SandboxGatewayDown":
      return <Para testId="gateway-down">{item.reason}</Para>;
    case "SandboxBuildFailed":
      return (
        <div className="flex flex-col gap-3">
          <Para testId="sandbox-build-failed">{sandboxBuildFailedText(item)}</Para>
          <OutputEnd id={`sandbox-build-log-${item.id}`} title="End of the build log" output={item.logTail} none="The build wrote nothing before it stopped." testId="sandbox-build-log" />
        </div>
      );
    case "SandboxDockerfileOldForm":
      return (
        <div className="flex flex-col gap-3">
          <Para testId="sandbox-dockerfile-old-form">
            <InboxWords text={sandboxDockerfileOldFormText(item)} />
          </Para>
          <section aria-labelledby={`sandbox-short-form-${item.id}`} className="flex flex-col gap-1.5">
            <h3 id={`sandbox-short-form-${item.id}`} className="m-0 text-sm font-medium text-muted-foreground">
              The short form
            </h3>
            <pre
              tabIndex={0}
              aria-label="The short form of .sandcastle/Dockerfile"
              data-testid="sandbox-short-form"
              className="m-0 max-h-80 overflow-auto rounded-xl border border-border-subtle bg-card p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words"
            >
              {SHORT_FORM_DOCKERFILE_EXAMPLE}
            </pre>
          </section>
          <Para>
            <a href={SANDBOX_IMAGES_DOCS_URL} target="_blank" rel="noreferrer" className="text-link">
              How to write .sandcastle/Dockerfile (docs: Sandbox images)
            </a>
          </Para>
        </div>
      );
    case "RunFailed":
      return (
        <div className="flex flex-col gap-3">
          <Para testId="run-failed-reason">{item.reason}</Para>
          <section aria-labelledby={`run-failed-activity-${item.id}`} className="flex flex-col gap-1.5">
            <h3 id={`run-failed-activity-${item.id}`} className="m-0 text-sm font-medium text-muted-foreground">
              Last activity
            </h3>
            {item.lastActivity.length === 0 ? (
              <Para>The Run reported no activity before it failed.</Para>
            ) : (
              <ol className="m-0 flex list-none flex-col rounded-xl border border-border-subtle bg-card p-0" data-testid="run-failed-activity">
                {item.lastActivity.map((entry, index) => (
                  <li key={index} className="flex gap-3 border-b border-border-subtle px-4 py-2 font-mono text-sm break-words last:border-b-0">
                    <time dateTime={entry.at} className="shrink-0 text-muted-foreground">
                      {new Date(entry.at).toLocaleTimeString()}
                    </time>
                    <span className="min-w-0">{runActivityLine(entry)}</span>
                  </li>
                ))}
              </ol>
            )}
          </section>
          <Para>{runFailedRetryText(item.step)}</Para>
        </div>
      );
  }
}
