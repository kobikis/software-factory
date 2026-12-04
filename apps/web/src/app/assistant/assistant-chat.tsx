"use client";

import type { AssistantApprovalView, AssistantTaskView, Surface } from "@software-factory/foreman";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { tokenBreakdown, tokens, usd } from "../cost-format";
import { sendCommand } from "../send-command";
import { useForemanOrders } from "../use-foreman-orders";

const SURFACE_LABELS: Record<Surface, string> = { slack: "Slack", ui: "UI" };

/** The Assistant chat: every Assistant Task, from either Surface, oldest first, and a box to ask a new one. */
export function AssistantChat() {
  const { assistantTasks, status } = useForemanOrders();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSending(true);
    setError(null);
    const result = await sendCommand({ type: "StartAssistantTask", text, from: "ui" });
    if (result.ok) setText("");
    else setError(result.error);
    setSending(false);
  }

  return (
    <section aria-labelledby="assistant-tasks-heading">
      <header>
        <h2 id="assistant-tasks-heading">Tasks</h2>
        <span className="status" data-testid="assistant-status">
          {status}
        </span>
      </header>
      {assistantTasks.length === 0 ? (
        <p className="status">No Assistant Tasks yet.</p>
      ) : (
        <ol className="conversation" aria-label="Assistant Tasks">
          {assistantTasks.map((task) => (
            <AssistantTask key={task.id} task={task} />
          ))}
        </ol>
      )}
      <form onSubmit={submit} aria-label="New Assistant Task">
        <label>
          Ask the Assistant
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} />
        </label>
        {error && <p role="alert">{error}</p>}
        <button type="submit" disabled={sending}>
          Ask
        </button>
      </form>
    </section>
  );
}

function AssistantTask({ task }: { task: AssistantTaskView }) {
  return (
    <li className="message message-owner">
      <span className="message-meta">
        <strong>Owner</strong> · via {SURFACE_LABELS[task.from]}
        <time dateTime={task.startedAt}> · {new Date(task.startedAt).toLocaleString()}</time>
      </span>
      <p>{task.text}</p>
      <span className="message-meta">
        <strong>Assistant</strong>
        {task.status === "Working" && <span> · working…</span>}
        {task.cost && (
          <span title={`Estimated Cost; ${tokenBreakdown(task.cost)}`}>
            {" "}
            · {usd(task.cost.estimatedUsd)} · {tokens(task.cost)}
          </span>
        )}
      </span>
      {task.result !== undefined && <p className="assistant-result">{task.result}</p>}
      {task.failure !== undefined && <p role="status">Couldn&apos;t do that: {task.failure}</p>}
      {task.approvals && task.approvals.length > 0 && (
        <ul aria-label="Waiting for your approval or decided">
          {task.approvals.map((approval) => (
            <Approval key={approval.itemId} approval={approval} />
          ))}
        </ul>
      )}
    </li>
  );
}

const APPROVAL_STATUS: Record<AssistantApprovalView["status"], string> = {
  Waiting: "waiting for you in the Inbox",
  Approved: "approved",
  Rejected: "rejected",
  Done: "done",
  Failed: "couldn't be done",
};

/** An action the Task proposed or an Order it suggested, and where it stands. */
function Approval({ approval }: { approval: AssistantApprovalView }) {
  const what = approval.kind === "AssistantAction" ? "Action" : "Order suggestion";
  const status =
    approval.kind === "OrderSuggestion" && approval.status === "Approved"
      ? "Order started"
      : approval.kind === "OrderSuggestion" && approval.status === "Rejected"
        ? "dismissed"
        : APPROVAL_STATUS[approval.status];
  return (
    <li>
      {what}: {approval.summary} ({approval.status === "Waiting" ? <Link href="/inbox">{status}</Link> : status})
      {approval.orderId && (
        <>
          {" "}
          <Link href={`/orders/${approval.orderId}`}>Open the Order</Link>
        </>
      )}
      {approval.detail && <>. {approval.detail}</>}
    </li>
  );
}
