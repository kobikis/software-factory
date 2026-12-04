"use client";

import type { ForemanEvent, OrderView } from "@software-factory/foreman";
import { useEffect, useState } from "react";

export type ConnectionStatus = "Connecting…" | "Live" | "Reconnecting…";

/**
 * The Orders as the Foreman reports them, live. It holds no rules: it keeps
 * the snapshot it is sent and replaces an Order whenever an event carries one.
 */
export function useForemanOrders(): { orders: readonly OrderView[]; status: ConnectionStatus } {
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

  return { orders, status };
}

function upsert(orders: readonly OrderView[], order: OrderView): readonly OrderView[] {
  const index = orders.findIndex((existing) => existing.id === order.id);
  return index === -1 ? [...orders, order] : orders.with(index, order);
}
