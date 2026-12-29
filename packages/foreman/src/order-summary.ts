import { INBOX_KIND_LABELS, RUN_FAILED_STEP_WORDS, type InboxItem, type ReadinessFailedItem } from "./inbox.ts";
import { checksSummary, orderInboxItems, verifyingRoundSummary } from "./inbox-view.ts";
import type { OrderPhase, OrderView } from "./orders.ts";
import { readinessNote } from "./readiness-view.ts";
import { hasRepoGates, orderRepoGates } from "./repo-gates.ts";
import { ticketName } from "./ticket-ids.ts";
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
  /** The Order's oldest open item on a failed Readiness check, which holds its Building: a list row links to it. */
  readonly readinessItem?: ReadinessFailedItem;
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
  /** The phases it holds, the one it is named for first. */
  readonly phases: readonly OrderPhase[];
  /** Newest first. */
  readonly orders: readonly OrderSummary[];
}

/** The Orders not yet done, in a column per phase. */
export function boardColumns(orders: readonly OrderView[], inbox: readonly InboxItem[]): BoardColumn[] {
  const open = [...orders]
    .filter(isOpenOrder)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((order) => summarizeOrder(order, inbox));
  return BOARD_COLUMNS.map(({ label, phases }) => ({ label, phases, orders: open.filter((summary) => phases.includes(summary.order.phase)) })).filter(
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

/** True until the Order is done with: merged (a Retro Order is done) or abandoned. The one definition every Surface uses. */
export function isOpenOrder(order: Pick<OrderView, "phase">): boolean {
  return !DONE_PHASES.includes(order.phase);
}

/**
 * True for an Order the owner may delete: finished (Closed) or Abandoned. One
 * in Retro is done with but not finished yet, so it can't be deleted until its
 * Retro closes it. The one definition the Foreman and every Surface use.
 */
export function isDeletableOrder<T extends Pick<OrderView, "phase">>(order: T): order is T & { readonly phase: "Closed" | "Abandoned" } {
  return order.phase === "Closed" || order.phase === "Abandoned";
}

export function summarizeOrder(order: OrderView, inbox: readonly InboxItem[]): OrderSummary {
  const items = orderInboxItems(order, inbox);
  const group: OrderGroup = items.length > 0 || order.awaitingAnswer ? "NeedsYou" : isOpenOrder(order) ? "Working" : "Done";
  const activity = items[0]
    ? waitingOn(items[0], order)
    : order.awaitingAnswer
      ? `Waiting on your answer to round ${latestRound(order)}`
      : order.hold && isOpenOrder(order)
        ? holdDetail(order)
        : phaseActivity(order);
  const readiness = isOpenOrder(order) ? readinessDetail(order, items[0]) : undefined;
  const detail = readiness === undefined || readiness === activity ? activity : `${activity} · ${readiness}`;
  const readinessItem = items.find((item) => item.kind === "ReadinessFailed");
  return { order, group, detail, phaseLabel: ORDER_PHASE_LABELS[order.phase], ...(readinessItem !== undefined && { readinessItem }) };
}

/** How the Order's Readiness checks stand, less the failed ones when the row already names one's item. */
function readinessDetail(order: OrderView, shown: InboxItem | undefined): string | undefined {
  if (shown?.kind !== "ReadinessFailed") return readinessNote(order);
  return readinessNote({ ...order, readiness: (order.readiness ?? []).filter(({ state }) => state !== "failed") });
}

/** Why the Order is on hold, in a few words. */
function holdDetail(order: OrderView): string {
  switch (order.hold?.reason) {
    case "OrderCap":
      return `On hold · reached its ${usd(order.costCapUsd)} cap`;
    case "ClaudeAccount":
      return CLAUDE_ACCOUNT_HOLD;
    default:
      return "On hold · plan limit";
  }
}

/** A Claude account hold, as a list row or board card says it. */
const CLAUDE_ACCOUNT_HOLD = "On hold · Claude's account refused the work";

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
      return order.smallOrderPlan === undefined ? "PM cutting Tickets" : "Small Order · its one Ticket waits for the tracker";
    case "Building":
      return buildingActivity(order);
    case "Paused":
      return "Paused · every Ticket waits on your answer";
    case "Verifying": {
      const round = order.holdout?.rounds.at(-1);
      return round ? `Verifying · round ${round.number}` : "Verifying · starting the Verifier";
    }
    case "MergeGate":
      if (hasRepoGates(order)) return repoGatesActivity(order);
      return order.mergeGate ? `Merge Gate · waiting on Checks, ${checksSummary(order.mergeGate.checks).text}` : "Merge Gate · opening the pull request";
    case "Retro":
      return "Merged · writing the Retro";
    case "Closed": {
      const judged = order.holdout?.rounds.findLast((round) => round.results);
      const holdout = judged ? ` · ${verifyingRoundSummary(judged)!.text}` : "";
      return `Merged · ${plural(order.tickets.length, "Ticket")}${holdout}`;
    }
    case "Abandoned": {
      const { done, total } = ticketProgress(order);
      return total === 0 ? "Abandoned" : `Abandoned · ${done} of ${plural(total, "Ticket")} done`;
    }
  }
}

/** A multi-repo Order's Gates: a repo whose PR's Checks run, else how many of the repos with a Gate merged. */
function repoGatesActivity(order: OrderView): string {
  const gates = orderRepoGates(order).filter((gate) => gate.state !== "unchanged");
  const checking = gates.find((gate) => gate.checking);
  if (checking) return `Merge Gate · ${checking.targetRepo} waiting on Checks, ${checksSummary(checking.checks).text}`;
  const merged = gates.filter((gate) => gate.state === "merged").length;
  return `Merge Gates · ${merged} of ${plural(gates.length, "repo")} merged`;
}

/** The Ticket Runs working, or what Building waits for. */
function buildingActivity(order: OrderView): string {
  const working = order.runs.filter((run) => run.status === "Running" && run.ticketId !== undefined);
  const [only] = working;
  if (working.length === 1 && only) {
    return `Ticket ${ticketName(order, only.ticketId!)} · ${only.role} ${only.lens ? "Lens" : only.reviewer ? "Reviewer" : "Implementer"}, attempt ${only.attempt ?? 1}`;
  }
  if (working.length > 1) {
    const tickets = [...new Set(working.map((run) => ticketName(order, run.ticketId!)))];
    return `${working.length} Runs working · ${tickets.length === 1 ? "Ticket" : "Tickets"} ${tickets.join(", ")}`;
  }
  const retrying = order.tickets.find((ticket) => ticket.state === "Retrying");
  if (retrying) return `Ticket ${ticketName(order, retrying.id)} · retrying after a failed attempt`;
  const readiness = readinessNote(order);
  if (readiness !== undefined) return readiness;
  if (order.tickets.some((ticket) => ticket.state === "Ready")) return "Waiting for a free Run";
  return "Building";
}

/** How many of the Order's Tickets are done, of all it has. */
export function ticketProgress(order: OrderView): { readonly done: number; readonly total: number } {
  return { done: order.tickets.filter((ticket) => ticket.state === "Done").length, total: order.tickets.length };
}

/** What the owner's item asks of them, in a few words. */
function waitingOn(item: InboxItem, order: OrderView): string {
  switch (item.kind) {
    case "SpecGate":
      return "Spec Gate · spec ready to approve";
    case "MergeGate":
      // A multi-repo Order's Gate names its repo.
      if (item.targetRepo !== undefined) return `Merge Gate · ${item.targetRepo} ${item.checks.length === 0 ? "ready to merge" : checksSummary(item.checks).text}`;
      return item.checks.length === 0 ? "Merge Gate · ready to merge" : `Merge Gate · ${checksSummary(item.checks).text}`;
    case "Question":
      return `Ticket ${ticketName(order, item.ticketId)} · Question waiting on your answer`;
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
    case "ClaudeAccount":
      return CLAUDE_ACCOUNT_HOLD;
    case "FailedTicket":
      return `Ticket ${ticketName(order, item.ticketId)} · failed ${plural(item.attempts.length, "attempt")}`;
    case "VerifyingEscalation":
      return `Verifying · ${plural(item.failedRounds, "round")} failed, ${item.passed} of ${item.scenarioCount} Holdout Scenarios passed`;
    case "VerifierFailed":
      return `Verifying · the Verifier failed round ${item.round}`;
    case "SpecConflict":
      return `Verifying · ${item.scenarioId} contradicts the spec`;
    case "CredentialRequest":
      return `Real credentials requested · ${item.secrets.join(", ")}`;
    case "McpAsk":
      return `${item.ticketId !== undefined ? `Ticket ${ticketName(order, item.ticketId)}` : item.role === "pm" ? "PM" : "Onboarding"} · MCP call to ${item.tool} waiting on your approval`;
    case "IssueRequest":
      return `Ticket ${ticketName(order, item.ticketId)} · ${plural(item.issues.length, "issue")} to file, waiting on your approval`;
    case "CreateRepo":
      return `New repo · ${item.targetRepo} doesn't exist yet`;
    case "DeliveryRefused":
      return "Delivery refused · trying again";
    case "PostMergeChecks":
      return `Checks after merge · ${item.targetRepo}'s failed on main`;
    case "ReadinessFailed":
      return `Readiness check · ${item.title}`;
    case "SandboxGatewayDown":
      return `Sandbox gateway down · the ${item.role.toUpperCase()} Run didn't start`;
    case "RunFailed":
      return `Run failed · the ${item.role.toUpperCase()} Run failed while ${RUN_FAILED_STEP_WORDS[item.step]}`;
    case "MonthlyCeiling":
    case "SandboxBuildFailed":
    case "SandboxDockerfileOldForm":
    case "UnknownSender":
      return `${INBOX_KIND_LABELS[item.kind]} · waiting on you`;
  }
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
