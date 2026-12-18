"use client";

import type {
  AssistantNotice,
  AssistantTaskView,
  ConnectionView,
  CostReport,
  DrainView,
  ForemanEvent,
  InboxItem,
  McpConnectionView,
  OrderView,
  SandboxImageChanged,
  ScheduleView,
  Settings,
  TodoView,
  WatchView,
} from "@software-factory/foreman";
import { withRecentlyResolved } from "@software-factory/foreman/client";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { reconnectDelayMs, statusAfterDrop, type ConnectionStatus } from "@/lib/live-connection";
import { showToast } from "@/lib/show-toast";
import { inboxToast } from "@/lib/toasts";

export type { ConnectionStatus } from "@/lib/live-connection";

/** What `/api/events` sends first on every connection. */
interface Snapshot {
  readonly orders: OrderView[];
  readonly inbox: InboxItem[];
  readonly resolvedInbox: InboxItem[];
  readonly costs: CostReport;
  readonly settings: Settings;
  readonly assistantTasks: AssistantTaskView[];
  readonly assistantNotices: AssistantNotice[];
  readonly schedules: ScheduleView[];
  /** Missing from an older server. */
  readonly todos?: TodoView[];
  /** Missing from an older server. */
  readonly watches?: WatchView[];
  readonly connections: ConnectionView[];
  /** Missing from an older server. */
  readonly mcpConnections?: McpConnectionView[];
  /** Missing unless the factory drains (restart when idle). */
  readonly drain?: DrainView;
}

/** The Foreman's state as the UI sees it, live. */
export interface ForemanState {
  readonly orders: readonly OrderView[];
  readonly inbox: readonly InboxItem[];
  /** The latest resolved Inbox items, newest first, each with its resolution. */
  readonly resolvedInbox: readonly InboxItem[];
  /** Undefined until the first snapshot arrives. */
  readonly costs: CostReport | undefined;
  /** Undefined until the first snapshot arrives. */
  readonly settings: Settings | undefined;
  readonly assistantTasks: readonly AssistantTaskView[];
  /** The Assistant's digests and urgent news, oldest first. */
  readonly assistantNotices: readonly AssistantNotice[];
  /** The owner's scheduled Assistant Tasks, in the order they were made. */
  readonly schedules: readonly ScheduleView[];
  /** The owner's to-dos, in the order they were added: open (snoozed or not) and done in the last 7 days. */
  readonly todos: readonly TodoView[];
  /** The owner's watches (spec #262), in the order they were made. */
  readonly watches: readonly WatchView[];
  /** Each connection (Slack, GitHub for the Assistant, the Assistant's model) and its state; empty until the first snapshot. */
  readonly connections: readonly ConnectionView[];
  /** The owner's MCP connections, in the order they were added; empty until the first snapshot. */
  readonly mcpConnections: readonly McpConnectionView[];
  /** When the owner last cleared what the Assistant read, if since this page loaded: its Activity tab reads the log again. */
  readonly assistantActivityClearedAt?: string;
  /** The latest change to a Target Repo's sandbox image (or the base image's), if since this page loaded: its page reads it again. */
  readonly sandboxImageChanged?: SandboxImageChanged;
  /** The restart the owner asked for when idle, while it waits for the work in flight; undefined when none. */
  readonly drain?: DrainView | undefined;
  /** The event stream's state, which the sidebar's connection dot shows. */
  readonly status: ConnectionStatus;
}

const INITIAL: ForemanState = {
  orders: [],
  inbox: [],
  resolvedInbox: [],
  costs: undefined,
  settings: undefined,
  assistantTasks: [],
  assistantNotices: [],
  schedules: [],
  todos: [],
  watches: [],
  connections: [],
  mcpConnections: [],
  status: "Connecting…",
};

const ForemanContext = createContext<ForemanState | undefined>(undefined);

/**
 * Holds the UI's one connection to the Foreman's event stream, for every page
 * inside the app shell. It holds no rules: it keeps the snapshot it is sent,
 * replaces an Order or an Assistant Task whenever an event carries one, drops a
 * deleted Order (and its Inbox items), adds or
 * drops Inbox items as they open and resolve (keeping the latest resolved ones), and keeps the latest totals and
 * Settings. When the stream drops it reconnects with backoff (a fresh snapshot
 * replaces everything), and it toasts each Inbox item that opens.
 */
export function ForemanProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<ForemanState>(INITIAL);

  useEffect(() => {
    let source: EventSource | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    const update = (change: (current: ForemanState) => Partial<ForemanState>) =>
      setState((current) => ({ ...current, ...change(current) }));

    function connect() {
      clearTimeout(retry);
      source?.close();
      const opened = new EventSource("/api/events");
      source = opened;
      opened.addEventListener("snapshot", (message) => {
        const snapshot = JSON.parse(message.data) as Snapshot;
        failures = 0;
        // Over INITIAL, so a field an older server leaves out keeps its empty value.
        setState({ ...INITIAL, ...snapshot, status: "Live" });
      });
      opened.onmessage = (message) => {
        const event = JSON.parse(message.data) as ForemanEvent;
        if (event.type === "InboxItemOpened") showToast(inboxToast(event.item));
        update((current) => apply(current, event));
      };
      opened.onerror = () => {
        // Retry on our own schedule, not EventSource's fixed one.
        opened.close();
        failures += 1;
        update(() => ({ status: statusAfterDrop({ failures, online: navigator.onLine }) }));
        retry = setTimeout(connect, reconnectDelayMs(failures));
      };
    }

    const offline = () => {
      source?.close();
      failures = Math.max(failures, 1);
      update(() => ({ status: "Offline" }));
      clearTimeout(retry);
      retry = setTimeout(connect, reconnectDelayMs(failures));
    };
    const online = () => {
      update(() => ({ status: "Reconnecting…" }));
      connect();
    };
    window.addEventListener("offline", offline);
    window.addEventListener("online", online);
    connect();
    return () => {
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", online);
      clearTimeout(retry);
      source?.close();
    };
  }, []);

  return <ForemanContext value={state}>{children}</ForemanContext>;
}

/** What one Foreman event changes. */
function apply(current: ForemanState, event: ForemanEvent): Partial<ForemanState> {
  const change: { -readonly [K in keyof ForemanState]?: ForemanState[K] } = {};
  if (event.order) change.orders = upsert(current.orders, event.order);
  if (event.type === "OrderDeleted") {
    // A deleted Order leaves every page at once, with anything of it in the Inbox.
    const other = <T extends { readonly orderId?: string }>(item: T) => item.orderId !== event.orderId;
    change.orders = current.orders.filter((order) => order.id !== event.orderId);
    change.inbox = current.inbox.filter(other);
    change.resolvedInbox = current.resolvedInbox.filter(other);
  }
  if (event.type === "InboxItemOpened") change.inbox = [...current.inbox.filter((item) => item.id !== event.item.id), event.item];
  if (event.type === "InboxItemUpdated") change.inbox = current.inbox.map((item) => (item.id === event.item.id ? event.item : item));
  if (event.type === "InboxItemResolved") {
    change.inbox = current.inbox.filter((item) => item.id !== event.item.id);
    change.resolvedInbox = withRecentlyResolved(current.resolvedInbox, event.item);
  }
  if (event.type === "CostUpdated") change.costs = event.report;
  if (event.type === "SettingsChanged") change.settings = event.settings;
  const task = "task" in event ? event.task : event.type === "CostUpdated" ? event.assistantTask : undefined;
  if (task) change.assistantTasks = upsert(current.assistantTasks, task);
  if (event.type === "AssistantNoticePosted") change.assistantNotices = upsert(current.assistantNotices, event.notice);
  if (event.type === "ConnectionChanged") {
    change.connections = current.connections.map((connection) => (connection.name === event.connection.name ? event.connection : connection));
  }
  if (event.type === "McpConnectionChanged") {
    // A renamed connection replaces the one it was.
    const was = event.previousName ?? event.connection.name;
    const at = current.mcpConnections.findIndex((connection) => connection.name === was);
    change.mcpConnections = at === -1 ? [...current.mcpConnections, event.connection] : current.mcpConnections.with(at, event.connection);
  }
  if (event.type === "McpConnectionRemoved") change.mcpConnections = current.mcpConnections.filter((connection) => connection.name !== event.name);
  if (event.type === "AssistantActivityCleared") change.assistantActivityClearedAt = event.at;
  if (event.type === "SandboxImageChanged") change.sandboxImageChanged = event;
  if (event.type === "DrainChanged") change.drain = event.drain;
  if (event.type === "ScheduleCreated" || event.type === "ScheduleChanged" || event.type === "ScheduleRan" || event.type === "ScheduleSkipped" || event.type === "ScheduleTracked") {
    const gone = event.type === "ScheduleChanged" && (event.change === "deleted" || event.change === "rejected");
    change.schedules = gone ? current.schedules.filter((schedule) => schedule.id !== event.schedule.id) : upsert(current.schedules, event.schedule);
  }
  if (event.type === "WatchCreated" || event.type === "WatchChanged") {
    const gone = event.type === "WatchChanged" && (event.change === "deleted" || event.change === "rejected");
    change.watches = gone ? current.watches.filter((watch) => watch.id !== event.watch.id) : upsert(current.watches, event.watch);
  }
  if (event.type === "TodoChanged") {
    change.todos = event.change === "deleted" ? current.todos.filter((todo) => todo.id !== event.todo.id) : upsert(current.todos, event.todo);
  }
  return change;
}

function upsert<T extends { readonly id: string }>(items: readonly T[], item: T): readonly T[] {
  const index = items.findIndex((existing) => existing.id === item.id);
  return index === -1 ? [...items, item] : items.with(index, item);
}

/**
 * The Orders, the Inbox, the Cost totals, the Settings, the Assistant Tasks and
 * the connections as the Foreman reports them, live, plus the stream's status. Every page in
 * the app shell shares one connection (ForemanProvider in the root layout).
 */
export function useForemanOrders(): ForemanState {
  const state = useContext(ForemanContext);
  if (!state) throw new Error("useForemanOrders needs the ForemanProvider, which the app shell puts around every page.");
  return state;
}
