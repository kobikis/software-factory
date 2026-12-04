"use client";

import type { AssistantNotice, AssistantTaskView, CostReport, ForemanEvent, InboxItem, OrderView, Settings } from "@software-factory/foreman";
import { useEffect, useState } from "react";

export type ConnectionStatus = "Connecting…" | "Live" | "Reconnecting…";

/** What `/api/events` sends first on every connection. */
interface Snapshot {
  readonly orders: OrderView[];
  readonly inbox: InboxItem[];
  readonly costs: CostReport;
  readonly settings: Settings;
  readonly assistantTasks: AssistantTaskView[];
  readonly assistantNotices: AssistantNotice[];
}

/**
 * The Orders, the Inbox, the Cost totals, the Settings and the Assistant Tasks
 * as the Foreman reports them, live. It holds no rules: it keeps the snapshot
 * it is sent, replaces an Order or an Assistant Task whenever an event carries
 * one, adds or drops Inbox items as they open and resolve, and keeps the
 * latest totals and Settings.
 */
export function useForemanOrders(): {
  orders: readonly OrderView[];
  inbox: readonly InboxItem[];
  /** Undefined until the first snapshot arrives. */
  costs: CostReport | undefined;
  settings: Settings | undefined;
  assistantTasks: readonly AssistantTaskView[];
  /** The Assistant's digests and urgent news, oldest first. */
  assistantNotices: readonly AssistantNotice[];
  status: ConnectionStatus;
} {
  const [orders, setOrders] = useState<readonly OrderView[]>([]);
  const [inbox, setInbox] = useState<readonly InboxItem[]>([]);
  const [costs, setCosts] = useState<CostReport | undefined>(undefined);
  const [settings, setSettings] = useState<Settings | undefined>(undefined);
  const [assistantTasks, setAssistantTasks] = useState<readonly AssistantTaskView[]>([]);
  const [assistantNotices, setAssistantNotices] = useState<readonly AssistantNotice[]>([]);
  const [status, setStatus] = useState<ConnectionStatus>("Connecting…");

  useEffect(() => {
    const source = new EventSource("/api/events");
    source.addEventListener("snapshot", (message) => {
      const snapshot = JSON.parse(message.data) as Snapshot;
      setOrders(snapshot.orders);
      setInbox(snapshot.inbox);
      setCosts(snapshot.costs);
      setSettings(snapshot.settings);
      setAssistantTasks(snapshot.assistantTasks);
      setAssistantNotices(snapshot.assistantNotices);
      setStatus("Live");
    });
    source.onmessage = (message) => {
      const event = JSON.parse(message.data) as ForemanEvent;
      const { order } = event;
      if (order) setOrders((current) => upsert(current, order));
      if (event.type === "InboxItemOpened") setInbox((current) => [...current.filter((item) => item.id !== event.item.id), event.item]);
      if (event.type === "InboxItemUpdated") setInbox((current) => current.map((item) => (item.id === event.item.id ? event.item : item)));
      if (event.type === "InboxItemResolved") setInbox((current) => current.filter((item) => item.id !== event.item.id));
      if (event.type === "CostUpdated") setCosts(event.report);
      if (event.type === "SettingsChanged") setSettings(event.settings);
      const task = "task" in event ? event.task : event.type === "CostUpdated" ? event.assistantTask : undefined;
      if (task) setAssistantTasks((current) => upsert(current, task));
      if (event.type === "AssistantNoticePosted") setAssistantNotices((current) => upsert(current, event.notice));
    };
    source.onerror = () => setStatus("Reconnecting…");
    return () => source.close();
  }, []);

  return { orders, inbox, costs, settings, assistantTasks, assistantNotices, status };
}

function upsert<T extends { readonly id: string }>(items: readonly T[], item: T): readonly T[] {
  const index = items.findIndex((existing) => existing.id === item.id);
  return index === -1 ? [...items, item] : items.with(index, item);
}
