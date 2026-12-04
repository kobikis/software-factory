"use client";

import type { InboxItem, OrderView } from "@software-factory/foreman";
import { INBOX_DECISION_LABELS, rejectionNeedsComment } from "@software-factory/foreman/client";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { usd } from "../cost-format";
import { sendCommand } from "../send-command";
import { useForemanOrders } from "../use-foreman-orders";

const KIND_LABELS: Record<InboxItem["kind"], string> = {
  SpecGate: "Spec Gate",
  OrderCap: "Order cap",
  MonthlyCeiling: "Monthly ceiling",
};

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
      {rejectionNeedsComment(item.kind) ? <Decision itemId={item.id} /> : <Choice item={item} />}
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
    case "OrderCap":
      return (
        <p>
          Spent {usd(item.spentUsd)} of its {usd(item.capUsd)} cap. Continue raises the cap; Stop abandons the Order.
        </p>
      );
    case "MonthlyCeiling":
      return (
        <p>
          Spent {usd(item.spentUsd)} this month ({item.month}). Running Runs finish; no new Run starts until you continue,
          the month ends, or the ceiling is raised in <Link href="/settings">Settings</Link>.
        </p>
      );
  }
}

/** One of two choices that need no comment, such as Continue or Stop at a cap. */
function Choice({ item }: { item: InboxItem }) {
  const labels = INBOX_DECISION_LABELS[item.kind];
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
