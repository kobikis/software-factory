import type { ConversationMessage, OrderPhase, OrderView } from "./orders.ts";
import { repoMerged } from "./repo-gates.ts";
import { plural } from "./text.ts";

/** What the per-repo queue needs from the Foreman it runs in. */
export interface RepoQueueDeps {
  orders(): readonly OrderView[];
  /** The most open Orders one Target Repo may have, from the Settings. */
  limit(): number;
  now(): string;
  save(order: OrderView): OrderView;
  post(order: OrderView, message: Omit<ConversationMessage, "id" | "at">): Promise<OrderView>;
  /** Starts a waiting Order where a new one starts: Onboarding or grilling. */
  start(order: OrderView): Promise<void>;
}

/**
 * Phases in which an Order no longer holds its Target Repos' places: its code
 * reached main (Retro onwards), or it was abandoned.
 */
const FREED: readonly OrderPhase[] = ["Retro", "Closed", "Abandoned"];

/**
 * Whether the Order holds one of `targetRepo`'s places: it is one of its
 * Target Repos, it isn't waiting in the queue, and it hasn't let the place
 * go. This is the one place that says so. A multi-repo Order lets a repo's
 * place go once that repo merged at its own Gate (or had nothing to merge),
 * and the merge Gate then releases the repo.
 */
function holds(order: OrderView, targetRepo: string): boolean {
  return order.targetRepos.includes(targetRepo) && !order.queued && !FREED.includes(order.phase) && !repoMerged(order, targetRepo);
}

/**
 * At most N open Orders per Target Repo (Settings, default 2), so Integration
 * Branches don't drift far apart. A multi-repo Order holds a place in every
 * one of its repos, so it waits in Intake until each has room. A waiting
 * Order starts, oldest first, when an Order on its repo merges or is
 * abandoned; one still short of room in another repo doesn't hold up younger
 * Orders that fit.
 */
export function createRepoQueue(deps: RepoQueueDeps) {
  /** Orders other than `except` that hold one of the repo's places. */
  function holding(targetRepo: string, except?: string): readonly OrderView[] {
    return deps.orders().filter((order) => order.id !== except && holds(order, targetRepo));
  }

  /** The Order's repos with no room for it, each with how many open Orders it has. */
  function full(order: OrderView): readonly { readonly targetRepo: string; readonly open: number }[] {
    return order.targetRepos
      .map((targetRepo) => ({ targetRepo, open: holding(targetRepo, order.id).length }))
      .filter(({ open }) => open >= deps.limit());
  }

  /**
   * Why `targetRepo` has no room for the Order to take a place in it (the
   * grilling PM's proposed repo, before the owner's accept adds it), or
   * undefined when it has room.
   */
  function noRoomIn(order: OrderView, targetRepo: string): string | undefined {
    const open = holding(targetRepo, order.id).length;
    if (open < deps.limit()) return undefined;
    return `${targetRepo} already has ${plural(open, "open Order")}, so it can't be added until one of them merges or is abandoned.`;
  }

  /** Queues the new Order if any of its repos is full. True if it waits. */
  async function waits(order: OrderView): Promise<boolean> {
    const blocking = full(order);
    if (blocking.length === 0) return false;
    const queued = deps.save({ ...order, queued: { since: deps.now() } });
    await deps.post(queued, { author: "Factory", text: waitingText(order, blocking) });
    return true;
  }

  /** Starts the repo's waiting Orders that now have room in each of their repos, oldest first. */
  async function release(targetRepo: string): Promise<void> {
    const waiting = deps.orders().filter((order) => order.targetRepos.includes(targetRepo) && order.queued && order.phase === "Intake");
    for (const order of waiting) {
      if (holding(targetRepo).length >= deps.limit()) return;
      if (full(order).length > 0) continue;
      const { queued: _, ...rest } = order;
      const starting = await deps.post(deps.save(rest), { author: "Factory", text: `${roomText(order, targetRepo)}, so this Order starts.` });
      await deps.start(starting);
    }
  }

  /** Starts waiting Orders on every repo that has room, e.g. after the limit was raised. */
  async function releaseAll(): Promise<void> {
    const repos = new Set(deps.orders().filter((order) => order.queued).flatMap((order) => order.targetRepos));
    for (const targetRepo of repos) await release(targetRepo);
  }

  return { waits, release, releaseAll, noRoomIn };
}

/** Why the Order waits: a one-repo Order as it always read; a multi-repo one names each full repo. */
function waitingText(order: OrderView, blocking: readonly { readonly targetRepo: string; readonly open: number }[]): string {
  if (order.targetRepos.length === 1) {
    const [{ targetRepo, open }] = blocking as [{ readonly targetRepo: string; readonly open: number }];
    return `Waiting: ${targetRepo} already has ${open} open Orders. This one starts when one of them merges or is abandoned.`;
  }
  const repos = blocking.map(({ targetRepo, open }) => `${targetRepo} already has ${plural(open, "open Order")}`).join(", and ");
  return `Waiting: ${repos}. This one starts when there is room in each of its Target Repos.`;
}

function roomText(order: OrderView, targetRepo: string): string {
  return order.targetRepos.length === 1 ? `${targetRepo} has room now` : "Each of its Target Repos has room now";
}
