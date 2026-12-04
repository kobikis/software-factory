"use client";

import type { OrderView } from "@software-factory/foreman";
import { useState, type FormEvent } from "react";
import { tokenBreakdown, tokens, usd } from "../../cost-format";
import { sendCommand } from "../../send-command";

/** The Order's Cost: its total against its cap, by Role, and each of its Runs live. */
export function OrderCost({ order }: { order: OrderView }) {
  const open = order.phase !== "Abandoned" && order.phase !== "Closed";
  const { total, byRole } = order.cost;

  return (
    <section aria-labelledby="order-cost-heading" className="order-cost">
      <h2 id="order-cost-heading">Cost</h2>
      <p>
        <strong data-testid="order-cost" title={tokenBreakdown(total)}>
          {usd(total.estimatedUsd)}
        </strong>{" "}
        <span className="status">
          · {tokens(total)} · cap <span data-testid="order-cap">{usd(order.costCapUsd)}</span>
        </span>
      </p>
      {byRole.length > 0 && (
        <table aria-label="Cost by Role">
          <thead>
            <tr>
              <th scope="col">Role</th>
              <th scope="col">Cost</th>
              <th scope="col">Tokens</th>
            </tr>
          </thead>
          <tbody>
            {byRole.map(({ role, cost }) => (
              <tr key={role}>
                <th scope="row">{role}</th>
                <td>{usd(cost.estimatedUsd)}</td>
                <td title={tokenBreakdown(cost)}>{tokens(cost)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {order.runs.length > 0 && (
        <ol className="runs" aria-label="Runs">
          {order.runs.map((run) => (
            <li key={run.id} className="run">
              <strong>{run.role.toUpperCase()}</strong>
              {run.ticketId !== undefined && <span>Ticket #{run.ticketId}</span>}
              <span className="status">{run.status}</span>
              <span title={run.cost ? tokenBreakdown(run.cost) : undefined}>
                {run.cost ? `${usd(run.cost.estimatedUsd)} · ${tokens(run.cost)}` : "no Cost yet"}
              </span>
            </li>
          ))}
        </ol>
      )}
      {open && <CapForm orderId={order.id} capUsd={order.costCapUsd} />}
    </section>
  );
}

function CapForm({ orderId, capUsd }: { orderId: string; capUsd: number }) {
  const [value, setValue] = useState(String(capUsd));
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSending(true);
    setError(null);
    const result = await sendCommand({ type: "SetOrderCap", orderId, capUsd: Number(value), from: "ui" });
    if (!result.ok) setError(result.error);
    setSending(false);
  }

  return (
    <form onSubmit={submit} aria-label="Set the Order's cap" className="inline-form">
      <label>
        Order cap ($)
        <input type="number" step="any" value={value} onChange={(e) => setValue(e.target.value)} />
      </label>
      <button type="submit" className="secondary" disabled={sending}>
        Set cap
      </button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
