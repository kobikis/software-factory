import type { ConversationMessage, OrderPhase, OrderView } from "./orders.ts";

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
 * Phases in which an Order no longer holds its Target Repo's place: its code
 * reached main (Retro onwards), or it was abandoned.
 */
const FREED: readonly OrderPhase[] = ["Retro", "Closed", "Abandoned"];

/**
 * At most N open Orders per Target Repo (Settings, default 2), so Integration
 * Branches don't drift far apart. A further Order waits in Intake, and the
 * oldest waiting one starts when an Order on its repo merges or is abandoned.
 */
export function createRepoQueue(deps: RepoQueueDeps) {
  /** Orders that hold one of the repo's places. */
  function holding(targetRepo: string): readonly OrderView[] {
    return deps.orders().filter((order) => order.targetRepo === targetRepo && !order.queued && !FREED.includes(order.phase));
  }

  /** Queues the new Order if its repo is full. True if it waits. */
  async function waits(order: OrderView): Promise<boolean> {
    const others = holding(order.targetRepo).filter((other) => other.id !== order.id);
    if (others.length < deps.limit()) return false;
    const queued = deps.save({ ...order, queued: { since: deps.now() } });
    await deps.post(queued, {
      author: "Factory",
      text: `Waiting: ${order.targetRepo} already has ${others.length} open Orders. This one starts when one of them merges or is abandoned.`,
    });
    return true;
  }

  /** Starts the repo's waiting Orders, oldest first, while it has room. */
  async function release(targetRepo: string): Promise<void> {
    const waiting = deps.orders().filter((order) => order.targetRepo === targetRepo && order.queued && order.phase === "Intake");
    for (const order of waiting) {
      if (holding(targetRepo).length >= deps.limit()) return;
      const { queued: _, ...rest } = order;
      const starting = await deps.post(deps.save(rest), { author: "Factory", text: `${targetRepo} has room now, so this Order starts.` });
      await deps.start(starting);
    }
  }

  /** Starts waiting Orders on every repo that has room, e.g. after the limit was raised. */
  async function releaseAll(): Promise<void> {
    const repos = new Set(deps.orders().filter((order) => order.queued).map((order) => order.targetRepo));
    for (const targetRepo of repos) await release(targetRepo);
  }

  return { waits, release, releaseAll };
}
