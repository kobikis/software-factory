import { randomUUID } from "node:crypto";
import { createBudget } from "./budget.ts";
import type {
  AbandonOrder,
  Answer,
  CommandResult,
  ForemanCommand,
  LinkSlackThread,
  ResolveInboxItem,
  SetOrderCap,
  StartOrder,
  UpdateSettings,
} from "./commands.ts";
import { NO_COST, withCostRollup, type CostReport } from "./costs.ts";
import type { ForemanEvent } from "./events.ts";
import { applySettings, DEFAULT_SETTINGS, type Settings, type SettingsChange } from "./settings.ts";
import { rejectionNeedsComment, type InboxItem, type InboxResolution, type NewInboxItem } from "./inbox.ts";
import {
  ORDER_PHASES,
  type ConversationMessage,
  type FactoryStatus,
  type OrderView,
  type RunView,
  type SlackThread,
  type SpecView,
  type Surface,
  type TicketView,
} from "./orders.ts";
import type { ForemanPorts, RunEvent, Ticket } from "./ports/index.ts";
import { skillPrompt } from "./skills.ts";
import { orderLabel, parseProposedTickets, roleLabel, TICKET_ROLES } from "./tickets.ts";

export type Unsubscribe = () => void;

const TARGET_REPO = /^[\w.-]+\/[\w.-]+$/;

function isSlackThread(value: unknown): value is SlackThread {
  if (typeof value !== "object" || value === null) return false;
  const { channel, threadTs } = value as Record<string, unknown>;
  return typeof channel === "string" && channel !== "" && typeof threadTs === "string" && threadTs !== "";
}

function isSurface(value: unknown): value is Surface {
  return value === "slack" || value === "ui";
}

/** The label that tells agents a published spec or Ticket is ready to work on. */
export const READY_FOR_AGENT = "ready-for-agent";

/**
 * What a PM Run is for. Grilling and writing the spec are separate Runs, each
 * started with its skill's slash command, since both skills are user-invocable only.
 */
type PmStep = "grilling" | "spec" | "tickets";

/** The prompt that starts an Order's grilling, or resumes it after the owner rejected the spec. */
function grillingPrompt(order: OrderView, rejection?: { comment: string; spec: SpecView }): string {
  const prompt = skillPrompt("grill-with-docs", order.request);
  if (!rejection) return prompt;
  return [
    prompt,
    "",
    "The owner rejected the spec written after the last grilling, saying:",
    rejection.comment,
    "",
    "Keep grilling until the spec can be fixed. The rejected spec:",
    rejection.spec.body,
    "",
    "The grilling so far:",
    transcript(order),
  ].join("\n");
}

/** The prompt that turns a finished grilling into a spec. The Foreman, not the agent, publishes it. */
function specPrompt(order: OrderView): string {
  return [
    skillPrompt("to-spec", order.request),
    "",
    "The grilling transcript:",
    transcript(order),
    "",
    "Don't publish the spec yourself. End with the full spec in markdown as your final message, starting with a `# Title` line.",
  ].join("\n");
}

/** The prompt that cuts an approved spec into Tickets. The Foreman, not the agent, publishes them. */
function ticketingPrompt(order: OrderView, spec: SpecView): string {
  return [
    skillPrompt("to-tickets", `the approved spec, Ticket #${spec.ticketId}: ${spec.title}`),
    "",
    "The approved spec:",
    spec.body,
    "",
    "The owner has already approved this spec, so don't quiz them about the breakdown.",
    "Don't publish the Tickets yourself. Give each Ticket one or more Roles from: " + TICKET_ROLES.join(", ") + ".",
    "End with the Tickets as your final message: a JSON array in a ```json block, blockers first, where each Ticket is",
    '{"key": "T1", "title": "…", "body": "markdown: what to build and acceptance criteria", "roles": ["backend"], "blockedBy": ["keys of earlier Tickets"]}.',
  ].join("\n");
}

/** The prompt for a Ticket's Implementer Run: the Ticket as the tracker holds it. */
function implementerPrompt(ticket: Ticket): string {
  return [
    skillPrompt("tdd", `Implement Ticket #${ticket.id}: ${ticket.title}`),
    "",
    ticket.body,
    "",
    "Work on this Ticket only. Commit your work, and end with a short summary of what you changed.",
  ].join("\n");
}

/** The Order's conversation as plain text, oldest first. */
function transcript(order: OrderView): string {
  return order.conversation
    .map((message) => {
      const lines = [`${message.author}: ${message.text}`.trimEnd()];
      for (const question of message.round?.questions ?? []) {
        const recommended = question.recommendedAnswer === undefined ? "" : ` (recommended: ${question.recommendedAnswer})`;
        lines.push(`  ${question.number}. ${question.question}${recommended}`);
      }
      return lines.join("\n");
    })
    .join("\n");
}

/** A spec's title is its first heading, or else the Order's request. */
function specTitle(body: string, order: OrderView): string {
  return /^#\s+(.+?)\s*$/m.exec(body)?.[1] ?? `Spec: ${order.request}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The coordinator every Surface talks to: one command interface in, one event
 * stream out. All state and rules live behind it (ADR-0005).
 */
export interface Foreman {
  execute<C extends ForemanCommand>(command: C): Promise<CommandResult<C>>;
  subscribe(listener: (event: ForemanEvent) => void): Unsubscribe;
  /** The Orders that exist now, oldest first, so a Surface can render before the next event. */
  orders(): readonly OrderView[];
  /** Open Orders by phase and the Inbox count, as the "status?" summary shows them. */
  status(): FactoryStatus;
  /** Everything waiting on the owner now, oldest first. Resolved items leave it. */
  inbox(): readonly InboxItem[];
  /** The factory's Cost today, this month and all time, and whether new Runs are paused. */
  costs(): CostReport;
  /** The caps, the Run limit and the model per Role, as the owner last set them. */
  settings(): Settings;
}

export interface ForemanOptions {
  /** The most Ticket Runs working at once, across every Order. Defaults to 3. Same as `settings.maxConcurrentRuns`. */
  readonly maxConcurrentRuns?: number;
  /** The Settings the Foreman starts with; the rest are DEFAULT_SETTINGS. The owner can change them later. */
  readonly settings?: SettingsChange;
}

export const DEFAULT_MAX_CONCURRENT_RUNS = DEFAULT_SETTINGS.maxConcurrentRuns;

export function createForeman(ports: ForemanPorts, options: ForemanOptions = {}): Foreman {
  const initial = applySettings(DEFAULT_SETTINGS, {
    ...options.settings,
    ...(options.maxConcurrentRuns !== undefined && { maxConcurrentRuns: options.maxConcurrentRuns }),
  });
  if ("error" in initial) throw new Error(`Invalid Foreman settings: ${initial.error}`);
  const listeners = new Set<(event: ForemanEvent) => void>();
  const orders = new Map<string, OrderView>();
  /** Which Order each Run works for. */
  const runOrders = new Map<string, string>();
  /** What each PM Run is for. */
  const pmSteps = new Map<string, PmStep>();
  /** Open Inbox items, oldest first. */
  const inbox = new Map<string, InboxItem>();
  let queue: Promise<unknown> = Promise.resolve();
  const budget = createBudget(
    {
      now: () => ports.clock.now(),
      order: (orderId) => orders.get(orderId),
      save,
      emit,
      post,
      openInboxItem,
      closeInboxItem,
      inbox: () => [...inbox.values()],
      stopRun: (runId) => ports.agentRunner.stopRun(runId),
      failRun,
      abandon,
      reconcile,
    },
    initial.settings,
  );

  /**
   * Commands and Run events change state one at a time, in arrival order, so
   * each event's view follows from the one before it.
   */
  function serially<T>(task: () => Promise<T>): Promise<T> {
    const result = queue.then(task);
    queue = result.catch(() => {});
    return result;
  }

  const now = () => ports.clock.now().toISOString();

  async function emit(event: ForemanEvent): Promise<void> {
    await ports.eventLog.append(event);
    for (const listener of listeners) {
      try {
        listener(event);
      } catch (error) {
        // A broken Surface must not stop the Foreman or the other Surfaces.
        console.error("Foreman event listener failed", error);
      }
    }
  }

  /** Stores the Order, with its Cost rolled up from its Runs, as every Surface will see it. */
  function save(order: OrderView): OrderView {
    const rolledUp = withCostRollup(order);
    orders.set(order.id, rolledUp);
    return rolledUp;
  }

  function withRun(order: OrderView, runId: string, change: Partial<RunView>): OrderView {
    return { ...order, runs: order.runs.map((run) => (run.id === runId ? { ...run, ...change } : run)) };
  }

  /** Starts a PM Run for the Order. Returns the Order with the Run, or undefined if it couldn't start. */
  async function startPmRun(order: OrderView, step: PmStep, prompt: string): Promise<OrderView | undefined> {
    let runId: string;
    try {
      ({ runId } = await ports.agentRunner.startRun(
        { role: "pm", prompt, orderId: order.id, targetRepo: order.targetRepo, ...budget.runLimits("pm") },
        (event) => serially(() => onRunEvent(event)),
      ));
    } catch (error) {
      // Retry policy comes with the reconcile loop.
      console.error("Foreman could not start a PM Run", error);
      return undefined;
    }
    runOrders.set(runId, order.id);
    pmSteps.set(runId, step);
    const current = orders.get(order.id)!;
    return save({ ...current, runs: [...current.runs, { id: runId, role: "pm", status: "Running" }] });
  }

  /** Moves the Order to Grilling with a new grilling PM Run. The Order stays where it was if the Run can't start. */
  async function startGrilling(order: OrderView, prompt: string): Promise<void> {
    const started = await startPmRun(order, "grilling", prompt);
    if (!started) return;
    const grilling = save({ ...started, phase: "Grilling" });
    const at = now();
    await emit({ type: "OrderPhaseChanged", at, order: grilling });
    await emit({ type: "RunStarted", at, order: grilling, runId: grilling.runs.at(-1)!.id });
  }

  /** Grilling is over: a PM Run writes the spec from its transcript. */
  async function startSpec(order: OrderView): Promise<void> {
    const started = await startPmRun(order, "spec", specPrompt(order));
    if (started) await emit({ type: "RunStarted", at: now(), order: started, runId: started.runs.at(-1)!.id });
  }

  /** The spec is approved: a PM Run cuts it into Tickets. */
  async function startTicketing(order: OrderView, spec: SpecView): Promise<void> {
    const started = await startPmRun(order, "tickets", ticketingPrompt(order, spec));
    if (started) await emit({ type: "RunStarted", at: now(), order: started, runId: started.runs.at(-1)!.id });
  }

  /** Publishes the spec to the tracker and stops the Order at the spec Gate. */
  async function publishSpec(order: OrderView, body: string): Promise<void> {
    const title = specTitle(body, order);
    let ticketId: string;
    try {
      ({ id: ticketId } = await ports.tracker.createTicket({ title, body, labels: [READY_FOR_AGENT] }));
    } catch (error) {
      await post(order, { author: "Factory", text: `Couldn't publish the spec to the tracker: ${errorText(error)}` });
      return;
    }
    if (order.spec) await supersede(order.spec.ticketId, ticketId);

    const spec: SpecView = { ticketId, title, body };
    const atGate = save({ ...orders.get(order.id)!, phase: "SpecGate", spec });
    await emit({ type: "OrderPhaseChanged", at: now(), order: atGate });
    await openInboxItem({ kind: "SpecGate", orderId: atGate.id, title: `Approve the spec: ${title}`, spec });
  }

  /** A rewritten spec replaces the rejected one on the tracker. */
  async function supersede(oldTicketId: string, newTicketId: string): Promise<void> {
    try {
      await ports.tracker.comment(oldTicketId, `Superseded by #${newTicketId}.`);
      await ports.tracker.closeTicket(oldTicketId);
    } catch (error) {
      console.error(`Foreman could not close the superseded spec ${oldTicketId}`, error);
    }
  }

  async function openInboxItem(fields: NewInboxItem): Promise<void> {
    const at = now();
    const item = { id: randomUUID(), openedAt: at, ...fields } as InboxItem;
    inbox.set(item.id, item);
    const order = item.orderId === undefined ? undefined : orders.get(item.orderId);
    await emit({ type: "InboxItemOpened", at, item, ...(order && { order }) });
  }

  async function closeInboxItem(item: InboxItem, resolution: Omit<InboxResolution, "at">): Promise<void> {
    const at = now();
    inbox.delete(item.id);
    const order = item.orderId === undefined ? undefined : orders.get(item.orderId);
    const resolved: InboxItem = { ...item, resolution: { ...resolution, at } };
    await emit({ type: "InboxItemResolved", at, item: resolved, ...(order && { order }) });
  }

  /** Adds a message to the Order's conversation and tells every Surface. */
  async function post(order: OrderView, message: Omit<ConversationMessage, "id" | "at">): Promise<OrderView> {
    const at = now();
    const posted: ConversationMessage = { id: String(order.conversation.length + 1), at, ...message };
    const updated = save({ ...order, conversation: [...order.conversation, posted] });
    await emit({ type: "MessagePosted", at, order: updated, message: posted });
    return updated;
  }

  async function onRunEvent(event: RunEvent): Promise<void> {
    const orderId = runOrders.get(event.runId);
    const order = orderId === undefined ? undefined : orders.get(orderId);
    const run = order?.runs.find((candidate) => candidate.id === event.runId);
    // A stopped Run's late words, or an unknown Run's, change nothing.
    if (!order || run?.status !== "Running") return;

    switch (event.type) {
      case "RunAsked": {
        const rounds = order.conversation.filter((message) => message.round).length;
        await post(withRun({ ...order, awaitingAnswer: true }, run.id, { status: "WaitingOnOwner" }), {
          author: "PM",
          text: event.preamble ?? "",
          round: {
            number: rounds + 1,
            questions: event.questions.map(({ question, recommendedAnswer }, index) => ({
              number: index + 1,
              question,
              ...(recommendedAnswer !== undefined && { recommendedAnswer }),
            })),
          },
        });
        return;
      }
      case "RunFinished": {
        const summary = event.summary?.trim() ?? "";
        let finished = save(
          withRun(order, run.id, {
            status: "Finished",
            ...(event.branch !== undefined && { branch: event.branch }),
            ...(event.commits !== undefined && { commits: [...event.commits] }),
          }),
        );
        if (run.ticketId !== undefined) {
          await emit({ type: "RunFinished", at: now(), order: finished, runId: run.id });
          await completeTicket(finished, run.ticketId, summary);
          return;
        }
        if (pmSteps.get(run.id) === "spec") {
          await emit({ type: "RunFinished", at: now(), order: finished, runId: run.id });
          if (summary === "") await post(finished, { author: "Factory", text: "The PM finished without writing a spec." });
          else await publishSpec(finished, summary);
          return;
        }
        if (pmSteps.get(run.id) === "tickets") {
          await emit({ type: "RunFinished", at: now(), order: finished, runId: run.id });
          await cutTickets(finished, summary);
          return;
        }
        if (summary !== "") finished = await post(finished, { author: "PM", text: summary });
        await emit({ type: "RunFinished", at: now(), order: finished, runId: run.id });
        if (pmSteps.get(run.id) === "grilling") await budget.startWhenAllowed(finished, () => startSpec(finished));
        return;
      }
      case "RunFailed":
        await failRun(run.id, event.reason);
        return;
      case "RunCostUpdated":
        await budget.onRunCost(order, run, event.cost);
        return;
      case "RunProgressed":
        // Activity feeds the Run's activity stream, which doesn't exist yet. It changes no state.
        return;
    }
  }

  /** Marks a Run failed and tells the owner in the Order's conversation. A failed Ticket Run fails its Ticket. */
  async function failRun(runId: string, reason: string): Promise<void> {
    const order = orders.get(runOrders.get(runId) ?? "");
    if (!order) return;
    const failed = save(withRun({ ...order, awaitingAnswer: false }, runId, { status: "Failed" }));
    await emit({ type: "RunFailed", at: now(), order: failed, runId, reason });
    const posted = await post(failed, { author: "Factory", text: `The ${roleOf(failed, runId)} Run failed: ${reason}` });
    const ticketId = failed.runs.find((run) => run.id === runId)?.ticketId;
    if (ticketId === undefined) return;
    // Retrying a failed Ticket comes with the retry policy; until then it stays Failed.
    await changeTicket(posted, ticketId, { state: "Failed" });
    await reconcile();
  }

  /** Publishes the Tickets the Ticketing Run proposed, then starts building the Order's Frontier. */
  async function cutTickets(order: OrderView, summary: string): Promise<void> {
    const proposal = parseProposedTickets(summary);
    if ("error" in proposal) {
      await post(order, { author: "Factory", text: `Couldn't read the Tickets from the Ticketing Run: ${proposal.error}` });
      return;
    }
    const ids = new Map<string, string>();
    const tickets: TicketView[] = [];
    try {
      for (const proposed of proposal.tickets) {
        const blockedBy = proposed.blockedBy.map((key) => ids.get(key)!);
        const ticket = await ports.tracker.createTicket({
          title: proposed.title,
          body: proposed.body,
          labels: [READY_FOR_AGENT, orderLabel(order.id), ...proposed.roles.map(roleLabel)],
          blockedBy,
        });
        ids.set(proposed.key, ticket.id);
        // Whether a Ticket is Ready is the tracker's Frontier's call, made when the Order is reconciled.
        tickets.push({ id: ticket.id, title: proposed.title, roles: proposed.roles, blockedBy, state: "Blocked" });
      }
    } catch (error) {
      await post(order, { author: "Factory", text: `Couldn't publish the Tickets to the tracker: ${errorText(error)}` });
      return;
    }
    const building = save({ ...orders.get(order.id)!, phase: "Building", tickets });
    await emit({ type: "OrderPhaseChanged", at: now(), order: building });
    await post(building, { author: "Factory", text: `Cut ${tickets.length} Tickets from the spec.` });
    await reconcile();
  }

  /** Updates one of the Order's Tickets and tells every Surface. */
  async function changeTicket(order: OrderView, ticketId: string, change: Partial<TicketView>): Promise<OrderView> {
    const changed = save({
      ...order,
      tickets: order.tickets.map((ticket) => (ticket.id === ticketId ? { ...ticket, ...change } : ticket)),
    });
    await emit({ type: "TicketStateChanged", at: now(), order: changed, ticketId });
    return changed;
  }

  /** A Ticket's Implementer Run finished: the Ticket is done, which may free its dependents and the Order. */
  async function completeTicket(order: OrderView, ticketId: string, summary: string): Promise<void> {
    try {
      if (summary !== "") await ports.tracker.comment(ticketId, summary);
      await ports.tracker.closeTicket(ticketId);
    } catch (error) {
      const posted = await post(order, {
        author: "Factory",
        text: `Couldn't close Ticket #${ticketId} on the tracker: ${errorText(error)}`,
      });
      await changeTicket(posted, ticketId, { state: "Failed" });
      await reconcile();
      return;
    }
    const done = await changeTicket(order, ticketId, { state: "Done" });
    if (done.tickets.every((ticket) => ticket.state === "Done")) {
      const verifying = save({ ...done, phase: "Verifying" });
      await emit({ type: "OrderPhaseChanged", at: now(), order: verifying });
      await post(verifying, { author: "Factory", text: `All ${done.tickets.length} Tickets are done.` });
    }
    await reconcile();
  }

  /** Ticket Runs working now, or waiting on the owner, across every Order. */
  function activeTicketRuns(): number {
    let active = 0;
    for (const order of orders.values()) {
      active += order.runs.filter(
        (run) => run.ticketId !== undefined && (run.status === "Running" || run.status === "WaitingOnOwner"),
      ).length;
    }
    return active;
  }

  /**
   * The reconcile loop: brings every building Order's Tickets up to date with
   * the tracker's Frontier and dispatches Ready Tickets, oldest Order first,
   * while fewer than the maximum Ticket Runs are working. A Ticket only ever
   * leaves Ready by being dispatched, so it gets exactly one Implementer Run.
   */
  async function reconcile(): Promise<void> {
    for (const { id } of [...orders.values()].filter((order) => order.phase === "Building")) {
      let frontier: readonly Ticket[];
      try {
        frontier = await ports.tracker.frontier({ labels: [orderLabel(id)], state: "open" });
      } catch (error) {
        console.error(`Foreman could not read the Frontier of Order ${id}`, error);
        continue;
      }
      for (const ticket of orders.get(id)!.tickets) {
        if (ticket.state === "Blocked" && frontier.some((candidate) => candidate.id === ticket.id)) {
          await changeTicket(orders.get(id)!, ticket.id, { state: "Ready" });
        }
      }
      // A paused Order's Tickets stay Ready until it may start Runs again.
      if (!budget.mayStartRuns(id)) continue;
      for (const ticket of orders.get(id)!.tickets.filter((candidate) => candidate.state === "Ready")) {
        if (activeTicketRuns() >= budget.settings().maxConcurrentRuns) return;
        const published = frontier.find((candidate) => candidate.id === ticket.id);
        if (published) await dispatch(orders.get(id)!, ticket, published);
      }
    }
  }

  /** Starts the Ticket's one Implementer Run. If it can't start, the Ticket stays Ready for the next reconcile. */
  async function dispatch(order: OrderView, ticket: TicketView, published: Ticket): Promise<void> {
    const role = ticket.roles[0] ?? "implementer";
    let runId: string;
    try {
      ({ runId } = await ports.agentRunner.startRun(
        {
          role,
          prompt: implementerPrompt(published),
          orderId: order.id,
          ticketId: ticket.id,
          targetRepo: order.targetRepo,
          ...budget.runLimits("implementer"),
        },
        (event) => serially(() => onRunEvent(event)),
      ));
    } catch (error) {
      console.error(`Foreman could not start a Run for Ticket ${ticket.id}`, error);
      return;
    }
    runOrders.set(runId, order.id);
    const current = orders.get(order.id)!;
    const started = save({
      ...current,
      runs: [...current.runs, { id: runId, role, ticketId: ticket.id, status: "Running" }],
    });
    await emit({ type: "RunStarted", at: now(), order: started, runId });
    await changeTicket(started, ticket.id, { state: "Running", runId });
  }

  function roleOf(order: OrderView, runId: string): string {
    return order.runs.find((run) => run.id === runId)?.role.toUpperCase() ?? "agent";
  }

  async function startOrder(command: StartOrder): Promise<CommandResult> {
    if (typeof command.request !== "string" || typeof command.targetRepo !== "string") {
      return { ok: false, error: "StartOrder needs a request and a Target Repo." };
    }
    const request = command.request.trim();
    const targetRepo = command.targetRepo.trim();
    if (request === "") return { ok: false, error: "An Order needs a request." };
    if (!TARGET_REPO.test(targetRepo)) {
      return { ok: false, error: "The Target Repo must look like owner/name." };
    }
    if (command.slackThread !== undefined && !isSlackThread(command.slackThread)) {
      return { ok: false, error: "A Slack thread needs a channel and a thread ts." };
    }

    const at = now();
    const order = save({
      id: randomUUID(),
      request,
      targetRepo,
      phase: "Intake",
      createdAt: at,
      ...(command.slackThread && {
        slackThread: { channel: command.slackThread.channel, threadTs: command.slackThread.threadTs },
      }),
      conversation: [],
      awaitingAnswer: false,
      runs: [],
      tickets: [],
      cost: { total: NO_COST, byRole: [] },
      costCapUsd: budget.settings().orderCapUsd,
    });
    await emit({ type: "OrderCreated", at, order });
    await budget.startWhenAllowed(order, () => startGrilling(order, grillingPrompt(order)));
    return { ok: true, orderId: order.id };
  }

  async function answer(command: Answer): Promise<CommandResult> {
    if (typeof command.text !== "string" || command.text.trim() === "") {
      return { ok: false, error: "An answer needs some text." };
    }
    if (!isSurface(command.from)) return { ok: false, error: "An answer must say which Surface it came from." };
    const order = typeof command.orderId === "string" ? orders.get(command.orderId) : undefined;
    if (!order) return { ok: false, error: "There is no such Order." };
    const waiting = order.runs.find((run) => run.status === "WaitingOnOwner");
    if (!order.awaitingAnswer || !waiting) {
      return { ok: false, error: "The Order is not waiting for an answer right now." };
    }

    const text = command.text.trim();
    await post(withRun({ ...order, awaitingAnswer: false }, waiting.id, { status: "Running" }), {
      author: "Owner",
      text,
      from: command.from,
    });
    try {
      await ports.agentRunner.resumeRun(waiting.id, text);
    } catch (error) {
      await failRun(waiting.id, `Could not resume the Run: ${String(error)}`);
    }
    return { ok: true, orderId: order.id };
  }

  async function abandonOrder(command: AbandonOrder): Promise<CommandResult> {
    if (!isSurface(command.from)) return { ok: false, error: "Abandoning must say which Surface it came from." };
    const order = typeof command.orderId === "string" ? orders.get(command.orderId) : undefined;
    if (!order) return { ok: false, error: "There is no such Order." };
    if (order.phase === "Abandoned") return { ok: false, error: "That Order is already abandoned." };
    if (order.phase === "Closed") return { ok: false, error: "That Order is already closed." };
    await abandon(order, command.from);
    return { ok: true, orderId: order.id };
  }

  /** Stops an open Order for good: its Runs stop, its Inbox items are withdrawn, and nothing it held will start. */
  async function abandon(order: OrderView, from: Surface): Promise<void> {
    budget.forget(order.id);
    const active = order.runs.filter((run) => run.status === "Running" || run.status === "WaitingOnOwner");
    for (const run of active) {
      try {
        await ports.agentRunner.stopRun(run.id);
      } catch (error) {
        console.error(`Foreman could not stop Run ${run.id}`, error);
      }
    }
    const { paused: _paused, ...unpaused } = order;
    const abandoned = save({
      ...unpaused,
      phase: "Abandoned",
      awaitingAnswer: false,
      runs: order.runs.map((run) => (active.includes(run) ? { ...run, status: "Stopped" } : run)),
      tickets: order.tickets.map((ticket) => (ticket.state === "Running" ? { ...ticket, state: "Stopped" } : ticket)),
    });
    await emit({ type: "OrderPhaseChanged", at: now(), order: abandoned });
    for (const item of [...inbox.values()].filter((candidate) => candidate.orderId === order.id)) {
      await closeInboxItem(item, { outcome: "Withdrawn", from });
    }
    await post(abandoned, { author: "Factory", text: "Order abandoned.", from });
  }

  async function resolveInboxItem(command: ResolveInboxItem): Promise<CommandResult<ResolveInboxItem>> {
    if (!isSurface(command.from)) return { ok: false, error: "A decision must say which Surface it came from." };
    if (command.decision !== "approve" && command.decision !== "reject") {
      return { ok: false, error: "The decision must be approve or reject." };
    }
    const item = typeof command.itemId === "string" ? inbox.get(command.itemId) : undefined;
    if (!item) return { ok: false, error: "That Inbox item is already resolved, or there is no such item." };
    const comment = typeof command.comment === "string" ? command.comment.trim() : "";
    if (command.decision === "reject" && comment === "" && rejectionNeedsComment(item.kind)) {
      return { ok: false, error: "Rejecting the spec needs a comment saying what to change." };
    }
    if (item.kind !== "SpecGate") {
      await budget.resolve(item, command.decision, command.from);
      return { ok: true, ...(item.orderId !== undefined && { orderId: item.orderId }) };
    }
    const order = orders.get(item.orderId)!;

    if (command.decision === "approve") {
      await closeInboxItem(item, { outcome: "Approved", from: command.from });
      const ticketing = save({ ...orders.get(order.id)!, phase: "Ticketing" });
      await emit({ type: "OrderPhaseChanged", at: now(), order: ticketing });
      await budget.startWhenAllowed(ticketing, () => startTicketing(ticketing, item.spec));
      return { ok: true, orderId: order.id };
    }

    await closeInboxItem(item, { outcome: "Rejected", from: command.from, comment });
    try {
      await ports.tracker.removeLabels(item.spec.ticketId, [READY_FOR_AGENT]);
      await ports.tracker.comment(item.spec.ticketId, `Rejected at the spec Gate: ${comment}`);
    } catch (error) {
      console.error(`Foreman could not mark the spec ${item.spec.ticketId} rejected`, error);
    }
    const commented = await post(order, { author: "Owner", text: comment, from: command.from });
    await budget.startWhenAllowed(commented, () =>
      startGrilling(commented, grillingPrompt(commented, { comment, spec: item.spec })),
    );
    return { ok: true, orderId: order.id };
  }

  async function linkSlackThread(command: LinkSlackThread): Promise<CommandResult> {
    if (!isSlackThread(command.slackThread)) {
      return { ok: false, error: "A Slack thread needs a channel and a thread ts." };
    }
    const existing = typeof command.orderId === "string" ? orders.get(command.orderId) : undefined;
    if (!existing) return { ok: false, error: "There is no such Order." };
    if (existing.slackThread) return { ok: false, error: "That Order already has a Slack thread." };

    const order = save({
      ...existing,
      slackThread: { channel: command.slackThread.channel, threadTs: command.slackThread.threadTs },
    });
    await emit({ type: "SlackThreadLinked", at: now(), order });
    return { ok: true, orderId: order.id };
  }

  return {
    // Commands may arrive as untyped JSON from a Surface, so nothing about
    // their shape is trusted here.
    execute<C extends ForemanCommand>(command: C): Promise<CommandResult<C>> {
      return serially(async (): Promise<CommandResult> => {
        switch (typeof command === "object" && command !== null ? command.type : undefined) {
          case "StartOrder":
            return startOrder(command as StartOrder);
          case "LinkSlackThread":
            return linkSlackThread(command as LinkSlackThread);
          case "Answer":
            return answer(command as Answer);
          case "AbandonOrder":
            return abandonOrder(command as AbandonOrder);
          case "ResolveInboxItem":
            return resolveInboxItem(command as ResolveInboxItem);
          case "SetOrderCap":
            if (!isSurface((command as SetOrderCap).from)) return { ok: false, error: "A cap must say which Surface it came from." };
            return budget.setOrderCap(command as SetOrderCap);
          case "UpdateSettings":
            if (!isSurface((command as UpdateSettings).from)) {
              return { ok: false, error: "Settings must say which Surface they came from." };
            }
            return budget.updateSettings(command as UpdateSettings);
          default:
            return { ok: false, error: "Unknown command." };
        }
      }) as Promise<CommandResult<C>>;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    orders() {
      return [...orders.values()];
    },
    status() {
      const open = [...orders.values()].filter((order) => order.phase !== "Closed" && order.phase !== "Abandoned");
      return {
        openOrdersByPhase: ORDER_PHASES.map((phase) => ({
          phase,
          orders: open.filter((order) => order.phase === phase),
        })).filter((group) => group.orders.length > 0),
        inboxCount: inbox.size,
      };
    },
    inbox() {
      return [...inbox.values()];
    },
    costs() {
      return budget.report();
    },
    settings() {
      return budget.settings();
    },
  };
}
