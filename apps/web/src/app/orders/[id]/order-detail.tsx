"use client";

import type { ConversationMessage, OrderView, Surface } from "@software-factory/foreman";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { sendCommand } from "../../send-command";
import { useForemanOrders } from "../../use-foreman-orders";
import { usd } from "../../cost-format";
import { ChecksList } from "../../checks-list";
import { TargetRepo } from "../../target-repo";
import { OrderCost } from "./order-cost";
import { HoldoutResults } from "./holdout-results";
import { InboxWords } from "../../inbox-words";
import { deliveredBranchText, mergeGateDeliveredText, pullRequestName } from "@software-factory/foreman/client";
import { RunDrillDown } from "./run-drill-down";
import { TicketCommits } from "./ticket-commits";
import { TicketGraph } from "./ticket-graph";

const SURFACE_LABELS: Record<Surface, string> = { slack: "Slack", ui: "UI" };

/** One Order: its phase, its conversation, and what the owner can do now. */
export function OrderDetail({ orderId }: { orderId: string }) {
  const { orders, status } = useForemanOrders();
  const order = orders.find((candidate) => candidate.id === orderId);

  if (!order) {
    return <p className="status">{status === "Live" ? "There is no such Order." : "Loading…"}</p>;
  }
  const open = order.phase !== "Abandoned" && order.phase !== "Closed";
  // Set when the merge Gate's pull request is a Delivered branch, on a Local repo.
  const delivered = order.mergeGate?.pullRequest.delivered;

  return (
    <article className="order-detail">
      <h1>{order.request}</h1>
      <p className="order-meta">
        <span className="phase" data-testid="order-phase">
          {order.phase}
        </span>
        <TargetRepo order={order} />
        <span className="status">{status}</span>
      </p>
      <h2 id="conversation-heading">Conversation</h2>
      {order.conversation.length === 0 ? (
        <p className="status">Nothing said yet.</p>
      ) : (
        <ol className="conversation" aria-label="Conversation">
          {order.conversation.map((message) => (
            <Message key={message.id} message={message} />
          ))}
        </ol>
      )}
      {order.spec && (
        <>
          <h2>Spec</h2>
          <details open={order.phase === "SpecGate"}>
            <summary>
              {order.spec.title} (Ticket #{order.spec.ticketId})
            </summary>
            <pre className="spec">{order.spec.body}</pre>
          </details>
        </>
      )}
      {order.tickets.length > 0 && <TicketGraph tickets={order.tickets} />}
      {order.integrationBranch !== undefined && (
        <TicketCommits integrationBranch={order.integrationBranch} tickets={order.tickets} />
      )}
      {order.holdout && <HoldoutResults holdout={order.holdout} />}
      {order.mergeGate && (
        <section aria-labelledby="merge-pr-heading">
          <h2 id="merge-pr-heading">{delivered ? "Delivered branch" : "Merge PR"}</h2>
          {delivered ? (
            <p data-testid="merge-pr">
              <InboxWords text={mergeGateDeliveredText(delivered)} /> <InboxWords text={deliveredBranchText(delivered)} />{" "}
              <code>{delivered.mergeCommand}</code>
              {order.mergeGate.checking && " · waiting for its Checks…"}
            </p>
          ) : (
            <p>
              <a href={order.mergeGate.pullRequest.url} target="_blank" rel="noreferrer" data-testid="merge-pr">
                {pullRequestName(order.mergeGate.pullRequest)}
              </a>{" "}
              from {order.integrationBranch} to main
              {order.mergeGate.checking && " · waiting for its Checks…"}
            </p>
          )}
          <ChecksList checks={order.mergeGate.checks} />
        </section>
      )}
      <RunDrillDown order={order} />
      {order.dossier && (
        <p>
          The Order&apos;s record in the Brain: <Link href={`/brain/${order.dossier}`}>Dossier</Link>
        </p>
      )}
      <OrderCost order={order} />
      {open && order.hold?.reason === "OrderCap" && (
        <p className="on-hold" data-testid="order-hold">
          On hold: it reached its {usd(order.costCapUsd)} cap. It starts no new Runs until you continue or stop it in the{" "}
          <Link href="/inbox">Inbox</Link>, or raise its cap.
        </p>
      )}
      {open && order.hold?.reason === "PlanLimit" && (
        <p className="on-hold" data-testid="order-hold">
          On hold: Claude&apos;s plan limit was reached. It starts no new Runs until the limit resets
          {order.hold.until !== undefined && (
            <>
              {" "}
              at <time dateTime={order.hold.until}>{new Date(order.hold.until).toLocaleString()}</time>
            </>
          )}
          , then resumes on its own.
        </p>
      )}
      {order.phase === "SpecGate" && (
        <p data-testid="gate-notice">
          The spec is waiting for your approval in the <Link href="/inbox">Inbox</Link>.
        </p>
      )}
      {order.phase === "MergeGate" && order.mergeGate && !order.mergeGate.checking && (
        <p data-testid="gate-notice">
          {delivered ? (
            <>
              The branch is waiting for you to merge it in your repo; then press Done in the <Link href="/inbox">Inbox</Link>.
            </>
          ) : (
            <>
              The PR is waiting for you to merge it in the <Link href="/inbox">Inbox</Link>.
            </>
          )}
        </p>
      )}
      {open && order.queued && (
        <p data-testid="queued-notice">
          Waiting: {order.targetRepo} already has as many open Orders as <Link href="/settings">Settings</Link> allow. It
          starts when one of them merges or is abandoned.
        </p>
      )}
      {open && <QuestionsNotice order={order} />}
      {open && order.awaitingAnswer && <AnswerForm orderId={order.id} />}
      {open && !order.awaitingAnswer && order.phase !== "SpecGate" && order.phase !== "MergeGate" && (
        <p className="status">{working(order)}</p>
      )}
      {open && <AbandonButton orderId={order.id} />}
    </article>
  );
}

/** Tickets whose Implementer asked a Question wait on the owner's answer in the Inbox. */
function QuestionsNotice({ order }: { order: OrderView }) {
  const waiting = order.tickets.filter((ticket) => ticket.state === "NeedsInfo").length;
  if (waiting === 0) return null;
  return (
    <p data-testid="questions-notice">
      {waiting === 1 ? "A Ticket's Implementer asks" : `${waiting} Tickets' Implementers ask`} you a Question in the{" "}
      <Link href="/inbox">Inbox</Link>.
      {order.phase === "Paused" && " The Order is paused until you answer."}
    </p>
  );
}

function working(order: OrderView): string {
  const ticketRuns = order.runs.filter((run) => run.ticketId !== undefined && run.status === "Running").length;
  if (ticketRuns > 0) return `${ticketRuns} Ticket ${ticketRuns === 1 ? "Run is" : "Runs are"} working…`;
  if (order.runs.some((run) => run.role === "verifier" && run.status === "Running")) return "The Verifier is working…";
  if (order.runs.some((run) => run.status === "Running")) return "The PM is working…";
  return order.tickets.some((ticket) => ticket.state === "NeedsInfo") ? "Waiting on your answers." : "Nothing is waiting on you.";
}

function Message({ message }: { message: ConversationMessage }) {
  return (
    <li className={`message message-${message.author.toLowerCase()}`}>
      <span className="message-meta">
        <strong data-testid="author">{message.author}</strong>
        {message.from && message.author === "Owner" && <span> · via {SURFACE_LABELS[message.from]}</span>}
        <time dateTime={message.at}> · {new Date(message.at).toLocaleString()}</time>
      </span>
      {message.round && <strong className="round-title">Grilling round {message.round.number}</strong>}
      {message.text && <p>{message.text}</p>}
      {message.round && (
        <div className="questions">
          {message.round.questions.map((question) => (
            <div key={question.number} className="question">
              <p>
                <strong>{question.number}.</strong> {question.question}
              </p>
              {question.recommendedAnswer !== undefined && (
                <p className="recommended">Recommended: {question.recommendedAnswer}</p>
              )}
            </div>
          ))}
        </div>
      )}
    </li>
  );
}

function AnswerForm({ orderId }: { orderId: string }) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSending(true);
    setError(null);
    const result = await sendCommand({ type: "Answer", orderId, text, from: "ui" });
    if (result.ok) setText("");
    else setError(result.error);
    setSending(false);
  }

  return (
    <form onSubmit={submit} aria-label="Answer the PM">
      <label>
        Your answer
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={3}
          placeholder="e.g. 1 yes, 2 no"
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <button type="submit" disabled={sending}>
        Send answer
      </button>
    </form>
  );
}

function AbandonButton({ orderId }: { orderId: string }) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function abandon() {
    const result = await sendCommand({ type: "AbandonOrder", orderId, from: "ui" });
    if (!result.ok) setError(result.error);
    setConfirming(false);
  }

  return (
    <div className="abandon">
      {confirming ? (
        <>
          <span>Stop this Order and its Runs for good?</span>
          <button type="button" className="danger" onClick={abandon}>
            Yes, abandon it
          </button>
          <button type="button" className="secondary" onClick={() => setConfirming(false)}>
            Keep it
          </button>
        </>
      ) : (
        <button type="button" className="secondary" onClick={() => setConfirming(true)}>
          Abandon Order
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
