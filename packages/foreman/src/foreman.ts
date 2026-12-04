import { randomUUID } from "node:crypto";
import { createBudget } from "./budget.ts";
import type {
  AbandonOrder,
  Answer,
  AnswerQuestion,
  CommandResult,
  ForemanCommand,
  LinkSlackThread,
  ResolveInboxItem,
  SetOrderCap,
  StartOrder,
  UpdateSettings,
} from "./commands.ts";
import { createBrainChanges, guardClosedDossiers } from "./brain-changes.ts";
import { NO_COST, withCostRollup, type CostReport } from "./costs.ts";
import { listDossierOnRepoPage, repoPagePath, startDossier } from "./dossier.ts";
import type { ForemanEvent } from "./events.ts";
import { HOLDOUT_REQUEST } from "./holdout.ts";
import {
  rejectionNeedsComment,
  type BrainChangeItem,
  type FailedTicketItem,
  type InboxDecision,
  type InboxItem,
  type InboxResolution,
  type NewInboxItem,
  type QuestionItem,
} from "./inbox.ts";
import { integrationBranchOf, landTicketRun } from "./integration.ts";
import { createMergeGate } from "./merge-gate.ts";
import { createRepoQueue } from "./repo-queue.ts";
import { createOnboarding } from "./onboarding.ts";
import { applySettings, DEFAULT_SETTINGS, type ModelRole, type Settings, type SettingsChange } from "./settings.ts";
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
import type { CommitSummary, ForemanPorts, RunEvent, RunRequest, Ticket } from "./ports/index.ts";
import { answerComment, NEEDS_INFO, questionComment, questionTitle, waitsOnlyOnQuestions } from "./questions.ts";
import {
  failedAttempts,
  failedTicketTitle,
  failureMessage,
  gaveUpComment,
  MAX_ATTEMPTS,
  READY_FOR_HUMAN,
  retryBackoffMs,
  RunWatchdog,
  STALLED_REASON,
  withActivity,
} from "./retries.ts";
import { createKnowledgeSearch, type SearchHit, type SearchOptions } from "./search.ts";
import { skillPrompt } from "./skills.ts";
import { orderLabel, parseProposedTickets, roleLabel, TICKET_ROLES } from "./tickets.ts";
import { createVerifying } from "./verifying.ts";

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
  const prompt = `${skillPrompt("grill-with-docs", order.request)}\n\n${HOLDOUT_REQUEST}`;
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

/** The prompt that cuts the owner's comment at the merge Gate into more Tickets for the Order. */
function feedbackTicketingPrompt(order: OrderView, comment: string): string {
  return [
    skillPrompt("to-tickets", "the owner's feedback at the merge Gate"),
    "",
    "The owner reviewed the Order's PR at the merge Gate and sent it back to Building, saying:",
    comment,
    "",
    ...(order.spec ? ["The approved spec, for context:", order.spec.body, ""] : []),
    "The Tickets already built:",
    ...order.tickets.map((ticket) => `- #${ticket.id} ${ticket.title}`),
    "",
    "Cut only the new work the feedback asks for. Don't quiz the owner; they have said what they want.",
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
    "If you are genuinely stuck on something only the owner can decide, ask the owner rather than guess.",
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
  /** Full-text search over the Brain and every Target Repo's glossary and ADRs, best hits first. It changes nothing. */
  search(query: string, options?: SearchOptions): Promise<readonly SearchHit[]>;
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
  /** Every working Run is watched for stalls; one that stalls is stopped and fails like any other. */
  const watchdog = new RunWatchdog(ports.clock, (runId) => serially(() => stallRun(runId)));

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
  /** The Brain as the Foreman writes it: a closed Dossier never changes. */
  const brain = guardClosedDossiers(ports.brainStore);
  const brainChanges = createBrainChanges({
    brain,
    now,
    orders: () => orders.values(),
    post: (order, message) => post(order, message),
    openInboxItem: (fields) => openInboxItem(fields),
  });
  const search = createKnowledgeSearch({
    brain,
    repoDocs: ports.repoDocs,
    targetRepos: () => [...orders.values()].map((order) => order.targetRepo),
    now: () => ports.clock.now().getTime(),
  });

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
    watchdog.sync(rolledUp.runs);
    return rolledUp;
  }

  function withRun(order: OrderView, runId: string, change: Partial<RunView>): OrderView {
    return { ...order, runs: order.runs.map((run) => (run.id === runId ? { ...run, ...change } : run)) };
  }

  /** Starts a PM Run for the Order. Returns the Order with the Run, or undefined if it couldn't start. */
  async function startPmRun(order: OrderView, step: PmStep, prompt: string): Promise<OrderView | undefined> {
    const started = await startPhaseRun(order, "pm", prompt);
    if (started) pmSteps.set(started.runs.at(-1)!.id, step);
    return started;
  }

  /** Starts a Run for one of the Order's phases. Returns the Order with the Run last, or undefined if it couldn't start. */
  async function startPhaseRun(order: OrderView, role: string, prompt: string): Promise<OrderView | undefined> {
    let runId: string;
    try {
      ({ runId } = await ports.agentRunner.startRun(
        {
          role,
          prompt,
          orderId: order.id,
          targetRepo: order.targetRepo,
          // A phase Run other than the PM's (Onboarding's) builds, so it runs on the implementer model.
          ...budget.runLimits(role === "pm" ? "pm" : "implementer"),
        },
        (event) => serially(() => onRunEvent(event)),
      ));
    } catch (error) {
      // Retry policy comes with the reconcile loop.
      console.error(`Foreman could not start a ${role} Run`, error);
      return undefined;
    }
    runOrders.set(runId, order.id);
    const current = orders.get(order.id)!;
    return save({ ...current, runs: [...current.runs, { id: runId, role, status: "Running" }] });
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
    let url: string;
    try {
      ({ id: ticketId, url } = await ports.tracker.createTicket({ title, body, labels: [READY_FOR_AGENT] }));
    } catch (error) {
      await post(order, { author: "Factory", text: `Couldn't publish the spec to the tracker: ${errorText(error)}` });
      return;
    }
    if (order.spec) await supersede(order.spec.ticketId, ticketId);

    const spec: SpecView = { ticketId, url, title, body };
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

  async function closeInboxItem(item: InboxItem, fields: Omit<InboxResolution, "at">): Promise<InboxResolution> {
    const at = now();
    inbox.delete(item.id);
    const order = item.orderId === undefined ? undefined : orders.get(item.orderId);
    const resolution: InboxResolution = { ...fields, at };
    await emit({ type: "InboxItemResolved", at, item: { ...item, resolution }, ...(order && { order }) });
    return resolution;
  }

  const onboarding = createOnboarding({
    ports,
    order: (id) => orders.get(id),
    orders: () => [...orders.values()],
    inbox: () => [...inbox.values()],
    save,
    emit,
    now,
    post,
    startRun: startPhaseRun,
    startWhenAllowed: (order, start) => budget.startWhenAllowed(order, start),
    openInboxItem,
    closeInboxItem,
    startGrilling: (order) => budget.startWhenAllowed(order, () => startGrilling(order, grillingPrompt(order))),
  });

  /**
   * Starts the Order's Dossier in the Brain with the verbatim grilling
   * transcript and the approved spec's link, and lists it on the Target Repo's
   * page, in one commit. A Dossier write is mechanical, so it needs no approval
   * (ADR-0003). If the Brain can't be written the Order still moves on, and the
   * owner is told.
   */
  async function writeDossier(order: OrderView, spec: SpecView, approval: InboxResolution): Promise<void> {
    const dossier = startDossier(order, spec, approval);
    try {
      const repoPage = listDossierOnRepoPage(await brain.read(repoPagePath(order.targetRepo)), order);
      await brain.commit({
        message: `Start the Dossier for "${order.request}": grilling transcript and spec`,
        pages: [dossier, repoPage],
      });
    } catch (error) {
      await post(order, { author: "Factory", text: `Couldn't write the Order's Dossier to the Brain: ${errorText(error)}` });
      return;
    }
    save({ ...orders.get(order.id)!, dossier: dossier.path });
  }

  /** Adds a message to the Order's conversation and tells every Surface. */
  async function post(order: OrderView, message: Omit<ConversationMessage, "id" | "at">): Promise<OrderView> {
    const at = now();
    const posted: ConversationMessage = { id: String(order.conversation.length + 1), at, ...message };
    const updated = save({ ...order, conversation: [...order.conversation, posted] });
    await emit({ type: "MessagePosted", at, order: updated, message: posted });
    return updated;
  }

  const holdout = createVerifying({
    ports,
    current: (orderId) => orders.get(orderId)!,
    save,
    emit,
    now,
    post,
    startRun: startOrderRun,
    reconcile: () => reconcile(),
    openInboxItem,
    closeInboxItem,
    abandon: (order, from) => abandon(order, from),
    reachedMergeGate: (orderId) => mergeGate.prepare(orderId),
  });

  const mergeGate = createMergeGate({
    ports,
    current: (orderId) => orders.get(orderId)!,
    orders: () => [...orders.values()],
    inbox: () => [...inbox.values()],
    save,
    emit,
    now,
    post,
    openInboxItem,
    closeInboxItem,
    reconcile: () => reconcile(),
    later: (delayMs, task) => {
      ports.clock.setTimer(delayMs, () => serially(task));
    },
    ticketFeedback: (order, comment) => budget.startWhenAllowed(order, () => startFeedbackTicketing(order, comment)),
    regrill: (order, comment) =>
      budget.startWhenAllowed(order, () => startGrilling(order, grillingPrompt(order, { comment, spec: order.spec! }))),
    repoFreed: (targetRepo) => repoQueue.release(targetRepo),
  });

  /** New Orders wait in Intake while their Target Repo has as many open Orders as the Settings allow. */
  const repoQueue = createRepoQueue({
    orders: () => [...orders.values()],
    limit: () => budget.settings().maxOpenOrdersPerRepo,
    now,
    save,
    post,
    start: (order) => admit(order),
  });

  /** Starts a new Order: Onboarding first if its repo needs it, else grilling. */
  async function admit(order: OrderView): Promise<void> {
    if (!(await onboarding.admit(order))) await budget.startWhenAllowed(order, () => startGrilling(order, grillingPrompt(order)));
  }

  /** The owner rejected the merge Gate back to Building: a PM Run cuts their comment into more Tickets. */
  async function startFeedbackTicketing(order: OrderView, comment: string): Promise<void> {
    const ticketing = save({ ...orders.get(order.id)!, phase: "Ticketing" });
    await emit({ type: "OrderPhaseChanged", at: now(), order: ticketing });
    const started = await startPmRun(ticketing, "tickets", feedbackTicketingPrompt(ticketing, comment));
    if (started) await emit({ type: "RunStarted", at: now(), order: started, runId: started.runs.at(-1)!.id });
  }

  /** Starts a Run that works for the whole Order rather than one Ticket, e.g. the Verifier's. */
  async function startOrderRun(
    order: OrderView,
    request: Pick<RunRequest, "prompt" | "baseBranch"> & { readonly role: ModelRole },
  ): Promise<string | undefined> {
    let runId: string;
    try {
      ({ runId } = await ports.agentRunner.startRun(
        {
          ...request,
          orderId: order.id,
          targetRepo: order.targetRepo,
          ...budget.runLimits(request.role),
        },
        (event) => serially(() => onRunEvent(event)),
      ));
    } catch (error) {
      console.error(`Foreman could not start a ${request.role} Run`, error);
      return undefined;
    }
    runOrders.set(runId, order.id);
    const current = orders.get(order.id)!;
    const started = save({ ...current, runs: [...current.runs, { id: runId, role: request.role, status: "Running" }] });
    await emit({ type: "RunStarted", at: now(), order: started, runId });
    return runId;
  }

  async function onRunEvent(event: RunEvent): Promise<void> {
    const orderId = runOrders.get(event.runId);
    const order = orderId === undefined ? undefined : orders.get(orderId);
    const run = order?.runs.find((candidate) => candidate.id === event.runId);
    // A stopped Run's late words, or an unknown Run's, change nothing.
    if (!order || run?.status !== "Running") return;

    switch (event.type) {
      case "RunAsked": {
        if (run.ticketId !== undefined) {
          await askOwner(order, run, run.ticketId, event);
          return;
        }
        // Holdout Scenarios written early are kept all the same, and never said.
        const { order: asking, rest: preamble } = await holdout.keepScenarios(order, event.preamble ?? "");
        const rounds = asking.conversation.filter((message) => message.round).length;
        await post(withRun({ ...asking, awaitingAnswer: true }, run.id, { status: "WaitingOnOwner" }), {
          author: "PM",
          text: preamble,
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
        if (run.ticketId !== undefined) {
          await finishTicketRun(order, run.id, run.ticketId, event, summary);
          return;
        }
        let finished = save(
          withRun(order, run.id, {
            status: "Finished",
            ...(event.branch !== undefined && { branch: event.branch }),
            ...(event.commits !== undefined && { commits: [...event.commits] }),
          }),
        );
        if (holdout.verifies(finished, run.id)) {
          await emit({ type: "RunFinished", at: now(), order: finished, runId: run.id });
          await holdout.finishRound(order.id, run.id, summary);
          return;
        }
        if (onboarding.owns(run.id)) {
          await emit({ type: "RunFinished", at: now(), order: finished, runId: run.id });
          await onboarding.runFinished(finished, event);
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
        let said = summary;
        if (pmSteps.get(run.id) === "grilling") ({ order: finished, rest: said } = await holdout.keepScenarios(finished, summary));
        if (said !== "") finished = await post(finished, { author: "PM", text: said });
        await emit({ type: "RunFinished", at: now(), order: finished, runId: run.id });
        if (pmSteps.get(run.id) === "grilling") await budget.startWhenAllowed(finished, () => startSpec(finished));
        return;
      }
      case "RunFailed":
        await failRun(run.id, event.reason);
        return;
      case "RunCostUpdated":
        watchdog.touch(run.id);
        await budget.onRunCost(order, run, event.cost);
        return;
      case "RunProposedBrainChange":
        watchdog.touch(run.id);
        await brainChanges.propose(order, run, event.proposal);
        return;
      case "RunProgressed": {
        watchdog.touch(run.id);
        const progressed = save(withRun(order, run.id, withActivity(run, event.activity, now())));
        await emit({ type: "RunProgressed", at: now(), order: progressed, runId: run.id });
        return;
      }
    }
  }

  /** A working Run said nothing for too long: it is stopped and fails, which counts as a failed attempt. */
  async function stallRun(runId: string): Promise<void> {
    const order = orders.get(runOrders.get(runId) ?? "");
    if (order?.runs.find((run) => run.id === runId)?.status !== "Running") return;
    try {
      await ports.agentRunner.stopRun(runId);
    } catch (error) {
      console.error(`Foreman could not stop the stalled Run ${runId}`, error);
    }
    await failRun(runId, STALLED_REASON);
  }

  /**
   * A Ticket Run finished: its branch lands on the Order's Integration Branch,
   * and then its Ticket is done. If the branch can't land, the Run fails instead.
   */
  async function finishTicketRun(
    order: OrderView,
    runId: string,
    ticketId: string,
    event: Extract<RunEvent, { type: "RunFinished" }>,
    summary: string,
  ): Promise<void> {
    const work = {
      ...(event.branch !== undefined && { branch: event.branch }),
      ...(event.commits !== undefined && { commits: [...event.commits] }),
    };
    const ticket = order.tickets.find((candidate) => candidate.id === ticketId)!;
    const landing = await landTicketRun(ports.repo, order, ticket, event.branch);
    if (!landing.landed) {
      save(withRun(orders.get(order.id)!, runId, work));
      await failRun(runId, landing.reason);
      return;
    }
    const finished = save(withRun(orders.get(order.id)!, runId, { status: "Finished", ...work }));
    await emit({ type: "RunFinished", at: now(), order: finished, runId });
    await completeTicket(finished, ticketId, summary, landing.commits);
  }

  /**
   * Marks a Run failed and tells the owner in the Order's conversation. A
   * failed Ticket Run (including one whose branch couldn't land) is retried
   * after a backoff, up to MAX_ATTEMPTS attempts; then the Ticket fails, is
   * labelled ready-for-human and goes to the Inbox.
   */
  async function failRun(runId: string, reason: string): Promise<void> {
    const order = orders.get(runOrders.get(runId) ?? "");
    if (!order) return;
    const failed = save(withRun({ ...order, awaitingAnswer: false }, runId, { status: "Failed", failure: reason }));
    await emit({ type: "RunFailed", at: now(), order: failed, runId, reason });
    const run = failed.runs.find((candidate) => candidate.id === runId)!;
    const ticket = failed.tickets.find((candidate) => candidate.id === run.ticketId);
    if (!ticket) {
      await post(failed, { author: "Factory", text: `The ${roleOf(failed, runId)} Run failed: ${reason}` });
      return;
    }
    const failures = (ticket.failures ?? 0) + 1;
    if (failures < MAX_ATTEMPTS) {
      const backoff = retryBackoffMs(failures);
      const posted = await post(failed, { author: "Factory", text: failureMessage(run, reason, ticket, backoff) });
      const retryAt = new Date(ports.clock.now().getTime() + backoff).toISOString();
      await changeTicket(posted, ticket.id, { state: "Retrying", failures, retryAt });
      ports.clock.setTimer(backoff, () => serially(() => retryTicket(order.id, ticket.id)));
    } else {
      const posted = await post(failed, { author: "Factory", text: failureMessage(run, reason, ticket) });
      await handOver(await changeTicket(posted, ticket.id, { state: "Failed", failures }), ticket.id);
    }
    await reconcile();
  }

  /** A Retrying Ticket's backoff is over: it is Ready again, for the reconcile loop to dispatch its next attempt. */
  async function retryTicket(orderId: string, ticketId: string): Promise<void> {
    const order = orders.get(orderId);
    const ticket = order?.tickets.find((candidate) => candidate.id === ticketId);
    // An Order abandoned meanwhile stopped the Ticket.
    if (!order || ticket?.state !== "Retrying") return;
    const { retryAt: _, ...rest } = ticket;
    await changeTicket(
      { ...order, tickets: order.tickets.map((candidate) => (candidate.id === ticketId ? rest : candidate)) },
      ticketId,
      { state: "Ready" },
    );
    await reconcile();
  }

  /** Every attempt failed: the Ticket is handed to the owner as ready-for-human, with an Inbox item to retry it. */
  async function handOver(order: OrderView, ticketId: string): Promise<void> {
    const ticket = order.tickets.find((candidate) => candidate.id === ticketId)!;
    const attempts = failedAttempts(order.runs, ticketId);
    try {
      await ports.tracker.removeLabels(ticketId, [READY_FOR_AGENT]);
      await ports.tracker.addLabels(ticketId, [READY_FOR_HUMAN]);
      await ports.tracker.comment(ticketId, gaveUpComment(attempts));
    } catch (error) {
      console.error(`Foreman could not mark Ticket ${ticketId} ready-for-human`, error);
    }
    await openInboxItem({ kind: "FailedTicket", title: failedTicketTitle(ticket), orderId: order.id, ticketId, attempts });
  }

  /**
   * A Ticket's Run is stuck and asks the owner: the Ticket is marked
   * needs-info and the Question goes to the Inbox. The Run waits in its
   * session; the Order's other Tickets keep going.
   */
  async function askOwner(order: OrderView, run: RunView, ticketId: string, asked: Extract<RunEvent, { type: "RunAsked" }>): Promise<void> {
    const ticket = order.tickets.find((candidate) => candidate.id === ticketId)!;
    const question = {
      ...(asked.preamble !== undefined && asked.preamble.trim() !== "" && { preamble: asked.preamble }),
      questions: asked.questions.map(({ question, recommendedAnswer }) => ({
        question,
        ...(recommendedAnswer !== undefined && { recommendedAnswer }),
      })),
    };
    try {
      await ports.tracker.addLabels(ticketId, [NEEDS_INFO]);
      await ports.tracker.comment(ticketId, questionComment(question));
    } catch (error) {
      console.error(`Foreman could not mark Ticket ${ticketId} needs-info`, error);
    }
    const waiting = save(withRun(order, run.id, { status: "WaitingOnOwner" }));
    await changeTicket(waiting, ticketId, { state: "NeedsInfo" });
    await openInboxItem({
      kind: "Question",
      title: questionTitle(run.role, ticket),
      orderId: order.id,
      ticketId,
      runId: run.id,
      ...question,
    });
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
    const current = orders.get(order.id)!;
    // A rejected merge Gate cuts more Tickets; the ones already built stay.
    const more = current.tickets.length > 0;
    const building = save({ ...current, phase: "Building", tickets: [...current.tickets, ...tickets] });
    await emit({ type: "OrderPhaseChanged", at: now(), order: building });
    await post(building, {
      author: "Factory",
      text: more ? `Cut ${tickets.length} more Tickets from your comment.` : `Cut ${tickets.length} Tickets from the spec.`,
    });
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
  async function completeTicket(
    order: OrderView,
    ticketId: string,
    summary: string,
    commits: readonly CommitSummary[],
  ): Promise<void> {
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
    const done = await changeTicket(order, ticketId, { state: "Done", commits });
    if (done.tickets.every((ticket) => ticket.state === "Done")) {
      const verifying = save({ ...done, phase: "Verifying" });
      await emit({ type: "OrderPhaseChanged", at: now(), order: verifying });
      await post(verifying, { author: "Factory", text: `All ${done.tickets.length} Tickets are done.` });
      await budget.startWhenAllowed(orders.get(order.id)!, () => holdout.startRound(order.id));
    }
    await reconcile();
  }

  /**
   * Ticket Runs working now, across every Order. A Run waiting on the owner's
   * answer isn't working (its agent session is saved, not running), so it
   * leaves its place to the next Frontier Ticket. An answered Run resumes at
   * once, even if that briefly puts one more Run over the limit.
   */
  function activeTicketRuns(): number {
    let active = 0;
    for (const order of orders.values()) {
      active += order.runs.filter((run) => run.ticketId !== undefined && run.status === "Running").length;
    }
    return active;
  }

  /**
   * The reconcile loop: brings every building Order's Tickets up to date with
   * the tracker's Frontier and dispatches Ready Tickets, oldest Order first,
   * while fewer than the maximum Ticket Runs are working. A Ticket only ever
   * leaves Ready by being dispatched, so it gets exactly one Implementer Run.
   * An Order left with nothing to do but wait on the owner's answers pauses.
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
      // While a cap holds the Order's new Runs, its Tickets stay Ready.
      const ready = budget.mayStartRuns(id) ? orders.get(id)!.tickets.filter((candidate) => candidate.state === "Ready") : [];
      for (const ticket of ready) {
        if (activeTicketRuns() >= budget.settings().maxConcurrentRuns) break;
        const published = frontier.find((candidate) => candidate.id === ticket.id);
        // Without an Integration Branch no Ticket of the Order can start.
        if (published && !(await dispatch(orders.get(id)!, ticket, published))) break;
      }
      if (waitsOnlyOnQuestions(orders.get(id)!)) {
        const paused = save({ ...orders.get(id)!, phase: "Paused" });
        await emit({ type: "OrderPhaseChanged", at: now(), order: paused });
        await post(paused, {
          author: "Factory",
          text: "Paused: every remaining Ticket waits on your answer to a Question in the Inbox.",
        });
      }
    }
  }

  /**
   * Starts the Ticket's one Implementer Run, on a branch cut from the Order's
   * Integration Branch. If it can't start, the Ticket stays Ready for the next
   * reconcile. Returns false if the Order has no Integration Branch and can't get one.
   */
  async function dispatch(order: OrderView, ticket: TicketView, published: Ticket): Promise<boolean> {
    const baseBranch = await ensureIntegrationBranch(order);
    if (baseBranch === undefined) return false;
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
          baseBranch,
          ...budget.runLimits("implementer"),
        },
        (event) => serially(() => onRunEvent(event)),
      ));
    } catch (error) {
      console.error(`Foreman could not start a Run for Ticket ${ticket.id}`, error);
      return true;
    }
    runOrders.set(runId, order.id);
    const current = orders.get(order.id)!;
    const attempt = current.runs.filter((run) => run.ticketId === ticket.id).length + 1;
    const started = save({
      ...current,
      runs: [...current.runs, { id: runId, role, ticketId: ticket.id, status: "Running", attempt }],
    });
    await emit({ type: "RunStarted", at: now(), order: started, runId });
    await changeTicket(started, ticket.id, { state: "Running", runId });
    return true;
  }

  /** The Order's Integration Branch, created before its first Ticket Run. Undefined if it can't be created. */
  async function ensureIntegrationBranch(order: OrderView): Promise<string | undefined> {
    if (order.integrationBranch !== undefined) return order.integrationBranch;
    const branch = integrationBranchOf(order.id);
    try {
      await ports.repo.createBranch(order.targetRepo, branch);
    } catch (error) {
      await post(order, { author: "Factory", text: `Couldn't create the Integration Branch: ${errorText(error)}` });
      return undefined;
    }
    save({ ...orders.get(order.id)!, integrationBranch: branch });
    return branch;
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
    if (!(await repoQueue.waits(order))) await admit(order);
    return { ok: true, orderId: order.id };
  }

  async function answer(command: Answer): Promise<CommandResult> {
    if (typeof command.text !== "string" || command.text.trim() === "") {
      return { ok: false, error: "An answer needs some text." };
    }
    if (!isSurface(command.from)) return { ok: false, error: "An answer must say which Surface it came from." };
    const order = typeof command.orderId === "string" ? orders.get(command.orderId) : undefined;
    if (!order) return { ok: false, error: "There is no such Order." };
    const text = command.text.trim();
    const waiting = order.runs.find((run) => run.status === "WaitingOnOwner" && run.ticketId === undefined);
    if (!order.awaitingAnswer || !waiting) {
      const questions = [...inbox.values()].filter(
        (item): item is QuestionItem => item.kind === "Question" && item.orderId === order.id,
      );
      if (questions.length === 1) return resumeAfterQuestion(questions[0]!, text, command.from);
      if (questions.length > 1) {
        return { ok: false, error: `${questions.length} Questions are open in this Order. Answer each one from its Inbox item.` };
      }
      return { ok: false, error: "The Order is not waiting for an answer right now." };
    }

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
    const { hold: _hold, queued: _queued, ...unpaused } = order;
    const abandoned = save({
      ...unpaused,
      phase: "Abandoned",
      awaitingAnswer: false,
      runs: order.runs.map((run) => (active.includes(run) ? { ...run, status: "Stopped" } : run)),
      tickets: order.tickets.map((ticket) =>
        ticket.state === "Running" || ticket.state === "NeedsInfo" || ticket.state === "Retrying"
          ? { ...ticket, state: "Stopped" }
          : ticket,
      ),
    });
    await emit({ type: "OrderPhaseChanged", at: now(), order: abandoned });
    await brainChanges.closeDossierOf(abandoned, "Abandoned");
    for (const item of [...inbox.values()].filter((candidate) => candidate.orderId === order.id)) {
      await closeInboxItem(item, { outcome: "Withdrawn", from });
    }
    await post(abandoned, { author: "Factory", text: "Order abandoned.", from });
    await mergeGate.abandoned(abandoned, from);
    await onboarding.abandoned(abandoned);
    await repoQueue.release(abandoned.targetRepo);
  }

  async function resolveInboxItem(command: ResolveInboxItem): Promise<CommandResult<ResolveInboxItem>> {
    if (!isSurface(command.from)) return { ok: false, error: "A decision must say which Surface it came from." };
    if (command.decision !== "approve" && command.decision !== "reject") {
      return { ok: false, error: "The decision must be approve or reject." };
    }
    const item = typeof command.itemId === "string" ? inbox.get(command.itemId) : undefined;
    if (!item) return { ok: false, error: "That Inbox item is already resolved, or there is no such item." };
    if (item.kind === "VerifyingEscalation") return holdout.resolveEscalation(item, command);
    if (item.kind === "MergeGate") return mergeGate.resolve(item, command);
    if (item.kind === "Question") return { ok: false, error: "A Question needs an answer, not a decision." };
    // A Brain change's rejection may come without a comment.
    if (item.kind === "BrainChange") return resolveBrainChange(item, command);
    const comment = typeof command.comment === "string" ? command.comment.trim() : "";
    if (item.kind === "FailedTicket") return resolveFailedTicket(item, command.decision, comment, command.from);
    if (command.decision === "reject" && comment === "" && rejectionNeedsComment(item.kind)) {
      return { ok: false, error: "Rejecting needs a comment saying what to change." };
    }
    if (item.kind === "OrderCap" || item.kind === "MonthlyCeiling") {
      await budget.resolve(item, command.decision, command.from);
      return { ok: true, ...(item.orderId !== undefined && { orderId: item.orderId }) };
    }
    const order = orders.get(item.orderId)!;
    if (item.kind === "Onboarding") {
      const { error } = await onboarding.resolve(item, { approve: command.decision === "approve", from: command.from, comment });
      return error === undefined ? { ok: true, orderId: order.id } : { ok: false, error };
    }

    if (command.decision === "approve") {
      const approval = await closeInboxItem(item, { outcome: "Approved", from: command.from });
      await writeDossier(orders.get(order.id)!, item.spec, approval);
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

  /**
   * The owner decides about a Ticket that failed every attempt. Approve: it
   * is ready-for-agent again and gets a fresh round of attempts. Reject: the
   * owner takes it over; it stays Failed and ready-for-human, with their
   * comment, if any, on the Ticket.
   */
  async function resolveFailedTicket(
    item: FailedTicketItem,
    decision: InboxDecision,
    comment: string,
    from: Surface,
  ): Promise<CommandResult> {
    if (decision === "reject") {
      await closeInboxItem(item, { outcome: "Rejected", from, ...(comment !== "" && { comment }) });
      if (comment !== "") {
        try {
          await ports.tracker.comment(item.ticketId, `**The owner took this Ticket over:**\n\n${comment}`);
        } catch (error) {
          console.error(`Foreman could not comment on Ticket ${item.ticketId}`, error);
        }
      }
      return { ok: true, orderId: item.orderId };
    }
    await closeInboxItem(item, { outcome: "Approved", from });
    try {
      await ports.tracker.removeLabels(item.ticketId, [READY_FOR_HUMAN]);
      await ports.tracker.addLabels(item.ticketId, [READY_FOR_AGENT]);
    } catch (error) {
      console.error(`Foreman could not mark Ticket ${item.ticketId} ready-for-agent again`, error);
    }
    await changeTicket(orders.get(item.orderId)!, item.ticketId, { state: "Ready", failures: 0 });
    await reconcile();
    return { ok: true, orderId: item.orderId };
  }

  async function answerQuestion(command: AnswerQuestion): Promise<CommandResult> {
    if (typeof command.text !== "string" || command.text.trim() === "") {
      return { ok: false, error: "An answer needs some text." };
    }
    if (!isSurface(command.from)) return { ok: false, error: "An answer must say which Surface it came from." };
    const item = typeof command.itemId === "string" ? inbox.get(command.itemId) : undefined;
    if (item?.kind !== "Question") {
      return { ok: false, error: "That Question is already answered, or there is no such Question." };
    }
    return resumeAfterQuestion(item, command.text.trim(), command.from);
  }

  /** The owner answered a Question: the Ticket loses needs-info and its Run resumes in the same session. */
  async function resumeAfterQuestion(item: QuestionItem, text: string, from: Surface): Promise<CommandResult> {
    await closeInboxItem(item, { outcome: "Answered", from, comment: text });
    try {
      await ports.tracker.removeLabels(item.ticketId, [NEEDS_INFO]);
      await ports.tracker.comment(item.ticketId, answerComment(text, from));
    } catch (error) {
      console.error(`Foreman could not take needs-info off Ticket ${item.ticketId}`, error);
    }
    let order = orders.get(item.orderId)!;
    if (order.phase === "Paused") {
      order = save({ ...order, phase: "Building" });
      await emit({ type: "OrderPhaseChanged", at: now(), order });
    }
    await changeTicket(withRun(order, item.runId, { status: "Running" }), item.ticketId, { state: "Running" });
    try {
      await ports.agentRunner.resumeRun(item.runId, text);
    } catch (error) {
      await failRun(item.runId, `Could not resume the Run: ${errorText(error)}`);
    }
    return { ok: true, orderId: order.id };
  }

  /** Approving a Brain change commits it; rejecting it writes nothing. The item stays open if the Brain can't be written. */
  async function resolveBrainChange(item: BrainChangeItem, command: ResolveInboxItem): Promise<CommandResult> {
    const comment = typeof command.comment === "string" ? command.comment.trim() : "";
    if (command.decision === "approve") {
      try {
        await brainChanges.commitApproved(item, { at: now(), from: command.from });
      } catch (error) {
        return { ok: false, error: `Couldn't write the change to the Brain: ${errorText(error)}` };
      }
      await closeInboxItem(item, { outcome: "Approved", from: command.from });
    } else {
      await closeInboxItem(item, { outcome: "Rejected", from: command.from, ...(comment !== "" && { comment }) });
    }
    return { ok: true, orderId: item.orderId };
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
          case "AnswerQuestion":
            return answerQuestion(command as AnswerQuestion);
          case "SetOrderCap":
            if (!isSurface((command as SetOrderCap).from)) return { ok: false, error: "A cap must say which Surface it came from." };
            return budget.setOrderCap(command as SetOrderCap);
          case "UpdateSettings":
            if (!isSurface((command as UpdateSettings).from)) {
              return { ok: false, error: "Settings must say which Surface they came from." };
            }
            return budget.updateSettings(command as UpdateSettings).then(async (result) => {
              // A higher open-Order limit lets waiting Orders start.
              if (result.ok) await repoQueue.releaseAll();
              return result;
            });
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
    search,
    costs() {
      return budget.report();
    },
    settings() {
      return budget.settings();
    },
  };
}
