"use client";

import type { CommandResult, StartOrder } from "@software-factory/foreman";
import { useState, type FormEvent } from "react";

/**
 * Sends a StartOrder command and shows the Foreman's answer. The new Order
 * reaches the board through the event stream, not from here.
 */
export function StartOrderForm() {
  const [request, setRequest] = useState("");
  const [targetRepo, setTargetRepo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSending(true);
    setError(null);
    const command: StartOrder = { type: "StartOrder", request, targetRepo };
    try {
      const response = await fetch("/api/commands", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      });
      const result = (await response.json()) as CommandResult;
      if (result.ok) {
        setRequest("");
        setTargetRepo("");
      } else {
        setError(result.error);
      }
    } catch {
      setError("Couldn't reach the Foreman.");
    } finally {
      setSending(false);
    }
  }

  return (
    <form onSubmit={submit} aria-labelledby="start-order-heading">
      <h2 id="start-order-heading">Start an Order</h2>
      <label>
        Request
        <textarea value={request} onChange={(e) => setRequest(e.target.value)} rows={3} />
      </label>
      <label>
        Target Repo
        <input
          value={targetRepo}
          onChange={(e) => setTargetRepo(e.target.value)}
          placeholder="owner/name"
          autoComplete="off"
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <button type="submit" disabled={sending}>
        Start Order
      </button>
    </form>
  );
}
