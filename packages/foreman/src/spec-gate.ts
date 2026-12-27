import type { CapEstimate } from "./cap-estimate.ts";
import type { CommandResult, ResolveInboxItem } from "./commands.ts";
import type { ForemanContext } from "./context.ts";
import type { OwnerResolution, SpecGateItem } from "./inbox.ts";
import { specMergeOrder } from "./merge-order.ts";
import type { OrderView, SpecView } from "./orders.ts";
import { READY_FOR_AGENT } from "./labels.ts";
import { isPositiveAmount } from "./settings.ts";
import type { ProposedTicket } from "./tickets.ts";
import type { Tracker } from "./ports/index.ts";
import { errorText } from "./text.ts";

export interface SpecGateDeps extends ForemanContext {
  /** The tracker of the Order's first Target Repo, where its spec issue lives. */
  trackerOf(order: OrderView): Tracker;
  /** Starts the Order's Dossier in the Brain once the spec is approved. */
  writeDossier(order: OrderView, spec: SpecView, approval: OwnerResolution): Promise<void>;
  /** The approved spec's Tickets: cut by a Ticketing Run, when the Order may start one, or a small Order's planned one, published at once. */
  startTicketing(order: OrderView): Promise<void>;
  /** What the Order's budget will be, from its Target Repo's closed Orders. */
  estimateCap(order: OrderView): CapEstimate;
  /** The spec was approved, with the owner's ceiling or without: the budget's part (budget.ts `approveSpec`). */
  approveBudget(order: OrderView, estimate: CapEstimate, capUsd: number | undefined, from: ResolveInboxItem["from"]): Promise<void>;
  /** A rejected spec sends the Order back to grilling with the owner's comment (its `specRejection`), when it may start a Run. */
  regrill(order: OrderView): Promise<void>;
}

export interface SpecGate {
  /** Publishes the spec to the tracker and stops the Order at the spec Gate, with its one Ticket if it was planned as a small Order. */
  publish(order: OrderView, body: string, plannedTicket?: ProposedTicket): Promise<void>;
  /** Opens the Gate of an Order that is at it without an Inbox item, e.g. because the step that would open it broke off. */
  open(order: OrderView): Promise<void>;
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

  /** Opens the Gate's Inbox item for the Order's spec, with the Ticket of the plan it still has if it is a small one. */
  async function open(order: OrderView): Promise<void> {
    const { spec, targetRepos, smallOrderPlan } = order;
    if (spec === undefined) return;
    const mergeOrder = targetRepos.length > 1 ? specMergeOrder(spec.body, targetRepos) : undefined;
    await deps.openInboxItem({
      kind: "SpecGate",
      orderId: order.id,
      title: `Approve the spec: ${spec.title}`,
      spec,
      estimate: deps.estimateCap(order),
      // A multi-repo Order's owner approves exactly the repos that will change.
      ...(targetRepos.length > 1 && { targetRepos }),
      // ...and the order they merge in, with why each is safe on its own in it.
      ...(mergeOrder !== undefined && { mergeOrder: mergeOrder.text }),
      ...(smallOrderPlan !== undefined && { plannedTicket: smallOrderPlan.ticket }),
    });
  }

  return {
    async publish(order, body, plannedTicket) {
      const title = specTitle(body, order);
      /** The Order as it is now, with this spec's plan in place of any other. */
      const withPlan = (): OrderView => {
        const { smallOrderPlan: _, ...current } = deps.order(order.id);
        return plannedTicket === undefined ? current : { ...current, smallOrderPlan: { spec: body, ticket: plannedTicket } };
      };
      let ticketId: string;
      let url: string;
      try {
        ({ id: ticketId, url } = await deps.trackerOf(order).createTicket({ title, body, labels: [READY_FOR_AGENT] }));
      } catch (error) {
        // A small Order's plan is kept, for the restart that tries again.
        await deps.post(deps.save(withPlan()), { author: "Factory", text: `Couldn't publish the spec to the tracker: ${errorText(error)}` });
        return;
      }
      if (order.spec) await supersede(order, order.spec.ticketId, ticketId);

      const current = withPlan();
      // An Order that was planned as small stays one when a later spec replaces its first, approved one.
      const planning = plannedTicket !== undefined || current.planning === "small" ? "small" : "full";
      const atGate = deps.save({ ...current, phase: "SpecGate", spec: { ticketId, url, title, body }, planning });
      await deps.emit({ type: "OrderPhaseChanged", at: deps.now(), order: atGate });
      await open(atGate);
    },

    open,

    async resolve(item, command, comment) {
      const order = deps.order(item.orderId);
      if (command.decision === "approve") {
        if (command.capUsd !== undefined && !isPositiveAmount(command.capUsd)) return { ok: false, error: "An Order's cap must be a positive dollar amount." };
        // Before the item closes, so an approval that breaks off there still counts.
        deps.save({ ...order, phase: "Ticketing" });
        const approval = await deps.closeInboxItem(item, { outcome: "Approved", from: command.from });
        await deps.approveBudget(deps.order(order.id), item.estimate ?? deps.estimateCap(order), command.capUsd, command.from);
        await deps.writeDossier(deps.order(order.id), item.spec, approval);
        const ticketing = deps.order(order.id);
        await deps.emit({ type: "OrderPhaseChanged", at: deps.now(), order: ticketing });
        await deps.startTicketing(ticketing);
        return { ok: true, orderId: order.id };
      }
      if (comment === "") return { ok: false, error: "Rejecting needs a comment saying what to change." };

      // Before the item closes too. A rejected small plan is dropped, and its Order is planned in full from now on.
      const { smallOrderPlan, ...current } = order;
      const rejected = deps.save({ ...current, specRejection: { comment }, ...(smallOrderPlan !== undefined && { planning: "full" }) });
      await deps.closeInboxItem(item, { outcome: "Rejected", from: command.from, comment });
      try {
        await deps.trackerOf(order).removeLabels(item.spec.ticketId, [READY_FOR_AGENT]);
        await deps.trackerOf(order).comment(item.spec.ticketId, `Rejected at the spec Gate: ${comment}`);
      } catch (error) {
        console.error(`Foreman could not mark the spec ${item.spec.ticketId} rejected`, error);
      }
      const commented = await deps.post(rejected, { author: "Owner", text: comment, from: command.from });
      await deps.regrill(commented);
      return { ok: true, orderId: order.id };
    },
  };
}
