import { ticketRepo, type OrderView, type RunView, type TicketView } from "./orders.ts";
import type { Cost } from "./ports/agent-runner.ts";

export const NO_COST: Cost = {
  inputTokens: 0,
  outputTokens: 0,
  cacheCreationInputTokens: 0,
  cacheReadInputTokens: 0,
  estimatedUsd: 0,
};

/** The Role the Supervisor's Cost counts under. */
export const SUPERVISOR_ROLE = "supervisor";

/** An Order's Cost: every one of its Runs (PM, Implementer, Reviewer, Verifier) and the Supervisor's assessments of them, in total and by Role. */
export interface OrderCost {
  readonly total: Cost;
  /** One entry per Role that has spent anything, in the order the Roles first ran. */
  readonly byRole: readonly { readonly role: string; readonly cost: Cost }[];
  /**
   * A multi-repo Order's only: one entry per Target Repo, first repo first,
   * with what the Runs of that repo spent (its Tickets' Runs and their
   * Supervisor assessments, and its Onboarding). None for a one-repo Order.
   */
  readonly byRepo?: readonly { readonly targetRepo: string; readonly cost: Cost }[];
  /** A multi-repo Order's only: what the Runs of the whole Order spent (grilling, the spec, Ticketing, Verifying, the Retro), which belong to no one repo. */
  readonly orderWide?: Cost;
}

/** Where spend comes from: the factory's Runs. (The Assistant's Tasks spent too, before it moved to kobikis/qbot.) */
export type CostSource = "factory";

/** What one source spent on one day (UTC). */
export interface SpendEntry {
  readonly day: string;
  readonly source: CostSource;
  readonly cost: Cost;
}

export type CostSplit = Readonly<Record<CostSource, Cost>>;

/** The factory-wide totals every Surface shows. Days and months are UTC. */
export interface CostReport {
  readonly today: CostSplit;
  readonly month: CostSplit;
  readonly allTime: CostSplit;
  /** True while the monthly ceiling holds back new Runs. */
  readonly newRunsPaused: boolean;
}

export function addCost(a: Cost, b: Cost): Cost {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheCreationInputTokens: a.cacheCreationInputTokens + b.cacheCreationInputTokens,
    cacheReadInputTokens: a.cacheReadInputTokens + b.cacheReadInputTokens,
    estimatedUsd: a.estimatedUsd + b.estimatedUsd,
  };
}

/** What a Run spent between two of its reports. Reports are cumulative; a total that went down added nothing. */
export function costSince(before: Cost, now: Cost): Cost {
  const delta = (key: keyof Cost) => Math.max(0, now[key] - before[key]);
  return {
    inputTokens: delta("inputTokens"),
    outputTokens: delta("outputTokens"),
    cacheCreationInputTokens: delta("cacheCreationInputTokens"),
    cacheReadInputTokens: delta("cacheReadInputTokens"),
    estimatedUsd: delta("estimatedUsd"),
  };
}

/**
 * The Target Repo a Run's Cost counts under: its Ticket's repo, or the repo
 * it was started for (an Onboarding Run's). None for a Run of the whole
 * Order (grilling, the spec, Ticketing, Verifying, the Retro).
 */
export function runRepo(order: Pick<OrderView, "targetRepo" | "tickets">, run: Pick<RunView, "ticketId" | "targetRepo">): string | undefined {
  if (run.ticketId !== undefined) return ticketRepo(order, run.ticketId);
  return run.targetRepo;
}

/** The Order with its Cost and each Ticket's Cost (all of the Ticket's Runs, retries included) worked out from its Runs. */
export function withCostRollup(order: OrderView): OrderView {
  let total = NO_COST;
  const byRole = new Map<string, Cost>();
  const byTicket = new Map<string, Cost>();
  // A multi-repo Order's Cost by repo, and the rest under the whole Order.
  const multiRepo = order.targetRepos.length > 1;
  const byRepo = new Map(order.targetRepos.map((repo) => [repo, NO_COST]));
  let orderWide = NO_COST;
  const addToRepo = (run: RunView, cost: Cost) => {
    const repo = multiRepo ? runRepo(order, run) : undefined;
    if (repo !== undefined && byRepo.has(repo)) byRepo.set(repo, addCost(byRepo.get(repo)!, cost));
    else orderWide = addCost(orderWide, cost);
  };
  for (const run of order.runs) {
    // Assessing a Run counts under the supervisor Role, toward the Order's cap but not its Ticket's Cost.
    const supervision = run.supervision?.cost;
    if (supervision) {
      total = addCost(total, supervision);
      byRole.set(SUPERVISOR_ROLE, addCost(byRole.get(SUPERVISOR_ROLE) ?? NO_COST, supervision));
      addToRepo(run, supervision);
    }
    if (!run.cost) continue;
    total = addCost(total, run.cost);
    byRole.set(run.role, addCost(byRole.get(run.role) ?? NO_COST, run.cost));
    if (run.ticketId !== undefined) byTicket.set(run.ticketId, addCost(byTicket.get(run.ticketId) ?? NO_COST, run.cost));
    addToRepo(run, run.cost);
  }
  return {
    ...order,
    cost: {
      total,
      byRole: [...byRole].map(([role, cost]) => ({ role, cost })),
      ...(multiRepo && { byRepo: [...byRepo].map(([targetRepo, cost]) => ({ targetRepo, cost })), orderWide }),
    },
    tickets: order.tickets.map((ticket): TicketView => {
      const cost = byTicket.get(ticket.id);
      return cost ? { ...ticket, cost } : ticket;
    }),
  };
}

/** "2026-12" for a date, in UTC. */
export function monthOf(date: Date): string {
  return date.toISOString().slice(0, 7);
}

function dayOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Every bit of spend, by when it happened, so totals can be cut by day and month. */
export class CostLedger {
  #entries: SpendEntry[] = [];

  record(at: Date, source: CostSource, cost: Cost): void {
    this.#entries.push({ day: dayOf(at), source, cost });
  }

  /** The spend so far, one entry per day and source, to keep across a restart. */
  entries(): readonly SpendEntry[] {
    const merged = new Map<string, SpendEntry>();
    for (const entry of this.#entries) {
      const key = `${entry.day} ${entry.source}`;
      const before = merged.get(key);
      merged.set(key, before ? { ...before, cost: addCost(before.cost, entry.cost) } : entry);
    }
    return [...merged.values()];
  }

  /**
   * Starts over from the spend kept before a restart. The Assistant's, kept
   * before it moved to kobikis/qbot (spec #275), is qbot's now: it is left out.
   */
  load(entries: readonly SpendEntry[]): void {
    this.#entries = entries.filter((entry) => entry.source === "factory").map((entry) => ({ ...entry }));
  }

  /** What the factory spent in the month of `now`. */
  monthUsd(now: Date): number {
    const month = monthOf(now);
    return this.#entries.filter((entry) => entry.day.startsWith(month)).reduce((sum, entry) => sum + entry.cost.estimatedUsd, 0);
  }

  report(now: Date, newRunsPaused: boolean): CostReport {
    const day = dayOf(now);
    const month = monthOf(now);
    return {
      today: this.#split((entry) => entry === day),
      month: this.#split((entry) => entry.startsWith(month)),
      allTime: this.#split(() => true),
      newRunsPaused,
    };
  }

  #split(inPeriod: (day: string) => boolean): CostSplit {
    const split = { factory: NO_COST };
    for (const entry of this.#entries) {
      if (inPeriod(entry.day)) split[entry.source] = addCost(split[entry.source], entry.cost);
    }
    return split;
  }
}
