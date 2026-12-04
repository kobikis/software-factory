"use client";

import type { ForemanEvent, OrderView } from "@software-factory/foreman";
import { useEffect, useState } from "react";

type ConnectionStatus = "Connecting…" | "Live" | "Reconnecting…";

/**
 * Renders the Orders the Foreman reports. It holds no rules: it shows the
 * snapshot it is sent and replaces an Order whenever an event carries one.
 */
export function OrdersBoard() {
  const [orders, setOrders] = useState<readonly OrderView[]>([]);
  const [status, setStatus] = useState<ConnectionStatus>("Connecting…");

  useEffect(() => {
    const source = new EventSource("/api/events");
    source.addEventListener("snapshot", (message) => {
      setOrders((JSON.parse(message.data) as { orders: OrderView[] }).orders);
      setStatus("Live");
    });
    source.onmessage = (message) => {
      const event = JSON.parse(message.data) as ForemanEvent;
      setOrders((current) => upsert(current, event.order));
    };
    source.onerror = () => setStatus("Reconnecting…");
    return () => source.close();
  }, []);

  return (
    <section aria-labelledby="orders-heading">
      <header>
        <h2 id="orders-heading">Orders</h2>
        <span className="status" data-testid="board-status">
          {status}
        </span>
      </header>
      {orders.length === 0 ? (
        <p className="status">No Orders yet.</p>
      ) : (
        <ul className="board">
          {[...orders].reverse().map((order) => (
            <li key={order.id} className="order">
              <span>{order.request}</span>
              <span className="order-meta">
                <span className="phase">{order.phase}</span>
                <span>{order.targetRepo}</span>
                <time dateTime={order.createdAt}>{new Date(order.createdAt).toLocaleString()}</time>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function upsert(orders: readonly OrderView[], order: OrderView): readonly OrderView[] {
  const index = orders.findIndex((existing) => existing.id === order.id);
  return index === -1 ? [...orders, order] : orders.with(index, order);
}
