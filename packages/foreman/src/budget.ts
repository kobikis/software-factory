import type { ForemanContext } from "./context.ts";
import { capBasis, ticketsCap, ticketsCapText, type CapEstimate } from "./cap-estimate.ts";
import type { CommandResult, SetOrderCap, UpdateSettings } from "./commands.ts";
import { CostLedger, costSince, monthOf, NO_COST, type CostReport, type SpendEntry } from "./costs.ts";
import type {
  InboxDecision,
  InboxResolution,
  MonthlyCeilingItem,
  OrderCapItem,
} from "./inbox.ts";
import type { OrderView, RunView, Surface, TicketView } from "./orders.ts";
import type { Cost } from "./ports/agent-runner.ts";
import { applySettings, isPositiveAmount, mergeSettingsChanges, withoutRetiredSettings, type ModelRole, type Settings, type SettingsChange } from "./settings.ts";
import { usd } from "./text.ts";
import type { CarriedSettings, OwnerSettingsTimes } from "./owner-settings.ts";

/** What the budget needs from the Foreman that hosts it. */
export interface BudgetHost extends Pick<ForemanContext, "now" | "save" | "emit" | "post" | "openInboxItem" | "closeInboxItem" | "inbox"> {
  /** The Foreman\'s clock, as a Date. */
  clock(): Date;
  order(orderId: string): OrderView | undefined;
  stopRun(runId: string): Promise<void>;
  failRun(runId: string, reason: string, options?: { readonly retry?: false }): Promise<void>;
  abandon(order: OrderView, from: Surface): Promise<void>;
  /** Dispatches every Order's Frontier that may start Runs. */
  reconcile(): Promise<void>;
  /**
   * Why no new Run may start now (Coding Hours, the plan limit, the sandbox
   * images), anywhere or for `order`'s Target Repo, or undefined when they may.
   */
  newRunsWait(order?: OrderView): string | undefined;
  /** Just before a Run of the Order would start: makes sure its Target Repo's sandbox image is there, or being built. */
  prepareRun(order: OrderView): Promise<void>;
  /** The Settings changed. */
  settingsChanged(): void;
  /** The Order's cap no longer holds it: a hold on every Order (Claude's account refusing the work) may take it in. */
  released(order: OrderView): Promise<void>;
}


function isOpen(order: OrderView): boolean {
  return order.phase !== "Closed" && order.phase !== "Abandoned";
}

/**
 * Everything about spend: the Settings, the Cost ledger and the three limits
 * that act on it. A Run stops at its budget. An Order goes on hold at its cap until
 * the owner continues or stops it. New Runs pause at the monthly ceiling.
 * While an Order may not start Runs, the Runs it would start are held, and
 * they start when it may again.
 */
export function createBudget(host: BudgetHost, initial: Settings) {
  let settings = initial;
  /** What the owner changed on the Settings screen, over `initial`, so the changes outlive a restart. */
  let ownerChanges: SettingsChange = {};
  /** When the owner last changed each of the Settings they changed (by top-level name), so the latest choice can be found across checkpoints. */
  let ownerChangedAt: OwnerSettingsTimes = {};
  const ledger = new CostLedger();
  /** Run starts waiting for their Order to be allowed to start Runs, by Order, oldest first. */
  const held = new Map<string, (() => Promise<void>)[]>();

  function at(): string {
    return host.now();
  }

  /** The month the owner chose to continue past the monthly ceiling, if they did. */
  let continuedMonth: string | undefined;
  /** The month and ceiling the owner was last asked about, so they are asked once per ceiling per month. */
  let asked: { readonly month: string; readonly ceilingUsd: number } | undefined;

  function report(): CostReport {
    return ledger.report(host.clock(), newRunsPaused());
  }

  /** True while the month's Cost is at the monthly ceiling and the owner hasn't continued past it this month. */
  function newRunsPaused(): boolean {
    const now = host.clock();
    return ledger.monthUsd(now) >= settings.monthlyCeilingUsd && continuedMonth !== monthOf(now);
  }

  function mayStartRuns(orderId: string): boolean {
    const order = host.order(orderId);
    return !newRunsPaused() && !order?.hold && host.newRunsWait(order) === undefined;
  }

  function openCeilingItem(): MonthlyCeilingItem | undefined {
    return host.inbox().find((item): item is MonthlyCeilingItem => item.kind === "MonthlyCeiling");
  }

  /**
   * Asks the owner whether to continue once new Runs pause at the monthly
   * ceiling. When a Settings change lifts the pause (`from` says where), the
   * question is withdrawn.
   */
  async function checkCeiling(from?: Surface): Promise<void> {
    const now = host.clock();
    const month = monthOf(now);
    const open = openCeilingItem();
    if (!newRunsPaused()) {
      if (open && from) await host.closeInboxItem(open, { outcome: "Withdrawn", from, comment: "The monthly ceiling was raised." });
      return;
    }
    if (open || (asked?.month === month && asked.ceilingUsd === settings.monthlyCeilingUsd)) return;
    asked = { month, ceilingUsd: settings.monthlyCeilingUsd };
    await host.openInboxItem({
      kind: "MonthlyCeiling",
      title: `New Runs are paused at the ${usd(settings.monthlyCeilingUsd)} monthly ceiling. Continue this month?`,
      month,
      costUsd: ledger.monthUsd(now),
      ceilingUsd: settings.monthlyCeilingUsd,
    });
  }

  /** Tells every Surface whether new Runs may start, when that changed without new spend. */
  async function reportPauseChange(wasPaused: boolean): Promise<void> {
    if (newRunsPaused() !== wasPaused) await host.emit({ type: "CostUpdated", at: at(), report: report() });
  }

  function openCapItem(orderId: string): OrderCapItem | undefined {
    return host.inbox().find((item): item is OrderCapItem => item.kind === "OrderCap" && item.orderId === orderId);
  }

  /** Puts the Order on hold if its Cost has reached its cap, and asks the owner whether to continue. */
  async function checkOrderCap(orderId: string): Promise<void> {
    const order = host.order(orderId);
    // A plan-limit hold gives way to the cap, which only the owner can lift.
    if (!order || order.hold?.reason === "OrderCap" || !isOpen(order)) return;
    const costUsd = order.cost.total.estimatedUsd;
    if (costUsd < order.costCapUsd) return;
    const held = host.save({ ...order, hold: { reason: "OrderCap", since: order.hold?.since ?? at() } });
    await host.emit({ type: "OrderHeld", at: at(), order: held });
    await host.openInboxItem({
      kind: "OrderCap",
      orderId,
      title: `Continue past the ${usd(order.costCapUsd)} cap? ${order.request}`,
      costUsd,
      capUsd: order.costCapUsd,
    });
  }

  /** The Order may start Runs again: its cap item is resolved, and the Runs it held start. */
  async function releaseOrder(orderId: string, resolution: Omit<InboxResolution, "at">): Promise<void> {
    const item = openCapItem(orderId);
    if (item) await host.closeInboxItem(item, resolution);
    const { hold: _hold, ...order } = host.order(orderId)!;
    const resumed = host.save(order);
    await host.emit({ type: "OrderReleased", at: at(), order: resumed });
    await host.released(resumed);
    await releaseHeld();
  }

  /** Starts the Runs that were held, for every Order that may start Runs now, then dispatches Frontiers. */
  async function releaseHeld(): Promise<void> {
    for (const [orderId, starts] of [...held]) {
      if (!mayStartRuns(orderId)) continue;
      held.delete(orderId);
      for (const start of starts) await start();
    }
    await host.reconcile();
  }

  /** The Order's cap is `capUsd` now: a hold at the old cap lifts if it's under the new one, or the Order goes on hold at it. */
  /** `from`: the Surface the owner changed it on; none when the factory did. */
  async function changeCap(order: OrderView, capUsd: number, from: Surface | undefined, fields: Partial<OrderView> = {}): Promise<void> {
    const changed = host.save({ ...order, ...fields, costCapUsd: capUsd });
    await host.emit({ type: "OrderCapChanged", at: at(), order: changed });
    if (changed.hold?.reason === "OrderCap" && changed.cost.total.estimatedUsd < changed.costCapUsd) {
      await releaseOrder(order.id, { outcome: "Withdrawn", ...(from !== undefined && { from }), comment: "The Order's cap was raised." });
    } else {
      await checkOrderCap(order.id);
    }
  }

  function heldNotice(order: OrderView): string {
    if (order.hold?.reason === "OrderCap") {
      return `The Order is on hold at its ${usd(order.costCapUsd)} cap, so its next Run waits until you continue it.`;
    }
    const wait = host.newRunsWait(order);
    if (wait !== undefined) return wait;
    return `New Runs are paused at the ${usd(settings.monthlyCeilingUsd)} monthly ceiling, so the Order's next Run waits.`;
  }

  return {
    settings(): Settings {
      return settings;
    },

    /** What to keep across a restart: the owner's Settings, the spend, and what the owner said at the monthly ceiling. */
    snapshot(): BudgetState {
      return {
        ownerSettings: ownerChanges,
        ...(Object.keys(ownerChangedAt).length > 0 && { ownerSettingsAt: ownerChangedAt }),
        spend: ledger.entries(),
        ...(continuedMonth !== undefined && { continuedMonth }),
        ...(asked !== undefined && { asked }),
      };
    },

    /** Picks up where the factory left off before a restart. Owner Settings that no longer apply are dropped. */
    restore(state: BudgetState): void {
      const ownerSettings = withoutRetiredSettings(state.ownerSettings);
      const applied = applySettings(initial, ownerSettings);
      if ("settings" in applied) {
        settings = applied.settings;
        ownerChanges = ownerSettings;
        ownerChangedAt = withoutRetiredSettings(state.ownerSettingsAt ?? {});
      } else {
        console.error(`Foreman dropped the owner's saved Settings: ${applied.error}`);
      }
      ledger.load(state.spend);
      continuedMonth = state.continuedMonth;
      asked = state.asked;
    },

    /**
     * Takes each carried Setting the owner changed more recently than this
     * checkpoint's as the owner's own, with the time they changed it.
     * Carried values that aren't valid are dropped.
     */
    carry(carried: CarriedSettings): void {
      const newer = Object.fromEntries(
        Object.entries(withoutRetiredSettings(carried.change)).filter(([name]) => {
          const when = carried.at[name];
          const mine = ownerChangedAt[name];
          return when !== undefined && (mine === undefined || Date.parse(when) > Date.parse(mine));
        }),
      ) as SettingsChange;
      if (Object.keys(newer).length === 0) return;
      const applied = applySettings(settings, newer);
      if ("error" in applied) {
        console.error(`Foreman dropped the owner's Settings carried from another checkpoint: ${applied.error}`);
        return;
      }
      settings = applied.settings;
      ownerChanges = mergeSettingsChanges(ownerChanges, newer);
      ownerChangedAt = { ...ownerChangedAt, ...Object.fromEntries(Object.keys(newer).map((name) => [name, carried.at[name]!])) };
      host.settingsChanged();
    },

    /** What a new Run of this kind runs on, and may spend. */
    runLimits(kind: ModelRole): { model: string; budgetUsd: number } {
      return { model: settings.models[kind], budgetUsd: settings.runBudgetUsd };
    },

    report,
    mayStartRuns,
    releaseHeld,

    /** Starts a Run for the Order now, or holds it until the Order may start Runs again, and tells the owner. */
    async startWhenAllowed(order: OrderView, start: () => Promise<void>): Promise<void> {
      await host.prepareRun(order);
      if (mayStartRuns(order.id)) {
        await start();
        return;
      }
      held.set(order.id, [...(held.get(order.id) ?? []), start]);
      const current = host.order(order.id)!;
      await host.post(current, { author: "Factory", text: heldNotice(current) });
    },

    /**
     * The Order closed: nothing it held will start, and its cap question, if
     * its last Run's Cost asked one, is withdrawn, since there is nothing to
     * continue or stop.
     */
    async orderClosed(orderId: string): Promise<void> {
      held.delete(orderId);
      const { hold, ...order } = host.order(orderId)!;
      if (hold !== undefined) host.save(order);
      const item = openCapItem(orderId);
      if (item) await host.closeInboxItem(item, { outcome: "Withdrawn", comment: "The Order closed." });
    },

    /** The Order is gone for good: nothing it held will start. */
    forget(orderId: string): void {
      held.delete(orderId);
    },

    /**
     * A Run reported its Cost so far: what it added counts toward its Ticket,
     * its Order and the factory's totals. A Run that reached its budget stops,
     * and an Order that reached its cap goes on hold.
     */
    async onRunCost(order: OrderView, run: RunView, cost: Cost): Promise<void> {
      ledger.record(host.clock(), "factory", costSince(run.cost ?? NO_COST, cost));
      const updated = host.save({
        ...order,
        runs: order.runs.map((candidate) => (candidate.id === run.id ? { ...candidate, cost } : candidate)),
      });
      await host.emit({ type: "CostUpdated", at: at(), report: report(), order: updated, runId: run.id });
      if (cost.estimatedUsd >= settings.runBudgetUsd) {
        try {
          await host.stopRun(run.id);
        } catch (error) {
          console.error(`Foreman could not stop Run ${run.id} at its budget`, error);
        }
        // A second vendor's review would only spend as much once more; it never fails the Ticket (ADR-0024).
        await host.failRun(run.id, `It reached its per-Run budget of ${usd(settings.runBudgetUsd)}.`, run.secondVendor === undefined ? {} : { retry: false });
      }
      await checkOrderCap(order.id);
      await checkCeiling();
    },

    /**
     * The Supervisor's assessment of one of the Order's Runs cost `added`,
     * already kept on the Run (`order` has it): it counts toward the Order's
     * cap and the factory's totals like a Run's Cost, under the supervisor Role.
     */
    async onSupervisorCost(order: OrderView, runId: string, added: Cost): Promise<void> {
      ledger.record(host.clock(), "factory", added);
      await host.emit({ type: "CostUpdated", at: at(), report: report(), order, runId });
      await checkOrderCap(order.id);
      await checkCeiling();
    },

    async setOrderCap(command: SetOrderCap): Promise<CommandResult<SetOrderCap>> {
      const order = typeof command.orderId === "string" ? host.order(command.orderId) : undefined;
      if (!order) return { ok: false, error: "There is no such Order." };
      if (!isOpen(order)) return { ok: false, error: "That Order is no longer open." };
      if (!isPositiveAmount(command.capUsd)) return { ok: false, error: "An Order's cap must be a positive dollar amount." };

      const { capFromTickets: _estimate, ...rest } = order;
      await changeCap(rest, command.capUsd, command.from, { capSetByOwner: true });
      return { ok: true, orderId: order.id };
    },

    /**
     * The owner approved the Order's spec. With a ceiling, it is the Order's
     * cap now. Without one, an Order whose repo has history gets its cap when
     * its Tickets are cut (`ticketsCut`); a cap the owner set themselves
     * stays, and without history so does the Settings default cap.
     */
    async approveSpec(order: OrderView, estimate: CapEstimate, capUsd: number | undefined, from: Surface): Promise<void> {
      if (capUsd !== undefined) {
        await changeCap(order, capUsd, from, { capSetByOwner: true });
        return;
      }
      const basis = capBasis(estimate);
      // A multi-repo Order needs every repo's history (an estimate from before it had several repos has one repo's).
      if (order.capSetByOwner || basis === undefined || (order.targetRepos.length > 1 && basis.byRepo === undefined)) return;
      host.save({ ...order, capFromTickets: basis });
    },

    /**
     * The Order's Tickets were cut: one approved without a ceiling gets its
     * cap, 1.5 × their count × its cost per landed Ticket; a later cut of
     * feedback Tickets raises that cap by 1.5 × the new count × the same. A
     * multi-repo Order's is the sum of that over its repos, each with its own
     * Tickets and cost per landed Ticket. A cap the owner set themselves has
     * no basis, so it stays.
     */
    async ticketsCut(orderId: string, tickets: readonly Pick<TicketView, "targetRepo">[]): Promise<void> {
      const order = host.order(orderId);
      const basis = order?.capFromTickets;
      if (!order || !basis || tickets.length === 0) return;
      const raisedFrom = basis.applied ? order.costCapUsd : undefined;
      const byRepo = basis.byRepo
        ?.map((repo) => ({ ...repo, ticketCount: tickets.filter((ticket) => ticket.targetRepo === repo.targetRepo).length }))
        .filter((repo) => repo.ticketCount > 0);
      const added = byRepo
        ? byRepo.reduce((sum, repo) => sum + ticketsCap(repo.perLandedTicketUsd, repo.ticketCount), 0)
        : ticketsCap(basis.perLandedTicketUsd, tickets.length);
      const capUsd = Math.round(((raisedFrom ?? 0) + added) * 100) / 100;
      const noted = await host.post(order, { author: "Factory", text: ticketsCapText(capUsd, tickets.length, basis, raisedFrom, byRepo) });
      // No Surface acted: a cap hold the new cap lifts is resolved by the factory.
      await changeCap(noted, capUsd, undefined, { capFromTickets: { ...basis, applied: true } });
    },

    async updateSettings(command: UpdateSettings): Promise<CommandResult<UpdateSettings>> {
      const applied = applySettings(settings, command.settings);
      if ("error" in applied) return { ok: false, error: applied.error };
      const wasPaused = newRunsPaused();
      settings = applied.settings;
      ownerChanges = mergeSettingsChanges(ownerChanges, command.settings as SettingsChange);
      const when = at();
      ownerChangedAt = { ...ownerChangedAt, ...Object.fromEntries(Object.keys(command.settings as object).map((name) => [name, when])) };
      host.settingsChanged();
      await host.emit({ type: "SettingsChanged", at: at(), settings });
      await reportPauseChange(wasPaused);
      await checkCeiling(command.from);
      await releaseHeld();
      return { ok: true };
    },

    /**
     * The owner's decision on a cap item. At an Order's cap: continue with a
     * higher cap, or stop the Order. At the monthly ceiling: continue this
     * month, or stay paused.
     */
    async resolve(item: OrderCapItem | MonthlyCeilingItem, decision: InboxDecision, from: Surface): Promise<void> {
      if (item.kind === "MonthlyCeiling") {
        const wasPaused = newRunsPaused();
        if (decision === "approve") continuedMonth = item.month;
        await host.closeInboxItem(item, { outcome: decision === "approve" ? "Approved" : "Rejected", from });
        await reportPauseChange(wasPaused);
        await releaseHeld();
        return;
      }
      const order = host.order(item.orderId)!;
      if (decision === "approve") {
        const raised = host.save({
          ...order,
          costCapUsd: Math.max(order.costCapUsd, order.cost.total.estimatedUsd) + settings.orderCapUsd,
        });
        await host.emit({ type: "OrderCapChanged", at: at(), order: raised });
        await releaseOrder(order.id, { outcome: "Approved", from });
        return;
      }
      await host.closeInboxItem(item, { outcome: "Rejected", from });
      await host.abandon(order, from);
    },
  };
}

export type Budget = ReturnType<typeof createBudget>;

/** The budget's part of the factory's checkpoint. */
export interface BudgetState {
  readonly ownerSettings: SettingsChange;
  /** When the owner last changed each of `ownerSettings`' top-level fields. Checkpoints from before it have none. */
  readonly ownerSettingsAt?: OwnerSettingsTimes;
  readonly spend: readonly SpendEntry[];
  readonly continuedMonth?: string;
  readonly asked?: { readonly month: string; readonly ceilingUsd: number };
}
