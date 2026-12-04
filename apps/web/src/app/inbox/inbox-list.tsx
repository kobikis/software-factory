"use client";

import type { DeliveredBranch, InboxItem, MergeGateReturn, OrderView } from "@software-factory/foreman";
import {
  choiceText,
  createRepoText,
  decisionLabels,
  deliveredBranchText,
  INBOX_DECISION_LABELS,
  INBOX_RESOLUTION,
  MERGE_GATE_RETURNS,
  mergeGateDeliveredText,
} from "@software-factory/foreman/client";
import { InboxWords } from "../inbox-words";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { ChecksList } from "../checks-list";
import { EvidenceFiles } from "../evidence-files";
import { usd } from "../cost-format";
import { sendCommand } from "../send-command";
import { useForemanOrders } from "../use-foreman-orders";

const KIND_LABELS: Record<InboxItem["kind"], string> = {
  SpecGate: "Spec Gate",
  Question: "Question",
  SeamCheck: "Seam check",
  VerifyingEscalation: "Verifying",
  VerifierFailed: "Verifier failed",
  Onboarding: "Onboarding",
  CredentialRequest: "Real credentials",
  BrainChange: "Brain change",
  OrderCap: "Order cap",
  MonthlyCeiling: "Monthly ceiling",
  FailedTicket: "Failed Ticket",
  PlanLimit: "Plan limit",
  MergeGate: "Merge Gate",
  AssistantAction: "Assistant action",
  OrderSuggestion: "Order suggestion",
  CreateRepo: "New repo",
  DeliveryRefused: "Delivery refused",
};

const RETURN_LABELS: Record<MergeGateReturn, string> = {
  Building: "Back to Building: your comment becomes Tickets",
  Grilling: "Back to Grilling: the spec was wrong",
};

const PROPOSAL_LABELS = { decision: "New decision", preference: "Preference change", lesson: "Lesson" } as const;

/** Everything waiting on the owner, oldest first, each with what they can do about it. */
export function InboxList() {
  const { orders, inbox, status } = useForemanOrders();

  return (
    <section aria-labelledby="inbox-heading">
      <header>
        <h1 id="inbox-heading">Inbox</h1>
        <span className="status" data-testid="inbox-status">
          {status}
        </span>
      </header>
      {inbox.length === 0 ? (
        <p className="status">Nothing is waiting on you.</p>
      ) : (
        <ul className="board" aria-label="Inbox items">
          {inbox.map((item) => (
            <InboxCard key={item.id} item={item} order={orders.find((order) => order.id === item.orderId)} />
          ))}
        </ul>
      )}
    </section>
  );
}

function InboxCard({ item, order }: { item: InboxItem; order: OrderView | undefined }) {
  return (
    <li className="order inbox-item">
      <span className="order-meta">
        <span className="phase">{KIND_LABELS[item.kind]}</span>
        {order && <Link href={`/orders/${order.id}`}>{order.request}</Link>}
        <time dateTime={item.openedAt}>{new Date(item.openedAt).toLocaleString()}</time>
      </span>
      <strong>{item.title}</strong>
      <Detail item={item} />
      <Action item={item} />
    </li>
  );
}

/** What the owner can do about the item: answer a Question, decide with a comment on rejection, or simply choose. */
function Action({ item }: { item: InboxItem }) {
  return (
    <>
      <p className="choice-text">{choiceText(item)}</p>
      <Control item={item} />
    </>
  );
}

function Control({ item }: { item: InboxItem }) {
  if (item.kind === "Question" || item.kind === "SeamCheck") return <QuestionAnswer itemId={item.id} />;
  if (item.kind === "OrderSuggestion") return <SuggestionDecision item={item} />;
  switch (INBOX_RESOLUTION[item.kind]) {
    case "mergeGate":
      return <Decision itemId={item.id} labels={decisionLabels(item)} returns />;
    case "decideWithComment":
      return <Decision itemId={item.id} labels={decisionLabels(item)} />;
    default:
      return <Choice item={item} />;
  }
}

function Detail({ item }: { item: InboxItem }) {
  switch (item.kind) {
    case "SpecGate":
      return (
        <details open>
          <summary>Spec (Ticket #{item.spec.ticketId})</summary>
          <pre className="spec">{item.spec.body}</pre>
        </details>
      );
    case "OrderCap":
      return (
        <p>
          Cost {usd(item.costUsd)} of its {usd(item.capUsd)} cap.
        </p>
      );
    case "MonthlyCeiling":
      return (
        <p>
          Cost {usd(item.costUsd)} this month ({item.month}). Running Runs finish; no new Run starts until you continue,
          the month ends, or the ceiling is raised in <Link href="/settings">Settings</Link>.
        </p>
      );
    case "Question":
    case "SeamCheck":
      return (
        <div className="questions">
          {item.preamble && <p>{item.preamble}</p>}
          <ol>
            {item.questions.map((question, index) => (
              <li key={index} className="question">
                <p>{question.question}</p>
                {question.recommendedAnswer !== undefined && (
                  <p className="recommended">Recommended: {question.recommendedAnswer}</p>
                )}
              </li>
            ))}
          </ol>
        </div>
      );
    case "PlanLimit":
      return (
        <p>
          <em>{item.message}</em> The paused Orders resume on their own at{" "}
          <time dateTime={item.resetsAt} data-testid="plan-limit-reset">
            {new Date(item.resetsAt).toLocaleString()}
          </time>
          {item.resetKnown ? "" : " (a guess: the agent didn't say when the limit resets)"}.
        </p>
      );
    case "VerifyingEscalation":
      return (
        <p>
          {item.passed} of {item.scenarioCount} Holdout Scenarios passed in the last round. Its fix Tickets are filed but
          not built.
        </p>
      );
    case "VerifierFailed":
      return (
        <p>
          The Verifier couldn&apos;t judge Verifying round {item.round} ({item.attempts} failed attempts): {item.reason}
        </p>
      );
    case "MergeGate":
      return (
        <div className="merge-gate">
          {item.pullRequest.delivered ? (
            <>
              <p>
                <InboxWords text={mergeGateDeliveredText(item.pullRequest.delivered)} />
              </p>
              <Delivered delivered={item.pullRequest.delivered} />
            </>
          ) : (
            <p>
              <a href={item.pullRequest.url} target="_blank" rel="noreferrer">
                PR #{item.pullRequest.number}
              </a>{" "}
              from the Integration Branch to main. Merging it is yours alone.
            </p>
          )}
          <ChecksList checks={item.checks} />
          <p data-testid="gate-holdout">
            {item.holdout.passed} of {item.holdout.scenarioCount} Holdout Scenarios pass
          </p>
          {item.holdout.boot && (
            <p data-testid="gate-boot">
              <strong>{item.holdout.boot.passed ? "Booted" : "Didn't boot"}</strong> from the Run Recipe:{" "}
              {item.holdout.boot.evidence}
            </p>
          )}
          <EvidenceFiles runId={item.holdout.runId} files={item.holdout.files} />
          <ul className="holdout-results" aria-label="Holdout evidence">
            {item.holdout.results.map((result) => (
              <li key={result.scenarioId} className={result.passed ? "holdout-pass" : "holdout-fail"}>
                <strong>{result.scenarioId}</strong> {result.passed ? "Pass" : "Fail"}
                <p>{result.evidence}</p>
                <EvidenceFiles runId={item.holdout.runId} files={result.files} />
              </li>
            ))}
          </ul>
          <p data-testid="gate-cost">Cost: {usd(item.cost.estimatedUsd)} estimated</p>
        </div>
      );
    case "FailedTicket":
      return (
        <ol className="attempts" aria-label="Failed attempts">
          {item.attempts.map(({ runId, attempt, reason }) => (
            <li key={runId}>
              <strong>Attempt {attempt}:</strong> {reason}
            </li>
          ))}
        </ol>
      );
    case "Onboarding":
      if (item.pullRequest?.delivered) {
        return (
          <div>
            <Delivered delivered={item.pullRequest.delivered} />
            {item.summary !== "" && <pre className="spec">{item.summary}</pre>}
          </div>
        );
      }
      return (
        <details open>
          <summary>
            {item.pullRequest ? (
              <a href={item.pullRequest.url} target="_blank" rel="noreferrer">
                Onboarding PR #{item.pullRequest.number}
              </a>
            ) : (
              "Nothing to change: approving records the repo as onboarded"
            )}
          </summary>
          {item.summary !== "" && <pre className="spec">{item.summary}</pre>}
        </details>
      );
    case "CredentialRequest":
      return (
        <div className="questions">
          <p>
            The Run asks for the production values of{" "}
            {item.secrets.map((name, index) => (
              <span key={name}>
                {index > 0 && ", "}
                <code>{name}</code>
              </span>
            ))}{" "}
            from {item.targetRepo}&apos;s secret store. Approving gives them to the Run for this one turn; it must ask again
            for any later turn. Denying fails the Run.
          </p>
          <p>Why: {item.reason}</p>
        </div>
      );
    case "AssistantAction":
      return (
        <details open>
          <summary>
            The Assistant would {item.action.kind} this ({item.action.target}). Nothing happens unless you approve.
          </summary>
          {item.action.body !== "" && <pre className="spec">{item.action.body}</pre>}
        </details>
      );
    case "OrderSuggestion":
      return (
        <p>
          {item.suggestion.reason !== "" && (
            <>
              Why: {item.suggestion.reason}
              <br />
            </>
          )}
          No Order starts unless you approve. Only the request and the Target Repo below reach the factory.
        </p>
      );
    case "BrainChange": {
      const { proposal, proposedBy } = item;
      return (
        <details open>
          <summary>
            {PROPOSAL_LABELS[proposal.kind]}, proposed by the {proposedBy.role.toUpperCase()} Run
          </summary>
          {proposal.kind === "decision" && proposal.corrects && (
            <p>
              Corrects <Link href={`/brain/${proposal.corrects}`}>{proposal.corrects}</Link>
            </p>
          )}
          {proposal.kind === "lesson" && proposal.scope === "repo" && (
            <p data-testid="lesson-destination">
              Approving opens a pull request adding it to the Target Repo&apos;s{" "}
              {proposal.path ? <code>{proposal.path}</code> : "agent instructions (CLAUDE.md or AGENTS.md)"}.
            </p>
          )}
          <pre className="spec">{proposal.text}</pre>
        </details>
      );
    }
    case "CreateRepo":
      return (
        <p>
          <InboxWords text={createRepoText(item.targetRepo)} />
        </p>
      );
    case "DeliveryRefused":
      return (
        <p data-testid="delivery-refused">
          Couldn&apos;t deliver branch <code>{item.branch}</code> into your folder ({item.tries} {item.tries === 1 ? "try" : "tries"}):{" "}
          {item.reason} The factory tries again at{" "}
          <time dateTime={item.nextTryAt} data-testid="delivery-next-try">
            {new Date(item.nextTryAt).toLocaleString()}
          </time>
          .
        </p>
      );
  }
}

/**
 * A Delivered branch: where it is in the owner's folder, the exact command
 * that merges it, its diff stat, and the patch (cut short at a bound).
 */
function Delivered({ delivered }: { delivered: DeliveredBranch }) {
  return (
    <div className="delivered" data-testid="delivered-branch">
      <p>
        <InboxWords text={deliveredBranchText(delivered)} />
      </p>
      <pre className="merge-command" data-testid="merge-command">
        {delivered.mergeCommand}
      </pre>
      <pre className="spec" data-testid="delivered-stat">
        {delivered.stat === "" ? "No changes." : delivered.stat}
      </pre>
      {delivered.patch !== "" && (
        <details>
          <summary>Patch{delivered.patchTruncated ? " (cut short)" : ""}</summary>
          <pre className="spec" data-testid="delivered-patch">
            {delivered.patch}
          </pre>
        </details>
      )}
    </div>
  );
}

/** One of two choices that need no comment, such as Continue or Stop at a cap, or Retry or Take over for a failed Ticket. */
function Choice({ item }: { item: Exclude<InboxItem, { kind: "Question" | "SeamCheck" }> }) {
  const labels = decisionLabels(item);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  async function decide(decision: "approve" | "reject") {
    setSending(true);
    setError(null);
    const result = await sendCommand({ type: "ResolveInboxItem", itemId: item.id, decision, from: "ui" });
    if (!result.ok) setError(result.error);
    setSending(false);
  }

  return (
    <div className="decision">
      <div className="abandon">
        <button type="button" onClick={() => decide("approve")} disabled={sending}>
          {labels.approve}
        </button>
        <button type="button" className="danger" onClick={() => decide("reject")} disabled={sending}>
          {labels.reject}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

/**
 * An Order the Assistant suggests, held in fields the owner can rewrite.
 * Start Order sends whatever the fields hold; Dismiss drops the suggestion.
 */
function SuggestionDecision({ item }: { item: Extract<InboxItem, { kind: "OrderSuggestion" }> }) {
  const labels = INBOX_DECISION_LABELS.OrderSuggestion;
  const [request, setRequest] = useState(item.suggestion.request);
  const [targetRepo, setTargetRepo] = useState(item.suggestion.targetRepo ?? "");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  async function decide(decision: "approve" | "reject") {
    setSending(true);
    setError(null);
    const result = await sendCommand({
      type: "ResolveInboxItem",
      itemId: item.id,
      decision,
      ...(decision === "approve" && { request, targetRepo }),
      from: "ui",
    });
    if (!result.ok) setError(result.error);
    setSending(false);
  }

  function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void decide("approve");
  }

  return (
    <form className="decision" onSubmit={start} aria-label="Decide on the Order suggestion">
      <label>
        Request
        <textarea value={request} onChange={(e) => setRequest(e.target.value)} rows={3} required />
      </label>
      <label>
        Target Repo
        <input value={targetRepo} onChange={(e) => setTargetRepo(e.target.value)} placeholder="owner/name or ~/path/to/repo" required />
      </label>
      <div className="abandon">
        <button type="submit" disabled={sending}>
          {labels.approve}
        </button>
        <button type="button" className="danger" onClick={() => decide("reject")} disabled={sending}>
          {labels.reject}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

/** Answers an agent's Question, which resumes its Run. The item leaves the list when the Foreman says it is answered. */
function QuestionAnswer({ itemId }: { itemId: string }) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSending(true);
    setError(null);
    const result = await sendCommand({ type: "AnswerQuestion", itemId, text, from: "ui" });
    if (!result.ok) setError(result.error);
    setSending(false);
  }

  return (
    <form className="decision" onSubmit={submit} aria-label="Answer the Question">
      <label>
        Your answer
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} required />
      </label>
      {error && <p role="alert">{error}</p>}
      <button type="submit" disabled={sending}>
        Send answer
      </button>
    </form>
  );
}

/**
 * Approve, or reject with a comment; a merge Gate's rejection also says
 * whether the Order goes back to Building or to Grilling. The item leaves the
 * list when the Foreman says it is resolved.
 */
function Decision({
  itemId,
  labels = { approve: "Approve", reject: "Reject" },
  returns = false,
}: {
  itemId: string;
  labels?: Readonly<Record<"approve" | "reject", string>>;
  returns?: boolean;
}) {
  const [rejecting, setRejecting] = useState(false);
  const [comment, setComment] = useState("");
  const [backTo, setBackTo] = useState<MergeGateReturn | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  async function decide(decision: "approve" | "reject") {
    setSending(true);
    setError(null);
    const result = await sendCommand({
      type: "ResolveInboxItem",
      itemId,
      decision,
      ...(decision === "reject" && { comment }),
      ...(decision === "reject" && backTo !== undefined && { backTo }),
      from: "ui",
    });
    if (!result.ok) setError(result.error);
    setSending(false);
  }

  function reject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void decide("reject");
  }

  return (
    <div className="decision">
      {rejecting ? (
        <form onSubmit={reject} aria-label="Reject with a comment">
          <label>
            What should change?
            <textarea value={comment} onChange={(e) => setComment(e.target.value)} rows={3} required />
          </label>
          {returns && (
            <fieldset>
              <legend>Where should the Order go?</legend>
              {MERGE_GATE_RETURNS.map((choice) => (
                <label key={choice}>
                  <input
                    type="radio"
                    name={`back-to-${itemId}`}
                    value={choice}
                    checked={backTo === choice}
                    onChange={() => setBackTo(choice)}
                    required
                  />
                  {RETURN_LABELS[choice]}
                </label>
              ))}
            </fieldset>
          )}
          <div className="abandon">
            <button type="submit" className="danger" disabled={sending}>
              Reject
            </button>
            <button type="button" className="secondary" onClick={() => setRejecting(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <div className="abandon">
          <button type="button" onClick={() => decide("approve")} disabled={sending}>
            {labels.approve}
          </button>
          <button type="button" className="danger" onClick={() => setRejecting(true)}>
            {labels.reject}…
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
