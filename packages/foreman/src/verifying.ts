import type { ForemanEvent } from "./events.ts";
import { READY_FOR_AGENT } from "./foreman.ts";
import {
  fixTicket,
  HOLDOUT_FIX,
  holdoutPage,
  parseVerdict,
  readHoldoutPage,
  takeHoldoutScenarios,
  verifierPrompt,
  type HoldoutScenario,
} from "./holdout.ts";
import { holdoutSuitePath, readHoldoutSuite } from "./holdout-suite.ts";
import type { CommandResult, ResolveInboxItem } from "./commands.ts";
import type { InboxItem, InboxResolution, VerifyingEscalationItem } from "./inbox.ts";
import type { Surface } from "./orders.ts";
import type { ConversationMessage, HoldoutView, OrderView, ScenarioResult, TicketView } from "./orders.ts";
import type { ForemanPorts, RunRequest } from "./ports/index.ts";
import type { ModelRole } from "./settings.ts";
import { orderLabel, roleLabel } from "./tickets.ts";

/** What the Verifying loop needs from the Foreman it runs in. */
export interface VerifyingDeps {
  readonly ports: ForemanPorts;
  /** The Order as it is now. */
  current(orderId: string): OrderView;
  save(order: OrderView): OrderView;
  emit(event: ForemanEvent): Promise<void>;
  now(): string;
  post(order: OrderView, message: Omit<ConversationMessage, "id" | "at">): Promise<OrderView>;
  /** Starts a Run for the Order, adds it to the Order's Runs and announces it. Undefined if it couldn't start. */
  startRun(
    order: OrderView,
    request: Pick<RunRequest, "prompt" | "baseBranch"> & { readonly role: ModelRole },
  ): Promise<string | undefined>;
  /** Dispatches Ready Tickets across every building Order. */
  reconcile(): Promise<void>;
  openInboxItem(fields: Omit<VerifyingEscalationItem, "id" | "openedAt">): Promise<void>;
  closeInboxItem(item: InboxItem, fields: Omit<InboxResolution, "at">): Promise<InboxResolution>;
  /** Stops the Order for good, with its Runs. */
  abandon(order: OrderView, from: Surface): Promise<void>;
  /** Every Holdout Scenario passed and the Order is at its merge Gate: its PR is opened next. */
  reachedMergeGate(orderId: string): Promise<void>;
}

/** After this many failed Verifying rounds in a row, the Order waits for the owner instead of building again. */
export const MAX_VERIFYING_ROUNDS = 3;

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Holdout Scenarios and the Verifying loop (ADR-0006): keeps the scenarios the
 * grilling PM wrote in the Brain, out of everything Implementers can read.
 */
export function createVerifying(deps: VerifyingDeps) {
  const { ports } = deps;

  /**
   * Grilling finished: takes the Holdout Scenarios out of the PM's last words
   * and commits them to the Brain under the Order. Returns the Order and what
   * the PM said without them, which is all the conversation ever sees.
   */
  async function keepScenarios(order: OrderView, summary: string): Promise<{ order: OrderView; rest: string }> {
    const { rest, scenarios, problem } = takeHoldoutScenarios(summary);
    if (problem !== undefined) {
      const told = await deps.post(order, { author: "Factory", text: `The PM's Holdout Scenarios weren't kept: ${problem}` });
      return { order: told, rest };
    }
    if (scenarios === undefined) return { order, rest };
    const page = holdoutPage(order, scenarios);
    try {
      await ports.brainStore.commit({
        message: `Hold out ${scenarios.length} scenarios for "${order.request}"`,
        pages: [page],
      });
    } catch (error) {
      const told = await deps.post(order, {
        author: "Factory",
        text: `Couldn't keep the Holdout Scenarios in the Brain: ${errorText(error)}`,
      });
      return { order: told, rest };
    }
    const kept = deps.save({ ...deps.current(order.id), holdout: { path: page.path, scenarioCount: scenarios.length, rounds: [] } });
    return { order: kept, rest };
  }

  /** The Order's Holdout Scenarios, read from the Brain. Empty if it has none or they can't be read. */
  async function scenariosOf(order: OrderView): Promise<readonly HoldoutScenario[]> {
    if (order.holdout === undefined) return [];
    try {
      return readHoldoutPage((await ports.brainStore.read(order.holdout.path)) ?? "");
    } catch (error) {
      console.error(`Foreman could not read the Holdout Scenarios of Order ${order.id}`, error);
      return [];
    }
  }

  /** The Target Repo's Holdout Suite: earlier closed Orders' scenarios, which every later Order is verified against too. */
  async function suiteOf(order: OrderView): Promise<readonly HoldoutScenario[]> {
    try {
      return readHoldoutSuite(await ports.brainStore.read(holdoutSuitePath(order.targetRepo)));
    } catch (error) {
      console.error(`Foreman could not read the Holdout Suite of ${order.targetRepo}`, error);
      return [];
    }
  }

  /** What a round checks: the Order's own scenarios, then the first `suiteCount` of its repo's Holdout Suite. */
  async function roundScenarios(
    order: OrderView,
    suiteCount?: number,
  ): Promise<{ readonly scenarios: readonly HoldoutScenario[]; readonly fromSuite: number }> {
    const own = await scenariosOf(order);
    if (own.length === 0) return { scenarios: own, fromSuite: 0 };
    const suite = (await suiteOf(order)).slice(0, suiteCount);
    return { scenarios: [...own, ...suite], fromSuite: suite.length };
  }

  /** Every Ticket is done: a Verifier Run checks every Holdout Scenario, and the repo's Holdout Suite, against the Integration Branch. */
  async function startRound(orderId: string): Promise<void> {
    const order = deps.current(orderId);
    const { scenarios, fromSuite: suiteScenarios } = await roundScenarios(order);
    if (scenarios.length === 0) {
      await deps.post(order, {
        author: "Factory",
        text: "There are no Holdout Scenarios for this Order, so the Verifier has nothing to check it against.",
      });
      return;
    }
    const holdout = order.holdout!;
    const number = holdout.rounds.length + 1;
    const runId = await deps.startRun(order, {
      role: "verifier",
      prompt: verifierPrompt(order, scenarios, number),
      ...(order.integrationBranch !== undefined && { baseBranch: order.integrationBranch }),
    });
    if (runId === undefined) {
      await deps.post(deps.current(orderId), { author: "Factory", text: "Couldn't start the Verifier." });
      return;
    }
    // The suite may grow while the Verifier works; its verdict is read against the suite as it started.
    const started = withHoldout(deps.current(orderId), {
      rounds: [...holdout.rounds, { number, runId, ...(suiteScenarios > 0 && { suiteScenarios }) }],
    });
    await deps.post(started, {
      author: "Factory",
      text: `Verifying round ${number}: the Verifier checks ${scenarios.length} Holdout Scenarios.`,
    });
  }

  /** The round's Verifier Run was cut off (by the plan's usage limit): the round is gone, to start again from scratch. */
  function dropRound(orderId: string, runId: string): void {
    const order = deps.current(orderId);
    withHoldout(order, { rounds: order.holdout!.rounds.filter((round) => round.runId !== runId) });
  }

  /** True if the Run is a Verifier Run of the Order. */
  function verifies(order: OrderView, runId: string): boolean {
    return order.holdout?.rounds.some((round) => round.runId === runId) ?? false;
  }

  /**
   * The Verifier finished: each scenario's verdict is recorded. If all pass,
   * the Order moves to the merge Gate. Otherwise each failure becomes a fix
   * Ticket and the Order goes back to Building.
   */
  async function finishRound(orderId: string, runId: string, summary: string): Promise<void> {
    const order = deps.current(orderId);
    const round = order.holdout!.rounds.find((candidate) => candidate.runId === runId)!;
    const { scenarios } = await roundScenarios(order, round.suiteScenarios ?? 0);
    const verdict = parseVerdict(summary, scenarios);
    if ("error" in verdict) {
      await deps.post(order, { author: "Factory", text: `Couldn't read the Verifier's verdict: ${verdict.error}` });
      return;
    }
    const failed = verdict.verdicts.filter((candidate) => !candidate.passed);
    const fixes = new Map<string, TicketView>();
    try {
      for (const failure of failed) {
        const { title, body, roles } = fixTicket(failure, round.number, scenarios);
        const ticket = await ports.tracker.createTicket({
          title,
          body,
          labels: [READY_FOR_AGENT, orderLabel(order.id), ...roles.map(roleLabel), HOLDOUT_FIX],
        });
        fixes.set(failure.scenarioId, {
          id: ticket.id,
          title,
          roles,
          blockedBy: [],
          state: "Blocked",
          fixesVerifyingRound: round.number,
        });
      }
    } catch (error) {
      await deps.post(order, { author: "Factory", text: `Couldn't file the fix Tickets: ${errorText(error)}` });
      return;
    }
    const results = verdict.verdicts.map(({ scenarioId, passed, evidence }): ScenarioResult => {
      const fix = fixes.get(scenarioId);
      return { scenarioId, passed, evidence, ...(fix && { fixTicketId: fix.id }) };
    });
    const latest = deps.current(orderId);
    const judged = withHoldout(
      { ...latest, tickets: [...latest.tickets, ...fixes.values()] },
      { rounds: latest.holdout!.rounds.map((candidate) => (candidate.runId === runId ? { ...candidate, results } : candidate)) },
    );
    const passed = results.length - failed.length;
    if (failed.length === 0) {
      const atGate = deps.save({ ...judged, phase: "MergeGate" });
      await deps.emit({ type: "OrderPhaseChanged", at: deps.now(), order: atGate });
      await deps.post(atGate, {
        author: "Factory",
        text: `Verifying round ${round.number}: all ${results.length} Holdout Scenarios pass.`,
      });
      await deps.reachedMergeGate(orderId);
      return;
    }
    const outcome = `Verifying round ${round.number}: ${passed} of ${results.length} Holdout Scenarios pass. Filed ${plural(fixes.size, "fix Ticket")}`;
    if (round.number % MAX_VERIFYING_ROUNDS === 0) {
      await deps.openInboxItem({
        kind: "VerifyingEscalation",
        orderId,
        title: `Verifying failed ${MAX_VERIFYING_ROUNDS} rounds in a row: ${judged.request}`,
        failedRounds: MAX_VERIFYING_ROUNDS,
        passed,
        scenarioCount: results.length,
      });
      await deps.post(deps.current(orderId), {
        author: "Factory",
        text: `${outcome}. After ${MAX_VERIFYING_ROUNDS} failed rounds in a row, the Order waits for you in the Inbox.`,
      });
      return;
    }
    await buildFixes(orderId, `${outcome} and went back to Building.`);
  }

  /** Back to Building, where the reconcile loop dispatches the fix Tickets. */
  async function buildFixes(orderId: string, text: string): Promise<void> {
    const building = deps.save({ ...deps.current(orderId), phase: "Building" });
    await deps.emit({ type: "OrderPhaseChanged", at: deps.now(), order: building });
    await deps.post(building, { author: "Factory", text });
    await deps.reconcile();
  }

  /**
   * The owner decided on an escalation: Try again builds the last round's fix
   * Tickets and verifies again; Stop abandons the Order.
   */
  async function resolveEscalation(item: VerifyingEscalationItem, command: ResolveInboxItem): Promise<CommandResult> {
    if (command.decision === "reject") {
      await deps.closeInboxItem(item, { outcome: "Rejected", from: command.from });
      await deps.abandon(deps.current(item.orderId), command.from);
      return { ok: true, orderId: item.orderId };
    }
    await deps.closeInboxItem(item, { outcome: "Approved", from: command.from });
    await buildFixes(item.orderId, "Trying again: building the fix Tickets, then verifying again.");
    return { ok: true, orderId: item.orderId };
  }

  function withHoldout(order: OrderView, change: Partial<HoldoutView>): OrderView {
    return deps.save({ ...order, holdout: { ...order.holdout!, ...change } });
  }

  return { keepScenarios, startRound, dropRound, verifies, finishRound, resolveEscalation };
}

export type Verifying = ReturnType<typeof createVerifying>;
