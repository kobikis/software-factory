"use client";

import type { InboxItem, OrderView } from "@software-factory/foreman";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { sendCommand } from "../send-command";
import { useForemanOrders } from "../use-foreman-orders";

const KIND_LABELS: Record<InboxItem["kind"], string> = { SpecGate: "Spec Gate", BrainChange: "Brain change" };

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
      <Decision itemId={item.id} />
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
