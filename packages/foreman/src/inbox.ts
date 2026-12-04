import type { SpecView, Surface } from "./orders.ts";

/**
 * Everything currently waiting on the owner. Each kind of item says what it
 * waits for; every Surface lists and resolves the same items (ADR-0005).
 *
 * Agent questions, Brain changes, Assistant actions, plan-limit pauses and the
 * merge Gate join as further members of the union.
 */
export type InboxItem = SpecGateItem | OrderCapItem | MonthlyCeilingItem;

export type InboxItemKind = InboxItem["kind"];

/** An Inbox item's own fields, before the Foreman gives it an id and an opening time. */
export type NewInboxItem = InboxItem extends infer Item ? (Item extends InboxItem ? Omit<Item, "id" | "openedAt"> : never) : never;

interface InboxItemBase {
  readonly id: string;
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly openedAt: string;
  /** One line saying what the owner is asked to do. */
  readonly title: string;
  /** The Order the item belongs to, when it belongs to one. */
  readonly orderId?: string;
  /** Set once the item is resolved; open items have none. */
  readonly resolution?: InboxResolution;
}

/** The spec waits for the owner's approval before any Tickets are cut. */
export interface SpecGateItem extends InboxItemBase {
  readonly kind: "SpecGate";
  readonly orderId: string;
  readonly spec: SpecView;
}

/** The Order's Cost reached its cap, so it is paused. Approve continues it with a higher cap; reject stops it. */
export interface OrderCapItem extends InboxItemBase {
  readonly kind: "OrderCap";
  readonly orderId: string;
  /** What the Order had spent when it paused, in estimated dollars. */
  readonly spentUsd: number;
  readonly capUsd: number;
}

/**
 * The month's Cost reached the monthly ceiling, so no new Run starts. Approve
 * lets new Runs start for the rest of the month; reject keeps them paused
 * until the month ends or the ceiling is raised.
 */
export interface MonthlyCeilingItem extends InboxItemBase {
  readonly kind: "MonthlyCeiling";
  /** The month, as "2026-12" (UTC). */
  readonly month: string;
  readonly spentUsd: number;
  readonly ceilingUsd: number;
}

export interface InboxResolution {
  /** Withdrawn: the item stopped mattering, e.g. its Order was abandoned or its cap raised. */
  readonly outcome: "Approved" | "Rejected" | "Withdrawn";
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  /** The Surface the owner acted on. */
  readonly from: Surface;
  /** The owner's reason on a rejection, or why the item was withdrawn. */
  readonly comment?: string;
}

/** What the owner decides about an Inbox item. */
export type InboxDecision = "approve" | "reject";

/** What the owner's two choices on an item are called, by kind: a Gate is approved, a pause continued. */
export const INBOX_DECISION_LABELS: Readonly<Record<InboxItemKind, Readonly<Record<InboxDecision, string>>>> = {
  SpecGate: { approve: "Approve", reject: "Reject" },
  OrderCap: { approve: "Continue", reject: "Stop" },
  MonthlyCeiling: { approve: "Continue", reject: "Stay paused" },
};

/** Whether rejecting this kind of item needs the owner's comment. Only a rejected spec does: it says what to change. */
export function rejectionNeedsComment(kind: InboxItemKind): boolean {
  return kind === "SpecGate";
}
