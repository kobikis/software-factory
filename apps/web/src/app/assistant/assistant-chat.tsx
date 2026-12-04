"use client";

import type { AssistantTaskView, Surface } from "@software-factory/foreman";
import { useState, type FormEvent } from "react";
import { usd } from "../cost-format";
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
        {task.cost && <span title="Estimated Cost"> · {usd(task.cost.estimatedUsd)}</span>}
      </span>
      {task.result !== undefined && <p className="assistant-result">{task.result}</p>}
      {task.failure !== undefined && <p role="status">Couldn&apos;t do that: {task.failure}</p>}
    </li>
  );
}
