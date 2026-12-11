import type { ForemanContext } from "./context.ts";
import { codingHoursEnd } from "./coding-hours.ts";
import type { ClaudeAccountItem, InboxDecision, InboxItem, InboxResolution, PlanLimitItem } from "./inbox.ts";
import type { OrderView, Surface } from "./orders.ts";
import type { ClaudeAccountCheckRefusal, ClaudeAccountCheckResult, ClaudeAccountRefusal, PlanLimit, Timer } from "./ports/index.ts";
import { plural } from "./text.ts";
import type { Settings } from "./settings.ts";

/** How long the factory waits for a plan limit whose reset time the agent didn't give. */
export const PLAN_LIMIT_FALLBACK_MS = 60 * 60_000;

/** What the pauses need from the Foreman that hosts them. */
export interface PausesHost extends Pick<ForemanContext, "now" | "save" | "emit" | "openInboxItem" | "closeInboxItem" | "inbox"> {
  /** The Foreman\'s clock, as a Date. */
  clock(): Date;
  /** A timer whose task runs in turn with the Foreman's commands and Run events. */
  setTimer(delayMs: number, task: () => Promise<void>): Timer;
  settings(): Settings;
  orders(): readonly OrderView[];
  /** An open item changed while it waits: every Surface shows its newer self. */
  updateInboxItem(item: InboxItem): Promise<void>;
  /** Abandons the Order, as the owner's AbandonOrder does. */
  abandon(order: OrderView, from: Surface): Promise<void>;
  /** New Runs may start again: start the Runs that waited, and dispatch every Frontier. */
  resume(): Promise<void>;
}

function isOpen(order: OrderView): boolean {
  return order.phase !== "Closed" && order.phase !== "Abandoned";
}

/** "Fri 4 Dec, 15:45 UTC", in the owner's time zone (the one their Coding Hours are in). */
export function ownerTime(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZoneName: "short",
  }).format(at);
}

/**
 * The factory-wide pauses on new Runs, as opposed to an Order's cap.
 *
 * The owner's pause (Settings' newRunsPaused): no new Run starts until they
 * resume, whatever the Coding Hours. What waits starts then.
 *
 * Coding Hours: no new Run starts during them; Runs already working finish.
 * What waits starts when they end.
 *
 * The plan limit: when a Run reports that Claude's plan hit its usage limit,
 * every open Order goes on hold (a PlanLimit hold) until the reset, and an
 * Inbox item says when that is. At the reset the holds lift and the Orders
 * resume on their own. The Run that hit the limit doesn't count as a failed
 * attempt; its work starts again after the reset.
 *
 * The Claude account hold: when a Run reports that Claude's account refused
 * the work (credit ran out, or the credential was refused), every open Order
 * goes on hold (a ClaudeAccount hold) and one Inbox item says why and where
 * to fix it. There is no reset, so nothing resumes on its own: the owner's
 * Resume lifts the holds, and Stop abandons the held Orders. The Run that
 * was refused doesn't count as a failed attempt. The hold lasts as long as
 * its item is open, so a restart keeps it with the item.
 *
 * Both a plan limit and a Claude account hold can be open at once; new Runs
 * start only when neither holds.
 */
/** The Claude account item's title: why Claude's account holds the Orders, and how many it holds. */
function claudeAccountTitle(refusal: ClaudeAccountCheckRefusal, held: number): string {
  const orders = held === 1 ? "1 Order is" : `${plural(held, "Order")} are`;
  if (refusal === "unreachable") return `Claude's account refused the work, and Resume couldn't reach Claude to check it again. ${orders} held until you resume.`;
  const why = refusal === "credit" ? "its credit ran out" : "it refused the factory's credential";
  return `Claude's account refused the work: ${why}. ${orders} held until you resume.`;
}

export function createPauses(host: PausesHost) {
  let planLimit: { readonly resetsAt: Date; readonly timer: Timer } | undefined;
  let codingHoursTimer: { readonly endsAt: number; readonly timer: Timer } | undefined;

  function at(): string {
    return host.now();
  }

  function openItem(): PlanLimitItem | undefined {
    return host.inbox().find((item): item is PlanLimitItem => item.kind === "PlanLimit");
  }

  function accountItem(): ClaudeAccountItem | undefined {
    return host.inbox().find((item): item is ClaudeAccountItem => item.kind === "ClaudeAccount");
  }

  /** When the Coding Hours we are in end, if we are in them; whatever waits starts then. */
  function codingHoursEndNow(): Date | undefined {
    const endsAt = codingHoursEnd(host.settings().codingHours, host.clock());
    if (endsAt && codingHoursTimer?.endsAt !== endsAt.getTime()) {
      codingHoursTimer?.timer.cancel();
      const timer = host.setTimer(endsAt.getTime() - host.clock().getTime(), async () => {
        codingHoursTimer = undefined;
        await host.resume();
      });
      codingHoursTimer = { endsAt: endsAt.getTime(), timer };
    }
    return endsAt;
  }

  /** Puts every open Order not already held at its cap on a PlanLimit hold until `until`. Returns the Orders the limit holds. */
  async function holdOpenOrders(until: Date): Promise<OrderView[]> {
    const held: OrderView[] = [];
    for (const order of host.orders().filter(isOpen)) {
      if (order.hold?.reason === "OrderCap") continue;
      // Claude's account holds it already, until the owner resumes: the plan limit is waited for then.
      if (order.hold?.reason === "ClaudeAccount" || (order.hold?.reason === "PlanLimit" && order.hold.until === until.toISOString())) {
        held.push(order);
        continue;
      }
      const holding = host.save({ ...order, hold: { reason: "PlanLimit", since: order.hold?.since ?? at(), until: until.toISOString() } });
      await host.emit({ type: "OrderHeld", at: at(), order: holding });
      held.push(holding);
    }
    return held;
  }

  /** Puts every open Order not held at its cap on a ClaudeAccount hold. Returns the Orders the hold holds. */
  async function holdForClaudeAccount(): Promise<OrderView[]> {
    const held: OrderView[] = [];
    for (const order of host.orders().filter(isOpen)) {
      if (order.hold?.reason === "OrderCap") continue;
      if (order.hold?.reason === "ClaudeAccount") {
        held.push(order);
        continue;
      }
      // A plan-limit hold gives way: the plan limit is waited for again when the owner resumes, if it still holds.
      const holding = host.save({ ...order, hold: { reason: "ClaudeAccount", since: order.hold?.since ?? at() } });
      await host.emit({ type: "OrderHeld", at: at(), order: holding });
      held.push(holding);
    }
    return held;
  }

  /**
   * The Claude account hold lifts: each Order it held is free again, or back
   * on the plan limit's hold if that still holds, the item resolves, and what
   * waited starts as after the plan limit. The one place Resume lifts the hold.
   */
  async function liftClaudeAccount(item: ClaudeAccountItem, resolution: Omit<InboxResolution, "at">): Promise<void> {
    await releaseClaudeAccountHolds();
    await host.closeInboxItem(item, resolution);
    await host.resume();
  }

  /** Each Order a Claude account hold holds is free again, or back on the plan limit's hold if that still holds. */
  async function releaseClaudeAccountHolds(): Promise<void> {
    for (const order of host.orders().filter((candidate) => candidate.hold?.reason === "ClaudeAccount")) {
      const { hold, ...rest } = order;
      if (planLimit) {
        const holding = host.save({ ...rest, hold: { reason: "PlanLimit", since: hold!.since, until: planLimit.resetsAt.toISOString() } });
        await host.emit({ type: "OrderHeld", at: at(), order: holding });
        continue;
      }
      const released = host.save(rest);
      await host.emit({ type: "OrderReleased", at: at(), order: released });
    }
  }

  /** The plan may be used again: plan-limit holds lift, the item resolves, and what waited starts. */
  async function lift(resolution: Omit<InboxResolution, "at">): Promise<void> {
    planLimit?.timer.cancel();
    planLimit = undefined;
    for (const order of host.orders().filter((candidate) => candidate.hold?.reason === "PlanLimit")) {
      const { hold: _hold, ...rest } = order;
      const released = host.save(rest);
      await host.emit({ type: "OrderReleased", at: at(), order: released });
    }
    const item = openItem();
    if (item) await host.closeInboxItem(item, resolution);
    await host.resume();
  }

  return {
    /**
     * Why no new Run may start anywhere now, as the owner is told in an
     * Order's conversation, or undefined when Runs may start.
     */
    newRunsWait(): string | undefined {
      const { codingHours, newRunsPaused } = host.settings();
      if (newRunsPaused) return "New Runs are paused, so the Order's next Run waits until you resume them.";
      if (accountItem()) return "Claude's account refused the work, so the Order's next Run waits until you resume from the Inbox.";
      if (planLimit) {
        return `Claude's plan limit was reached, so the Order's next Run waits until it resets (${ownerTime(planLimit.resetsAt, codingHours.timeZone)}).`;
      }
      const end = codingHoursEndNow();
      if (end) return `It's Coding Hours, so the Order's next Run waits until they end (${ownerTime(end, codingHours.timeZone)}).`;
      return undefined;
    },

    /** The Coding Hours changed: what waits for them to end is looked at afresh. */
    settingsChanged(): void {
      codingHoursTimer?.timer.cancel();
      codingHoursTimer = undefined;
    },

    /**
     * A Run reported that the plan hit its usage limit: every open Order holds
     * until the reset, which a later report may push back.
     */
    async planLimitHit(limit: PlanLimit): Promise<void> {
      const now = host.clock();
      const reported = limit.resetsAt === undefined ? undefined : new Date(limit.resetsAt);
      const resetKnown = reported !== undefined && reported.getTime() > now.getTime();
      const resetsAt = resetKnown ? reported : new Date(now.getTime() + PLAN_LIMIT_FALLBACK_MS);
      if (planLimit && planLimit.resetsAt.getTime() >= resetsAt.getTime()) {
        // The same limit, seen by another Run: hold any Order the first report missed.
        await holdOpenOrders(planLimit.resetsAt);
        return;
      }
      planLimit?.timer.cancel();
      planLimit = {
        resetsAt,
        timer: host.setTimer(resetsAt.getTime() - now.getTime(), () =>
          lift({ outcome: "Withdrawn", comment: "Claude's plan limit reset, so the paused Orders resumed." }),
        ),
      };
      const held = await holdOpenOrders(resetsAt);
      const previous = openItem();
      if (previous) await host.closeInboxItem(previous, { outcome: "Withdrawn", comment: "The plan limit now resets later." });
      const when = ownerTime(resetsAt, host.settings().codingHours.timeZone);
      const orders = held.length === 1 ? "1 Order is" : `${held.length} Orders are`;
      await host.openInboxItem({
        kind: "PlanLimit",
        title: `Claude's plan limit was reached. ${orders} paused until ${resetKnown ? "" : "about "}${when}, then resume on their own.`,
        resetsAt: resetsAt.toISOString(),
        resetKnown,
        message: limit.message,
        orderIds: held.map((order) => order.id),
      });
    },

    /**
     * A Run reported that Claude's account refused the work: every open Order
     * holds until the owner resumes. A later refusal, of either kind, updates
     * the one item with its reason.
     */
    async claudeAccountRefused(refusal: ClaudeAccountRefusal): Promise<void> {
      const held = await holdForClaudeAccount();
      const fields = {
        title: claudeAccountTitle(refusal.kind, held.length),
        refusal: refusal.kind,
        message: refusal.message,
        orderIds: held.map((order) => order.id),
      };
      const open = accountItem();
      if (open) await host.updateInboxItem({ ...open, ...fields });
      else await host.openInboxItem({ kind: "ClaudeAccount", ...fields });
    },

    /**
     * An Order came into work while Claude's account holds the others (it
     * was created, or continued past its cap): it joins the hold, so Stop
     * names and abandons it too.
     */
    async joinClaudeAccountHold(order: OrderView): Promise<void> {
      const open = accountItem();
      if (!open || !isOpen(order) || order.hold) return;
      const holding = host.save({ ...order, hold: { reason: "ClaudeAccount", since: at() } });
      await host.emit({ type: "OrderHeld", at: at(), order: holding });
      const held = host.orders().filter((candidate) => candidate.hold?.reason === "ClaudeAccount").length;
      await host.updateInboxItem({
        ...open,
        title: claudeAccountTitle(open.refusal, held),
        orderIds: open.orderIds.includes(order.id) ? open.orderIds : [...open.orderIds, order.id],
      });
    },

    /** What to keep across a restart: when the plan limit resets, if one holds the Orders. */
    snapshot(): PausesState {
      return planLimit ? { planLimitResetsAt: planLimit.resetsAt.toISOString() } : {};
    },

    /**
     * After a restart: a plan limit that still holds lifts at its reset, as
     * before; one whose reset passed while the factory was down lifts now.
     * Coding Hours need nothing: what waits for them looks at the clock afresh.
     */
    async restore(state: PausesState): Promise<void> {
      if (state.planLimitResetsAt === undefined) return;
      const resetsAt = new Date(state.planLimitResetsAt);
      const lifted = { outcome: "Withdrawn", comment: "Claude's plan limit reset, so the paused Orders resumed." } as const;
      const wait = resetsAt.getTime() - host.clock().getTime();
      if (wait <= 0) {
        planLimit = { resetsAt, timer: { cancel: () => {} } };
        await lift(lifted);
        return;
      }
      planLimit = { resetsAt, timer: host.setTimer(wait, () => lift(lifted)) };
    },

    /**
     * The owner's Resume on a Claude account item, going by `checked`, the
     * check of the factory's Claude credential made for it. If Claude took
     * the credential, the hold lifts and what waited starts. If not, the hold
     * stays, the item shows the new reason, and the reason is returned for
     * the Surface the owner pressed Resume on.
     */
    async resumeClaudeAccount(item: ClaudeAccountItem, from: Surface, checked: ClaudeAccountCheckResult): Promise<string | undefined> {
      if (checked.ok) {
        await liftClaudeAccount(item, { outcome: "Approved", from });
        return undefined;
      }
      const held = host.orders().filter((order) => order.hold?.reason === "ClaudeAccount").length;
      await host.updateInboxItem({
        ...item,
        title: claudeAccountTitle(checked.refusal, held),
        refusal: checked.refusal,
        message: `Resume checked the factory's Claude credential: ${checked.message}`,
      });
      return checked.refusal === "unreachable"
        ? `Resume couldn't check the factory's Claude credential, so the hold stays: ${checked.message}`
        : `Claude still refuses the work, so the hold stays: ${checked.message}`;
    },

    /**
     * The owner's Stop on a Claude account item: abandons each held Order
     * that is still open, then lets anything else start as the other holds allow.
     */
    async stopClaudeAccount(item: ClaudeAccountItem, from: Surface): Promise<void> {
      await host.closeInboxItem(item, { outcome: "Rejected", from });
      for (const orderId of item.orderIds) {
        const order = host.orders().find((candidate) => candidate.id === orderId);
        // A merged Order's Retro isn't abandoned; it carries on once the hold is gone.
        if (order && isOpen(order) && order.phase !== "Retro") await host.abandon(order, from);
      }
      await releaseClaudeAccountHolds();
      await host.resume();
    },

    /** The owner's choice: resume now, or leave the Orders to wait for the reset. */
    async resolve(item: PlanLimitItem, decision: InboxDecision, from: Surface): Promise<void> {
      if (decision === "approve") {
        await lift({ outcome: "Approved", from });
        return;
      }
      await host.closeInboxItem(item, { outcome: "Rejected", from });
    },
  };
}

export type Pauses = ReturnType<typeof createPauses>;

/** The pauses' part of the factory's checkpoint. */
export interface PausesState {
  /** ISO-8601, when the plan limit holding the Orders resets. */
  readonly planLimitResetsAt?: string;
}
