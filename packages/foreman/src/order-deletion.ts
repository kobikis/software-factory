import type { CommandResult, DeleteOrder } from "./commands.ts";
import type { ForemanContext } from "./context.ts";
import { orderBranchPrefix } from "./branches.ts";
import { isDeletableOrder } from "./order-summary.ts";
import type { OrderView } from "./orders.ts";
import type { ForemanPorts } from "./ports/index.ts";
import { errorText } from "./text.ts";

/** Why DeleteOrder refuses an Order that is still open. */
export const ABANDON_FIRST = "Abandon the Order first.";

/** Why DeleteOrder refuses a merged Order whose Retro hasn't closed it yet. */
export const STILL_IN_RETRO = "The Order is still in its Retro. Delete it once the Retro closes it.";

/** The Foreman's record of an Order the owner deleted, kept in the checkpoint. */
export interface DeletedOrder {
  readonly id: string;
  /** ISO-8601, from the Foreman's clock. */
  readonly deletedAt: string;
  /** Its Dossier's Brain path, which search no longer returns. The page itself stays: a closed Dossier never changes. */
  readonly dossier?: string;
}

export interface OrderDeletionDeps extends Pick<ForemanContext, "now" | "emit" | "inbox" | "closeInboxItem"> {
  readonly ports: Pick<ForemanPorts, "repo" | "evidenceStore">;
  /** The Order as it is now, if the Foreman still has it. */
  order(orderId: string): OrderView | undefined;
  /** Drops the Order from everything the Foreman holds about it. */
  forget(order: OrderView): void;
}

/**
 * Deleting a finished (Closed) or Abandoned Order (README "Deleting an
 * Order"): its leftover Inbox items close as withdrawn and the Foreman
 * forgets it, so it leaves every view, search included. The Foreman keeps
 * only a record that it existed and was deleted (the OrderDeleted event in
 * the log, and `DeletedOrder` in the checkpoint); its spend stays in the
 * totals, which never depended on it. Only the web UI may delete.
 */
export function createOrderDeletion(deps: OrderDeletionDeps) {
  const deleted = new Map<string, DeletedOrder>();
  let hiddenPaths = new Set<string>();

  /**
   * The Order's local leftovers go: every branch the factory made for it in
   * its clone of each Target Repo (with any sandbox worktree on one) and its
   * Runs' evidence files. Only local things: GitHub is never called. One that
   * can't be removed is logged and the rest still go.
   */
  async function removeLeftovers(order: OrderView): Promise<void> {
    for (const targetRepo of order.targetRepos) {
      const where = order.targetRepos.length > 1 ? ` in ${targetRepo}` : "";
      try {
        const { failed } = await deps.ports.repo.deleteBranches(targetRepo, orderBranchPrefix(order.id));
        for (const { branch, error } of failed) console.error(`Foreman could not delete branch ${branch}${where} of the deleted Order ${order.id}: ${error}`);
      } catch (error) {
        console.error(`Foreman could not delete the branches${where} of the deleted Order ${order.id}: ${errorText(error)}`);
      }
    }
    for (const run of order.runs) {
      try {
        await deps.ports.evidenceStore.remove(run.id);
      } catch (error) {
        console.error(`Foreman could not remove the evidence of Run ${run.id} of the deleted Order ${order.id}: ${errorText(error)}`);
      }
    }
  }

  function record(entry: DeletedOrder): void {
    deleted.set(entry.id, entry);
    hiddenPaths = new Set([...deleted.values()].flatMap((order) => (order.dossier === undefined ? [] : [order.dossier])));
  }

  return {
    async delete(command: DeleteOrder): Promise<CommandResult> {
      if (command.from !== "ui") return { ok: false, error: "Only the web UI can delete an Order." };
      const orderId = typeof command.orderId === "string" ? command.orderId : "";
      if (deleted.has(orderId)) return { ok: false, error: "That Order is already deleted." };
      const order = deps.order(orderId);
      if (!order) return { ok: false, error: "There is no such Order." };
      if (order.phase === "Retro") return { ok: false, error: STILL_IN_RETRO };
      if (!isDeletableOrder(order)) return { ok: false, error: ABANDON_FIRST };

      for (const item of deps.inbox().filter((candidate) => candidate.orderId === order.id)) {
        await deps.closeInboxItem(item, { outcome: "Withdrawn", from: "ui" });
      }
      const at = deps.now();
      deps.forget(order);
      record({ id: order.id, deletedAt: at, ...(order.dossier !== undefined && { dossier: order.dossier }) });
      await deps.emit({
        type: "OrderDeleted",
        at,
        orderId: order.id,
        request: order.request,
        targetRepo: order.targetRepo,
        phase: order.phase,
        from: "ui",
      });
      await removeLeftovers(order);
      return { ok: true, orderId: order.id };
    },

    /** True for a Brain page that belonged to a deleted Order, which search leaves out. */
    isHidden(path: string): boolean {
      return hiddenPaths.has(path);
    },

    /** Every deleted Order, to keep across a restart. */
    snapshot(): readonly DeletedOrder[] {
      return [...deleted.values()];
    },

    /** Picks up the deleted Orders a checkpoint kept; one from before deleting existed has none. */
    restore(saved: readonly DeletedOrder[] | undefined): void {
      for (const entry of saved ?? []) record(entry);
    },
  };
}
