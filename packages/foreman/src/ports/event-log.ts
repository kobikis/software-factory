import type { ForemanEvent } from "../events.ts";

/**
 * Append-only record of what happened. Rebuildable and never needed for
 * correctness: the Foreman recovers from the tracker and the Brain, not this.
 * It keeps slim rows (ADR-0010), never the Order view an event carries.
 */
export interface EventLog {
  append(event: ForemanEvent): Promise<void>;
  /** Every row, oldest first, but those of event types the Foreman no longer has (an earlier factory's). */
  read(): Promise<readonly EventRecord[]>;
}

/** One event as the log keeps it. */
export interface EventRecord {
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  readonly type: ForemanEvent["type"];
  readonly orderId?: string;
  readonly runId?: string;
  readonly ticketId?: string;
  /** The rest of the event, without the Order view it carries. A RunProgressed row has the Run's latest `activity`. */
  readonly payload: Readonly<Record<string, unknown>>;
}

/** An event as a slim log row: its ids pulled out, its Order view left behind. */
export function eventRecord(event: ForemanEvent): EventRecord {
  const { type, at, order, ...rest } = event as ForemanEvent & { order?: { id: string; runs: readonly { id: string; activity?: readonly unknown[] }[] } };
  const fields = rest as Record<string, unknown>;
  const item = fields.item as { orderId?: unknown; ticketId?: unknown } | undefined;
  const orderId = order?.id ?? text(fields.orderId) ?? text(item?.orderId);
  const runId = text(fields.runId);
  const ticketId = text(fields.ticketId) ?? text(item?.ticketId);
  const payload: Record<string, unknown> = { ...fields };
  if (type === "RunProgressed" && order && runId !== undefined) {
    const activity = order.runs.find((run) => run.id === runId)?.activity?.at(-1);
    if (activity !== undefined) payload.activity = activity;
  }
  return {
    at,
    type,
    ...(orderId !== undefined && { orderId }),
    ...(runId !== undefined && { runId }),
    ...(ticketId !== undefined && { ticketId }),
    payload,
  };
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}
