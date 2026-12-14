import type { CapEstimate } from "./cap-estimate.ts";
import type { CommandResult, ResolveInboxItem } from "./commands.ts";
import type { ForemanContext } from "./context.ts";
import type { OwnerResolution, SpecGateItem } from "./inbox.ts";
import { specMergeOrder } from "./merge-order.ts";
import type { OrderView, SpecView } from "./orders.ts";
import { READY_FOR_AGENT } from "./labels.ts";
import { isPositiveAmount } from "./settings.ts";
import type { Tracker } from "./ports/index.ts";
import { errorText } from "./text.ts";

export interface SpecGateDeps extends ForemanContext {
  /** The tracker of the Order's first Target Repo, where its spec issue lives. */
  trackerOf(order: OrderView): Tracker;
  /** Starts the Order's Dossier in the Brain once the spec is approved. */
  writeDossier(order: OrderView, spec: SpecView, approval: OwnerResolution): Promise<void>;
  /** The approved spec goes to Ticketing, when the Order may start a Run. */
  startTicketing(order: OrderView, spec: SpecView): Promise<void>;
  /** What the Order's budget will be, from its Target Repo's closed Orders. */
  estimateCap(order: OrderView): CapEstimate;
  /** The spec was approved, with the owner's ceiling or without: the budget's part (budget.ts `approveSpec`). */
  approveBudget(order: OrderView, estimate: CapEstimate, capUsd: number | undefined, from: ResolveInboxItem["from"]): Promise<void>;
  /** A rejected spec sends the Order back to grilling with the owner's comment, when it may start a Run. */
  regrill(order: OrderView, rejection: { comment: string; spec: SpecView }): Promise<void>;
}

export interface SpecGate {
  /** Publishes the spec to the tracker and stops the Order at the spec Gate. */
  publish(order: OrderView, body: string): Promise<void>;
  /** The owner approved the spec (on to Ticketing) or rejected it with a comment (back to grilling). */
  resolve(item: SpecGateItem, command: ResolveInboxItem, comment: string): Promise<CommandResult<ResolveInboxItem>>;
}

/** A spec's title is its first heading, or else the Order's request. */
export function specTitle(body: string, order: OrderView): string {
  return /^#\s+(.+?)\s*$/m.exec(body)?.[1] ?? `Spec: ${order.request}`;
}

/** The spec Gate: the spec waits on the tracker, labelled ready-for-agent, for the owner's approval. */
export function createSpecGate(deps: SpecGateDeps): SpecGate {
  /** A rewritten spec replaces the rejected one on the tracker. */
  async function supersede(order: OrderView, oldTicketId: string, newTicketId: string): Promise<void> {
    try {
      await deps.trackerOf(order).comment(oldTicketId, `Superseded by #${newTicketId}.`);
      await deps.trackerOf(order).closeTicket(oldTicketId);
    } catch (error) {
      console.error(`Foreman could not close the superseded spec ${oldTicketId}`, error);
    }
  }

  return {
    async publish(order, body) {
      const title = specTitle(body, order);
      let ticketId: string;
      let url: string;
      try {
        ({ id: ticketId, url } = await deps.trackerOf(order).createTicket({ title, body, labels: [READY_FOR_AGENT] }));
      } catch (error) {
        await deps.post(order, { author: "Factory", text: `Couldn't publish the spec to the tracker: ${errorText(error)}` });
        return;
      }
      if (order.spec) await supersede(order, order.spec.ticketId, ticketId);

      const spec: SpecView = { ticketId, url, title, body };
      const mergeOrder = order.targetRepos.length > 1 ? specMergeOrder(body, order.targetRepos) : undefined;
      const atGate = deps.save({ ...deps.order(order.id), phase: "SpecGate", spec });
      await deps.emit({ type: "OrderPhaseChanged", at: deps.now(), order: atGate });
      await deps.openInboxItem({
        kind: "SpecGate",
        orderId: atGate.id,
        title: `Approve the spec: ${title}`,
        spec,
        estimate: deps.estimateCap(atGate),
        // A multi-repo Order's owner approves exactly the repos that will change.
        ...(atGate.targetRepos.length > 1 && { targetRepos: atGate.targetRepos }),
        // ...and the order they merge in, with why each is safe on its own in it.
        ...(mergeOrder !== undefined && { mergeOrder: mergeOrder.text }),
      });
    },

    async resolve(item, command, comment) {
      const order = deps.order(item.orderId);
      if (command.decision === "approve") {
        if (command.capUsd !== undefined && !isPositiveAmount(command.capUsd)) return { ok: false, error: "An Order's cap must be a positive dollar amount." };
        const approval = await deps.closeInboxItem(item, { outcome: "Approved", from: command.from });
        await deps.approveBudget(deps.order(order.id), item.estimate ?? deps.estimateCap(order), command.capUsd, command.from);
        await deps.writeDossier(deps.order(order.id), item.spec, approval);
        const ticketing = deps.save({ ...deps.order(order.id), phase: "Ticketing" });
        await deps.emit({ type: "OrderPhaseChanged", at: deps.now(), order: ticketing });
        await deps.startTicketing(ticketing, item.spec);
        return { ok: true, orderId: order.id };
      }
      if (comment === "") return { ok: false, error: "Rejecting needs a comment saying what to change." };

      await deps.closeInboxItem(item, { outcome: "Rejected", from: command.from, comment });
      try {
        await deps.trackerOf(order).removeLabels(item.spec.ticketId, [READY_FOR_AGENT]);
        await deps.trackerOf(order).comment(item.spec.ticketId, `Rejected at the spec Gate: ${comment}`);
      } catch (error) {
        console.error(`Foreman could not mark the spec ${item.spec.ticketId} rejected`, error);
      }
      const commented = await deps.post(order, { author: "Owner", text: comment, from: command.from });
      await deps.regrill(commented, { comment, spec: item.spec });
      return { ok: true, orderId: order.id };
    },
  };
}
