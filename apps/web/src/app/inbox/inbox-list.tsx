"use client";

import type { InboxItem, OrderView } from "@software-factory/foreman";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { sendCommand } from "../send-command";
import { useForemanOrders } from "../use-foreman-orders";

const KIND_LABELS: Record<InboxItem["kind"], string> = {
  SpecGate: "Spec Gate",
  Question: "Question",
  Onboarding: "Onboarding",
  BrainChange: "Brain change",
  FailedTicket: "Failed Ticket",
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
      {item.kind === "Question" ? (
        <QuestionAnswer itemId={item.id} />
      ) : item.kind === "FailedTicket" ? (
        <RetryOrTakeOver itemId={item.id} />
      ) : (
        <Decision itemId={item.id} />
      )}
    </li>
  );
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
    case "Question":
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
          <pre className="spec">{proposal.text}</pre>
        </details>
      );
    }
  }
}

/** Retries a Ticket that failed every attempt, or leaves it to the owner. The item leaves the list when the Foreman says it is resolved. */
function RetryOrTakeOver({ itemId }: { itemId: string }) {
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  async function decide(decision: "approve" | "reject") {
    setSending(true);
    setError(null);
    const result = await sendCommand({ type: "ResolveInboxItem", itemId, decision, from: "ui" });
    if (!result.ok) setError(result.error);
    setSending(false);
  }

  return (
    <div className="decision">
      <div className="abandon">
        <button type="button" onClick={() => decide("approve")} disabled={sending}>
          Retry
        </button>
        <button type="button" className="secondary" onClick={() => decide("reject")} disabled={sending}>
          Take over
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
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

/** Approve, or reject with a comment. The item leaves the list when the Foreman says it is resolved. */
function Decision({ itemId }: { itemId: string }) {
  const [rejecting, setRejecting] = useState(false);
  const [comment, setComment] = useState("");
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
            Approve
          </button>
          <button type="button" className="danger" onClick={() => setRejecting(true)}>
            Reject…
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
