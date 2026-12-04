import { INBOX_KIND_LABELS, type InboxItem } from "./inbox.ts";
import type { OrderPhase, OrderView } from "./orders.ts";
import type { Check } from "./ports/repo-host.ts";
import { plural, usd } from "./text.ts";

/**
 * How a Surface lists Orders at a glance (the web UI's Orders page; Slack can
 * reuse it): which group each Order is in and a one-line "what's happening".
 * Plain values only, so browser code can import them from
 * `@software-factory/foreman/client`.
 */

/** NeedsYou: an open Inbox item for the Order, or a grilling round waiting on the owner. Done: merged, closed or abandoned. */
export type OrderGroup = "NeedsYou" | "Working" | "Done";

export const ORDER_GROUPS: readonly { readonly group: OrderGroup; readonly label: string }[] = [
  { group: "NeedsYou", label: "Needs you" },
  { group: "Working", label: "Working" },
  { group: "Done", label: "Done" },
];

/** What a list row or board card says about one Order. */
export interface OrderSummary {
  readonly order: OrderView;
  readonly group: OrderGroup;
  /** One line saying what's happening, e.g. "Merge Gate · 3 of 3 Checks passed". */
  readonly detail: string;
  /** The phase as a badge says it, e.g. "Spec Gate", or "Merged" once merged. */
  readonly phaseLabel: string;
}

/** Each phase as a Surface names it. A merged Order (Retro, then Closed) is "Merged". */
export const ORDER_PHASE_LABELS: Readonly<Record<OrderPhase, string>> = {
  Onboarding: "Onboarding",
  Intake: "Intake",
  Grilling: "Grilling",
  SpecGate: "Spec Gate",
  Ticketing: "Ticketing",
  Building: "Building",
  Verifying: "Verifying",
  MergeGate: "Merge Gate",
  Retro: "Merged",
  Closed: "Merged",
  Paused: "Paused",
  Abandoned: "Abandoned",
};

/** A board column: the phases it holds. Intake and Onboarding appear only while an Order is in them. */
const BOARD_COLUMNS: readonly { readonly label: string; readonly phases: readonly OrderPhase[]; readonly always: boolean }[] = [
  { label: "Intake", phases: ["Intake"], always: false },
  { label: "Onboarding", phases: ["Onboarding"], always: false },
  { label: "Grilling", phases: ["Grilling"], always: true },
  { label: "Spec Gate", phases: ["SpecGate"], always: true },
  { label: "Building", phases: ["Ticketing", "Building", "Paused"], always: true },
  { label: "Verifying", phases: ["Verifying"], always: true },
  { label: "Merge Gate", phases: ["MergeGate"], always: true },
];

export interface BoardColumn {
  readonly label: string;
  /** Newest first. */
  readonly orders: readonly OrderSummary[];
}

/** The Orders not yet done, in a column per phase. */
export function boardColumns(orders: readonly OrderView[], inbox: readonly InboxItem[]): BoardColumn[] {
  const open = [...orders]
    .filter((order) => !DONE_PHASES.includes(order.phase))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((order) => summarizeOrder(order, inbox));
  return BOARD_COLUMNS.map(({ label, phases }) => ({ label, orders: open.filter((summary) => phases.includes(summary.order.phase)) })).filter(
    (column, index) => BOARD_COLUMNS[index]!.always || column.orders.length > 0,
  );
}

/** How long ago, in short: "now", "12m", "1h", "2d". */
export function orderAge(createdAt: string, now: Date): string {
  const minutes = Math.floor((now.getTime() - new Date(createdAt).getTime()) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / (24 * 60))}d`;
}

/** Phases whose Orders are done with: merged (Retro, then Closed) or abandoned. */
const DONE_PHASES: readonly OrderPhase[] = ["Retro", "Closed", "Abandoned"];

/** The Order's open Inbox items, oldest first. */
function itemsFor(order: OrderView, inbox: readonly InboxItem[]): InboxItem[] {
  return inbox
    .filter((item) => !item.resolution && (item.orderId === order.id || (item.kind === "PlanLimit" && item.orderIds.includes(order.id))))
    .sort((a, b) => a.openedAt.localeCompare(b.openedAt));
}

export function summarizeOrder(order: OrderView, inbox: readonly InboxItem[]): OrderSummary {
  const items = itemsFor(order, inbox);
  const group: OrderGroup = items.length > 0 || order.awaitingAnswer ? "NeedsYou" : DONE_PHASES.includes(order.phase) ? "Done" : "Working";
  const detail = items[0]
    ? waitingOn(items[0])
    : order.awaitingAnswer
      ? `Waiting on your answer to round ${latestRound(order)}`
      : order.hold && !DONE_PHASES.includes(order.phase)
        ? order.hold.reason === "OrderCap"
          ? `On hold · reached its ${usd(order.costCapUsd)} cap`
          : "On hold · plan limit"
        : phaseActivity(order);
  return { order, group, detail, phaseLabel: ORDER_PHASE_LABELS[order.phase] };
}

/** What the Order's phase is doing when nothing waits on the owner. */
function phaseActivity(order: OrderView): string {
  switch (order.phase) {
    case "Intake":
      return order.queued ? `Queued behind other Orders on ${order.targetRepo}` : "Starting";
    case "Onboarding":
      return `Onboarding ${order.targetRepo}`;
    case "Grilling": {
      const rounds = latestRound(order);
      return rounds === 0 ? "PM reading the request" : `PM grilling · ${plural(rounds, "round")} answered`;
    }
    case "SpecGate":
      return "Spec Gate · spec ready to approve";
    case "Ticketing":
      return "PM cutting Tickets";
    case "Building":
      return buildingActivity(order);
    case "Paused":
      return "Paused · every Ticket waits on your answer";
    case "Verifying": {
      const round = order.holdout?.rounds.at(-1);
      return round ? `Verifying · round ${round.number}` : "Verifying · starting the Verifier";
    }
    case "MergeGate":
      return order.mergeGate ? `Merge Gate · waiting on Checks, ${checksPassed(order.mergeGate.checks)}` : "Merge Gate · opening the pull request";
    case "Retro":
      return "Merged · writing the Retro";
    case "Closed": {
      const results = order.holdout?.rounds.findLast((round) => round.results)?.results;
      const holdout = results ? ` · ${results.filter((result) => result.passed).length}/${results.length} Holdout Scenarios` : "";
      return `Merged · ${plural(order.tickets.length, "Ticket")}${holdout}`;
    }
    case "Abandoned": {
      const { done, total } = ticketProgress(order);
      return total === 0 ? "Abandoned" : `Abandoned · ${done} of ${plural(total, "Ticket")} done`;
    }
  }
}

/** The Ticket Runs working, or what Building waits for. */
function buildingActivity(order: OrderView): string {
  const working = order.runs.filter((run) => run.status === "Running" && run.ticketId !== undefined);
  const [only] = working;
  if (working.length === 1 && only) {
    return `Ticket #${only.ticketId} · ${only.role} ${only.reviewer ? "Reviewer" : "Implementer"}, attempt ${only.attempt ?? 1}`;
  }
  if (working.length > 1) {
    const tickets = [...new Set(working.map((run) => `#${run.ticketId}`))];
    return `${working.length} Runs working · ${tickets.length === 1 ? "Ticket" : "Tickets"} ${tickets.join(", ")}`;
  }
  const retrying = order.tickets.find((ticket) => ticket.state === "Retrying");
  if (retrying) return `Ticket #${retrying.id} · retrying after a failed attempt`;
  if (order.tickets.some((ticket) => ticket.state === "Ready")) return "Waiting for a free Run";
  return "Building";
}

/** How many of the Order's Tickets are done, of all it has. */
export function ticketProgress(order: OrderView): { readonly done: number; readonly total: number } {
  return { done: order.tickets.filter((ticket) => ticket.state === "Done").length, total: order.tickets.length };
}

/** What the owner's item asks of them, in a few words. */
function waitingOn(item: InboxItem): string {
  switch (item.kind) {
    case "SpecGate":
      return "Spec Gate · spec ready to approve";
    case "MergeGate":
      return item.checks.length === 0 ? "Merge Gate · ready to merge" : `Merge Gate · ${checksPassed(item.checks)}`;
    case "Question":
      return `Ticket #${item.ticketId} · Question waiting on your answer`;
    case "SeamCheck":
      return "Spec · seam check waiting on your answer";
    case "Onboarding":
      return "Onboarding · ready to approve";
    case "BrainChange":
      return "Brain change · waiting on your approval";
    case "OrderCap":
      return `On hold · reached its ${usd(item.capUsd)} cap`;
    case "PlanLimit":
      return "On hold · plan limit";
    case "FailedTicket":
      return `Ticket #${item.ticketId} · failed ${plural(item.attempts.length, "attempt")}`;
    case "VerifyingEscalation":
      return `Verifying · ${plural(item.failedRounds, "round")} failed, ${item.passed} of ${item.scenarioCount} Holdout Scenarios passed`;
    case "VerifierFailed":
      return `Verifying · the Verifier failed round ${item.round}`;
    case "CredentialRequest":
      return `Real credentials requested · ${item.secrets.join(", ")}`;
    case "CreateRepo":
      return `New repo · ${item.targetRepo} doesn't exist yet`;
    case "DeliveryRefused":
      return "Delivery refused · trying again";
    case "MonthlyCeiling":
    case "AssistantAction":
    case "OrderSuggestion":
      return `${INBOX_KIND_LABELS[item.kind]} · waiting on you`;
  }
}

/** "3 of 3 Checks passed" */
function checksPassed(checks: readonly Check[]): string {
  return `${checks.filter((check) => check.state === "passed").length} of ${plural(checks.length, "Check")} passed`;
}

/** The number of the PM's latest grilling round, 0 before the first. */
function latestRound(order: OrderView): number {
  return Math.max(0, ...order.conversation.map((message) => message.round?.number ?? 0));
}

/** Every Order summarized and grouped, newest first within each group. */
export function groupOrders(orders: readonly OrderView[], inbox: readonly InboxItem[]): Record<OrderGroup, OrderSummary[]> {
  const groups: Record<OrderGroup, OrderSummary[]> = { NeedsYou: [], Working: [], Done: [] };
  for (const order of [...orders].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    const summary = summarizeOrder(order, inbox);
    groups[summary.group].push(summary);
  }
  return groups;
}
