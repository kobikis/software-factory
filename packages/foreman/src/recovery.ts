import type { McpConnectionsState } from "./mcp-connections.ts";
import type { BudgetState } from "./budget.ts";
import { INBOX_KIND_LABELS, type InboxItem } from "./inbox.ts";
import type { MergeGateState } from "./merge-gate.ts";
import type { OnboardingState } from "./onboarding.ts";
import type { DeletedOrder } from "./order-deletion.ts";
import type { OrderView, TicketView } from "./orders.ts";
import type { PausesState } from "./pauses.ts";
import type { Ticket } from "./ports/index.ts";
import type { ReadinessState } from "./readiness.ts";
import type { RetroState } from "./retro.ts";
import type { ReviewsState } from "./reviews.ts";
import type { SandboxImagesState } from "./sandbox-images.ts";
import type { OrderBlockedState } from "./order-blocked.ts";
import type { McpTroubleNoticesState } from "./mcp-trouble-notices.ts";
import { TICKET_ROLES } from "./tickets.ts";
import { SENDER_CHANNELS } from "./unknown-senders.ts";

/**
 * Restart recovery (ADR-0009). The tracker is the control plane: what it says
 * about an Order's Tickets wins over the checkpoint. Everything the tracker,
 * the Brain and git can't hold (Orders' conversations and phases, the Inbox,
 * the owner's Settings, spend, what each Run is for) is in the checkpoint,
 * which the Foreman replaces after every command, Run event and timer. The
 * event log is history only; recovery never reads it.
 */
export const CHECKPOINT_VERSION = 1;

/**
 * What a PM Run is for, and the owner's merge Gate comment when it cuts
 * Tickets from one (with the repo whose Gate it rejected, in a multi-repo Order).
 */
export type PmStepState = "grilling" | "spec" | "tickets" | { readonly feedback: string; readonly targetRepo?: string };

/** Everything the Foreman keeps across a restart. Plain JSON; never a secret's value. */
export interface Checkpoint {
  readonly version: typeof CHECKPOINT_VERSION;
  /** ISO-8601, from the Foreman's clock. */
  readonly savedAt: string;
  readonly orders: readonly OrderView[];
  /** Open Inbox items, oldest first. */
  readonly inbox: readonly InboxItem[];
  readonly pmSteps: readonly (readonly [string, PmStepState])[];
  readonly budget: BudgetState;
  readonly pauses: PausesState;
  readonly reviews: ReviewsState;
  readonly mergeGate: MergeGateState;
  readonly retro: RetroState;
  readonly onboarding: OnboardingState;
  /**
   * The summary of each Running or InReview Ticket's latest finished
   * Implementer pass, by `<order id>#<ticket id>`, so a held next step can be
   * taken again. Missing from older checkpoints.
   */
  readonly passSummaries?: readonly (readonly [string, { readonly runId: string; readonly summary: string }])[];
  /** The Orders the owner deleted, which `orders` no longer holds. Missing from checkpoints saved before deleting existed. */
  readonly deletedOrders?: readonly DeletedOrder[];
  /** The owner's Use the base image choices, by repo. Checkpoints from before per-repo images have none. */
  readonly sandboxImages?: SandboxImagesState;
  /** The open items whose OrderBlocked notice went out. Missing from checkpoints saved before the Foreman sent them. */
  readonly orderBlocked?: OrderBlockedState;
  /**
   * The owner's MCP connections for Factory Runs (ADR-0023). Missing from
   * checkpoints saved before them; named apart from the Assistant's old
   * `mcpConnections`, which recovery never reads.
   */
  readonly factoryMcpConnections?: McpConnectionsState;
  /** Which Orders were told of which MCP connections' trouble mid-Run. Missing from checkpoints saved before those notices. */
  readonly mcpTroubleNotices?: McpTroubleNoticesState;
  /** What the Readiness checks proved last of each Target Repo, for the next Order. Missing from checkpoints saved before the check. */
  readonly readiness?: ReadinessState;
}

/**
 * The checkpoint in `saved`, or undefined if there is none or it is from
 * another version or isn't one. A checkpoint saved before the Assistant moved
 * to kobikis/qbot (spec #275) still holds its parts (`assistant`,
 * `assistantNotices`, `schedules`, `todos`, `watches`, `mcpConnections`):
 * recovery reads none of them, so the next save leaves them out. Its Inbox
 * items of kinds the factory no longer has (the Assistant's actions, Order
 * suggestions, proposed Skills, schedules and watches, and a stranger on
 * Telegram) are dropped here.
 */
export function readCheckpoint(saved: unknown): Checkpoint | undefined {
  if (typeof saved !== "object" || saved === null) return undefined;
  const checkpoint = saved as Partial<Checkpoint>;
  if (checkpoint.version !== CHECKPOINT_VERSION) {
    console.error(`Foreman ignored a checkpoint of version ${String(checkpoint.version)}; it reads version ${CHECKPOINT_VERSION}.`);
    return undefined;
  }
  if (!Array.isArray(checkpoint.orders) || !Array.isArray(checkpoint.inbox)) return undefined;
  return { ...(checkpoint as Checkpoint), inbox: checkpoint.inbox.filter(isFactoryItem) };
}

/** Whether a saved Inbox item is of a kind the factory has now, rather than one only the Assistant had. */
function isFactoryItem(item: InboxItem): boolean {
  if (!Object.hasOwn(INBOX_KIND_LABELS, item.kind)) return false;
  return item.kind !== "UnknownSender" || (SENDER_CHANNELS as readonly string[]).includes(item.channel);
}

/** Why a Run the factory lost in a restart failed. It isn't a failed attempt: its work starts again. */
export const RESTARTED_REASON = "The factory restarted while the Run was at work, so its work starts again.";

/** Why a Run waiting on the owner was lost in a restart: its agent session couldn't be kept. */
export const LOST_WAITING_REASON = "The factory restarted and the Run's saved session was lost, so its work starts again.";

function isOpenTicketState(state: TicketView["state"]): boolean {
  return state !== "Done" && state !== "Failed" && state !== "Stopped";
}

/**
 * The Order's Tickets brought in line with the tracker, which wins: a Ticket
 * of the Order (by its `order:` label) the Order doesn't know yet, e.g. one
 * published just before the factory died, joins it as Blocked for the
 * reconcile loop; and a Ticket closed on the tracker while it was still open
 * here is Done. `published` is what the tracker of the Order's Target Repo
 * `targetRepo` holds: only that repo's Tickets are compared with it, and a
 * Ticket that joins belongs to it. Returns the Tickets, and whether anything changed.
 */
export function ticketsFromTracker(order: OrderView, targetRepo: string, published: readonly Ticket[]): { tickets: TicketView[]; changed: boolean } {
  let changed = false;
  const tickets = order.tickets.map((ticket) => {
    if (ticket.targetRepo !== targetRepo) return ticket;
    const tracked = published.find((candidate) => candidate.id === ticket.id);
    if (tracked?.state === "closed" && isOpenTicketState(ticket.state)) {
      changed = true;
      const { retryAt: _, ...rest } = ticket;
      return { ...rest, state: "Done" as const };
    }
    return ticket;
  });
  for (const tracked of published) {
    const spec = targetRepo === order.targetRepo && order.spec?.ticketId === tracked.id;
    if (spec || tickets.some((ticket) => ticket.targetRepo === targetRepo && ticket.id === tracked.id)) continue;
    changed = true;
    tickets.push({
      id: tracked.id,
      targetRepo,
      title: tracked.title,
      roles: tracked.labels.flatMap((label) => {
        const role = label.startsWith("role:") ? label.slice("role:".length) : undefined;
        return role !== undefined && (TICKET_ROLES as readonly string[]).includes(role) ? [role] : [];
      }) as TicketView["roles"],
      blockedBy: [...tracked.blockedBy],
      state: tracked.state === "closed" ? "Done" : "Blocked",
    });
  }
  return { tickets, changed };
}
