import type { ForemanContext } from "./context.ts";
import { codingHoursEnd } from "./coding-hours.ts";
import type { InboxDecision, InboxResolution, PlanLimitItem } from "./inbox.ts";
import type { OrderView, Surface } from "./orders.ts";
import type { PlanLimit, Timer } from "./ports/index.ts";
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
 */
export function createPauses(host: PausesHost) {
  let planLimit: { readonly resetsAt: Date; readonly timer: Timer } | undefined;
  let codingHoursTimer: { readonly endsAt: number; readonly timer: Timer } | undefined;

  function at(): string {
    return host.now();
  }

  function openItem(): PlanLimitItem | undefined {
    return host.inbox().find((item): item is PlanLimitItem => item.kind === "PlanLimit");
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
      if (order.hold?.reason === "PlanLimit" && order.hold.until === until.toISOString()) {
        held.push(order);
        continue;
      }
      const holding = host.save({ ...order, hold: { reason: "PlanLimit", since: order.hold?.since ?? at(), until: until.toISOString() } });
      await host.emit({ type: "OrderHeld", at: at(), order: holding });
      held.push(holding);
    }
    return held;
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
