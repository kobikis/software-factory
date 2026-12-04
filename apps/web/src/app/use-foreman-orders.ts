"use client";

import type { ForemanEvent, InboxItem, OrderView } from "@software-factory/foreman";
import { useEffect, useState } from "react";

export type ConnectionStatus = "Connecting…" | "Live" | "Reconnecting…";

/** What `/api/events` sends first on every connection. */
interface Snapshot {
  readonly orders: OrderView[];
  readonly inbox: InboxItem[];
}

/**
 * The Orders and the Inbox as the Foreman reports them, live. It holds no
 * rules: it keeps the snapshot it is sent, replaces an Order whenever an event
 * carries one, and adds or drops Inbox items as they open and resolve.
 */
export function useForemanOrders(): {
  orders: readonly OrderView[];
  inbox: readonly InboxItem[];
  status: ConnectionStatus;
} {
  const [orders, setOrders] = useState<readonly OrderView[]>([]);
  const [inbox, setInbox] = useState<readonly InboxItem[]>([]);
  const [status, setStatus] = useState<ConnectionStatus>("Connecting…");

  useEffect(() => {
    const source = new EventSource("/api/events");
    source.addEventListener("snapshot", (message) => {
      const snapshot = JSON.parse(message.data) as Snapshot;
      setOrders(snapshot.orders);
      setInbox(snapshot.inbox);
      setStatus("Live");
    });
    source.onmessage = (message) => {
      const event = JSON.parse(message.data) as ForemanEvent;
      const { order } = event;
      if (order) setOrders((current) => upsert(current, order));
      if (event.type === "InboxItemOpened") setInbox((current) => [...current.filter((item) => item.id !== event.item.id), event.item]);
      if (event.type === "InboxItemResolved") setInbox((current) => current.filter((item) => item.id !== event.item.id));
    };
    source.onerror = () => setStatus("Reconnecting…");
    return () => source.close();
  }, []);

  return { orders, inbox, status };
}

function upsert(orders: readonly OrderView[], order: OrderView): readonly OrderView[] {
  const index = orders.findIndex((existing) => existing.id === order.id);
  return index === -1 ? [...orders, order] : orders.with(index, order);
}
