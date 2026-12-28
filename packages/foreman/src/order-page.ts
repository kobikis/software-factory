import { runRepo } from "./costs.ts";
import { diffCheckFailed, diffCheckText } from "./diff-check.ts";
import type { NewRunsStatus } from "./factory-summary.ts";
import { foundBeforeTestsText } from "./finish-check-hook.ts";
import { choiceText, isAnswerItem, type InboxItem } from "./inbox.ts";
import { orderInboxItems } from "./inbox-view.ts";
import { ORDER_PHASE_LABELS } from "./order-summary.ts";
import { ORIGIN_NAMES, type OrderPhase, type OrderView, type RunView, type TicketView } from "./orders.ts";
import { CHANGELOG_ROLE, ONBOARDING_ROLE, PM_ROLE, RETRO_ROLE, VERIFIER_ROLE } from "./phase-roles.ts";
import type { Cost, FinishCheck, McpCallOutcome } from "./ports/agent-runner.ts";
import { readinessHold, readinessNote } from "./readiness-view.ts";
import { orderRepoGates, waitsForText } from "./repo-gates.ts";
import { clockTime } from "./text.ts";
import { ticketName } from "./ticket-ids.ts";

/**
 * One Order at a glance, as a Surface shows it on the Order's own page: where
 * it came from, its phases as steps, what it waits on, and its Runs and their
 * logs in words. Plain values only, so browser code can import them from
 * `@software-factory/foreman/client`.
 */

/** "UI", "Slack" or "Assistant"; undefined for an Order saved before its origin was kept. */
export function orderOrigin(order: Pick<OrderView, "startedFrom">): string | undefined {
  return order.startedFrom === undefined ? undefined : ORIGIN_NAMES[order.startedFrom];
}

/** done: behind the Order. current: where it is. waiting: still ahead. skipped: an abandoned Order never finished it. */
export type PhaseStepState = "done" | "current" | "waiting" | "skipped";

export interface PhaseStep {
  readonly label: string;
  readonly state: PhaseStepState;
  /** On the current step: what holds the Order there, e.g. "On hold at its cap" or "Coding Hours until 19:00". */
  readonly note?: string;
}

/** A step: the phase it is named for (ORDER_PHASE_LABELS names it), or the end. */
type Step = "Intake" | "Onboarding" | "Grilling" | "SpecGate" | "Building" | "Verifying" | "MergeGate" | "Done";

const STEP_OF_PHASE: Readonly<Record<Exclude<OrderPhase, "Abandoned">, Step>> = {
  Intake: "Intake",
  Onboarding: "Onboarding",
  Grilling: "Grilling",
  SpecGate: "SpecGate",
  Ticketing: "Building",
  Building: "Building",
  Paused: "Building",
  Verifying: "Verifying",
  MergeGate: "MergeGate",
  Retro: "Done",
  Closed: "Done",
};

const stepLabel = (step: Step): string => (step === "Done" ? "Done" : ORDER_PHASE_LABELS[step]);

/**
 * The Order's phases as steps, for its page's stepper: Intake, Onboarding
 * (only when the Order onboarded its repo), Grilling, Spec Gate, Building,
 * Verifying, Merge Gate, then Done or Abandoned. Ticketing and a pause for
 * answers count as Building, the Retro as Done. The current step says what
 * holds the Order: its own hold, its queue, its Readiness checks, or what holds every new Run
 * (`newRuns`, from `newRunsStatus`: a drain, Coding Hours, a plan limit, the monthly ceiling).
 */
export function orderPhaseSteps(order: OrderView, newRuns?: NewRunsStatus): PhaseStep[] {
  const onboarded = order.phase === "Onboarding" || order.runs.some((run) => run.role === ONBOARDING_ROLE && run.ticketId === undefined);
  const steps: Step[] = ["Intake", ...(onboarded ? (["Onboarding"] as const) : []), "Grilling", "SpecGate", "Building", "Verifying", "MergeGate", "Done"];
  if (order.phase === "Abandoned") {
    const reached = steps.indexOf(furthestStep(order));
    return [
      ...steps.slice(0, -1).map((step, index): PhaseStep => ({ label: stepLabel(step), state: index < reached ? "done" : "skipped" })),
      { label: ORDER_PHASE_LABELS.Abandoned, state: "current" },
    ];
  }
  const current = steps.indexOf(STEP_OF_PHASE[order.phase]);
  return steps.map((step, index): PhaseStep => {
    const label = stepLabel(step);
    if (order.phase === "Closed" || index < current) return { label, state: "done" };
    if (index > current) return { label, state: "waiting" };
    const note = holdNote(order, newRuns);
    return note === undefined ? { label, state: "current" } : { label, state: "current", note };
  });
}

/** How far an abandoned Order got, from what it left behind. */
function furthestStep(order: OrderView): Step {
  if (order.mergeGate || order.mergeGates?.some((gate) => gate.mergeGate !== undefined || gate.state === "merged")) return "MergeGate";
  if (order.runs.some((run) => run.role === VERIFIER_ROLE)) return "Verifying";
  if (order.tickets.length > 0) return "Building";
  if (order.spec) return "SpecGate";
  if (order.runs.some((run) => run.role !== ONBOARDING_ROLE) || order.conversation.some((message) => message.round)) return "Grilling";
  if (order.runs.length > 0) return "Onboarding";
  return "Intake";
}

/** What keeps the Order from going on, in a few words, as its phase stepper says it (and Order status's Next). */
export function holdNote(order: OrderView, newRuns: NewRunsStatus | undefined): string | undefined {
  if (order.phase === "Retro") return "Retro";
  // The factory restarts when idle: every Order says so first, whatever else holds it.
  if (newRuns?.state === "Draining") return newRuns.text;
  if (order.hold?.reason === "OrderCap") return "On hold at its cap";
  if (order.hold?.reason === "PlanLimit") return "On hold: plan limit";
  if (order.hold?.reason === "ClaudeAccount") return "On hold: Claude account";
  if (order.queued) return "Queued behind the repo's other Orders";
  if (order.phase === "Paused") return "Paused for your answers";
  const readiness = order.phase === "Building" ? readinessHold(order) : undefined;
  if (readiness !== undefined) return `Waits for ${readiness}`;
  if (newRuns && newRuns.state !== "Open") return newRuns.text;
  return undefined;
}

/** One Run as the Order's Run list shows it. */
export interface RunSummary {
  readonly run: RunView;
  /**
   * "Ticket #3 · backend", "Ticket #3 · frontend review", "Ticket #3 · security Lens" (on a multi-repo Order
   * "Ticket owner/name#3 · backend"), or the phase's Run: "PM Run 2", "Onboarding", "Verifier", "Retro".
   */
  readonly name: string;
  /** A Ticket Run's attempt: "attempt 2", or "attempt 2, pass 2" for a later pass after its Reviewers' findings. */
  readonly attempt?: string;
  /** "Working", "Waiting on you", "Finished", "Failed", "Interrupted", "Sandbox failed to start" or "Stopped". */
  readonly status: string;
  /** From its start to now while it works, else to its last activity. */
  readonly durationMs?: number;
}

const RUN_STATUS_TEXT: Readonly<Record<RunView["status"], string>> = {
  Running: "Working",
  WaitingOnOwner: "Waiting on you",
  Finished: "Finished",
  Failed: "Failed",
  Interrupted: "Interrupted",
  SandboxFailed: "Sandbox failed to start",
  Stopped: "Stopped",
};

const PHASE_RUN_NAMES: Readonly<Record<string, string>> = {
  [PM_ROLE]: "PM",
  [ONBOARDING_ROLE]: "Onboarding",
  [VERIFIER_ROLE]: "Verifier",
  [RETRO_ROLE]: "Retro",
  [CHANGELOG_ROLE]: "Changelog",
};

/** Every Run the Order started, newest first. */
export function orderRuns(order: Pick<OrderView, "runs" | "targetRepo" | "targetRepos">, now: Date): RunSummary[] {
  return order.runs
    .map((run, index): RunSummary => {
      const earlier = order.runs.slice(0, index);
      const durationMs = runDuration(run, now);
      const attempt = run.ticketId === undefined ? undefined : attemptText(run, earlier);
      return {
        run,
        name: runName(order, run, earlier),
        ...(attempt !== undefined && { attempt }),
        status: RUN_STATUS_TEXT[run.status],
        ...(durationMs !== undefined && { durationMs }),
      };
    })
    .toReversed();
}

function runName(order: Pick<OrderView, "runs" | "targetRepo" | "targetRepos">, run: RunView, earlier: readonly RunView[]): string {
  const all = order.runs;
  if (run.ticketId !== undefined) return `Ticket ${ticketName(order, run.ticketId)} · ${run.role}${run.lens ? " Lens" : run.reviewer ? " review" : ""}`;
  const name = PHASE_RUN_NAMES[run.role] ?? run.role;
  const sameRole = (candidate: RunView) => candidate.ticketId === undefined && candidate.role === run.role;
  if (all.filter(sameRole).length === 1) return name;
  return `${name} Run ${earlier.filter(sameRole).length + 1}`;
}

function attemptText(run: RunView, earlier: readonly RunView[]): string {
  const attempt = run.attempt ?? 1;
  if (run.reviewer || run.status === "SandboxFailed") return `attempt ${attempt}`;
  const pass =
    earlier.filter(
      (candidate) =>
        candidate.ticketId === run.ticketId && !candidate.reviewer && candidate.status !== "SandboxFailed" && (candidate.attempt ?? 1) === attempt,
    ).length + 1;
  return pass === 1 ? `attempt ${attempt}` : `attempt ${attempt}, pass ${pass}`;
}

function runDuration(run: RunView, now: Date): number | undefined {
  if (run.startedAt === undefined) return undefined;
  const end = run.status === "Running" ? now.getTime() : run.lastActivityAt === undefined ? undefined : Date.parse(run.lastActivityAt);
  return end === undefined ? undefined : Math.max(0, end - Date.parse(run.startedAt));
}

/** "45s", "6m", "1h 5m". */
export function durationText(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** A Ticket's attempts so far, and how often a Run of it failed to start its sandbox (which isn't an attempt). */
export function ticketAttempts(order: Pick<OrderView, "runs">, ticketId: string): { readonly attempts: number; readonly sandboxRetries: number } {
  const runs = order.runs.filter((run) => run.ticketId === ticketId);
  return {
    attempts: Math.max(0, ...runs.map((run) => run.attempt ?? 1)),
    sandboxRetries: runs.filter((run) => run.status === "SandboxFailed").length,
  };
}

/** An MCP call as a Run's log and Run page show it: the tool, its shortened arguments, and what came of it unless it was answered. */
export function mcpCallText(call: Pick<McpCallOutcome, "tool" | "args" | "outcome" | "reason">): string {
  const ending =
    call.outcome === "called" ? (call.reason === undefined ? "" : ` (${call.reason})`) : ` (${call.outcome}${call.reason === undefined ? "" : `: ${call.reason}`})`;
  return `${call.tool} ${call.args}${ending}`;
}

/**
 * One line of a Run's log. `kind` is a short label (a tool's name, "Says",
 * "Check", "Supervisor", …); `tone` how to colour it, never the only cue.
 */
export interface RunLogEntry {
  /** ISO-8601; none for a closing note the Run gave no time for. */
  readonly at?: string;
  readonly kind: string;
  readonly text: string;
  readonly tone: "text" | "tool" | "done" | "failed" | "warning" | "muted";
  /** Set when `text` is the agent's own words, to show as Markdown; tool calls, checks and the factory's notes stay as they are. */
  readonly markdown?: true;
}

const INTERVENTION_TEXT = { steer: "Steered", stop: "Stopped", ask: "Asked the owner" } as const;

/**
 * A Run's log, oldest first: the agent's activity (its words, its tool calls
 * and its finish checks) and the Supervisor's interventions in time order,
 * then its Diff check, if it had one, and why it stopped, when it did: a
 * sandbox that failed to start or an interruption (a plan limit, a
 * restart), neither a failed attempt; a failure; a Reviewer's verdict; the
 * Supervisor giving up on it.
 */
export function runLog(run: RunView): RunLogEntry[] {
  const timed: RunLogEntry[] = [
    ...(run.activity ?? []).map((entry): RunLogEntry => {
      switch (entry.kind) {
        case "text":
          return { at: entry.at, kind: "Says", text: entry.text, tone: "text", markdown: true };
        case "toolCall":
          return { at: entry.at, kind: entry.name, text: entry.args, tone: "tool" };
        case "finishCheck":
          return { at: entry.at, kind: "Check", text: finishCheckText(entry.check), tone: FINISH_CHECK_TONES[entry.check.outcome] };
        case "mcpCall":
          return { at: entry.at, kind: `MCP ${entry.connection}`, text: mcpCallText(entry), tone: entry.outcome === "called" ? "tool" : "warning" };
      }
    }),
    ...(run.supervision?.interventions ?? []).map(
      (intervention): RunLogEntry => ({
        at: intervention.at,
        kind: "Supervisor",
        text: `Supervisor: ${INTERVENTION_TEXT[intervention.action]}. ${intervention.reason}`,
        tone: "warning",
      }),
    ),
  ].toSorted((a, b) => a.at!.localeCompare(b.at!));
  const at = run.lastActivityAt === undefined ? {} : { at: run.lastActivityAt };
  const closing: RunLogEntry[] = [];
  if (run.supervision?.off) closing.push({ kind: "Supervisor", text: `Supervisor: ${run.supervision.off}`, tone: "muted" });
  if (run.diffCheck) {
    const tone = diffCheckFailed(run.diffCheck) ? "failed" : run.diffCheck.findings.length > 0 ? "warning" : "done";
    closing.push({ ...at, kind: "Diff check", text: diffCheckText(run.diffCheck).split("\n")[0]!, tone });
  }
  if (run.failure !== undefined && run.status === "SandboxFailed") {
    closing.push({ ...at, kind: "Sandbox", text: `Sandbox failed to start, not a failed attempt: ${run.failure}`, tone: "warning" });
  } else if (run.failure !== undefined && run.status === "Interrupted") {
    closing.push({ ...at, kind: "Paused", text: `Interrupted, not a failed attempt: ${run.failure}`, tone: "warning" });
  } else if (run.failure !== undefined) {
    closing.push({ ...at, kind: "Failed", text: run.failure, tone: "failed" });
  }
  if (run.verdict) {
    closing.push({
      ...at,
      kind: "Review",
      text: run.verdict === "Passed" ? "Passed review" : "Requested changes",
      tone: run.verdict === "Passed" ? "done" : "warning",
    });
  }
  return [...timed, ...closing];
}

const FINISH_CHECK_TONES = { passed: "done", failed: "failed", skipped: "warning" } as const;

/** One line on a finish check: the Target Repo's tests when the Implementer said it was done. */
export function finishCheckText(check: FinishCheck): string {
  const command = check.command === undefined ? "" : ` (${check.command})`;
  switch (check.outcome) {
    case "passed": {
      const unchanged = check.unchangedSince === undefined ? "" : `, unchanged since ${clockTime(check.unchangedSince)}`;
      if (check.lint !== undefined) return `Finish check passed: Lint and the tests pass (${check.lint.command}${command === "" ? "" : `, ${check.command}`})${unchanged}.`;
      return `Finish check passed: the tests pass${command}${unchanged}.`;
    }
    case "skipped":
      return `Finish check skipped: ${check.reason ?? "no test command."}`;
    case "failed": {
      const lintFailed = check.lint?.outcome === "failed";
      const next =
        check.continuation === undefined
          ? `${lintFailed ? "Lint is" : "The tests are"} still failing.`
          : `The agent keeps working (continuation ${check.continuation} of 2).`;
      if (lintFailed) {
        const lintHow = check.lint!.timedOut === true ? "ran past its time limit" : "fails";
        return `Finish check failed: Lint ${lintHow} (\`${check.lint!.command}\`), so the tests didn't run. ${next}`;
      }
      if (check.foundBeforeTests !== undefined && check.foundBeforeTests.length > 0) {
        return `Finish check: ${foundBeforeTestsText(check.foundBeforeTests)} found problems, so the tests didn't run. ${next}`;
      }
      const how = check.timedOut === true ? "ran past their time limit" : "fail";
      return `Finish check failed: ${check.lint === undefined ? "" : "Lint passes, but "}the tests ${how}${command}. ${next}`;
    }
  }
}

/**
 * What an Order waits on, for its page's "Waiting on" card. `owner`: the
 * owner must act, on a grilling round or the Order's oldest open Inbox item.
 * `factory`: nothing from the owner; the reason says what works and what the
 * next decision is. `nobody`: the Order is closed or abandoned.
 */
export interface OrderWaitingOn {
  readonly on: "owner" | "factory" | "nobody";
  /** "Nothing from you", or what the owner is asked, e.g. the item's title. */
  readonly title: string;
  /** One line on why. For an item, what its choices do (inbox.ts). */
  readonly reason: string;
  /** The Order's oldest open Inbox item, when the owner must act on one. */
  readonly item?: InboxItem;
  /** How many more of the Order's Inbox items are open. */
  readonly more: number;
  /** True when the Order's own reply box answers it (`Answer`): a grilling round, or the Order's one open Question or seam check. */
  readonly answerHere: boolean;
}

export function orderWaitingOn(order: OrderView, inbox: readonly InboxItem[]): OrderWaitingOn {
  if (order.phase === "Closed") return nobody("Nothing: the Order is closed", "Its work is merged and its Dossier is final.");
  if (order.phase === "Abandoned") return nobody("Nothing: the Order was abandoned", "Its Runs are stopped.");
  const items = orderInboxItems(order, inbox);
  // A held Order's grilling can't go on until the item that lifts the hold is settled.
  const holdItem = items.find((item) => item.kind === "OrderCap" || item.kind === "PlanLimit" || item.kind === "ClaudeAccount");
  if (order.awaitingAnswer && !(order.hold && holdItem)) {
    const round = order.conversation.findLast((message) => message.round !== undefined)?.round;
    return {
      on: "owner",
      title: round ? `Answer the PM's grilling round ${round.number}` : "Answer the PM",
      reason: "The PM waits for your answers before it writes the spec.",
      more: items.length,
      answerHere: true,
    };
  }
  const item = order.hold && holdItem ? holdItem : items[0];
  if (item) {
    return {
      on: "owner",
      title: item.title,
      reason: choiceText(item),
      item,
      more: items.length - 1,
      answerHere: isAnswerItem(item) && items.filter(isAnswerItem).length === 1,
    };
  }
  return { on: "factory", title: "Nothing from you", reason: factoryReason(order), more: 0, answerHere: false };
}

function nobody(title: string, reason: string): OrderWaitingOn {
  return { on: "nobody", title, reason, more: 0, answerHere: false };
}

function factoryReason(order: OrderView): string {
  if (order.queued) {
    return `${order.targetRepo} already has as many open Orders as Settings allow. It starts when one of them merges or is abandoned.`;
  }
  if (order.hold?.reason === "PlanLimit") {
    return "Claude's plan limit was reached. It starts no new Runs until the limit resets, then resumes on its own.";
  }
  if (order.hold?.reason === "ClaudeAccount") {
    return "Claude's account refused the work. It starts no new Runs until you fix the account and resume from the Inbox.";
  }
  if (order.hold?.reason === "OrderCap") return "It reached its cap and starts no new Runs until you continue it or raise the cap.";
  if (order.mergeGate?.checking) return "The PR's Checks are running. The Merge Gate opens when they finish.";
  const gates = order.phase === "MergeGate" ? repoGatesReason(order) : "";
  if (gates !== "") return gates;
  const readiness = readinessNote(order);
  return [working(order.runs), readiness === undefined ? "" : `${readiness}.`, nextDecision(order)].filter((part) => part !== "").join(" ");
}

/** What a multi-repo Order's Gates wait for that isn't the owner: a PR's Checks, Checks on main after a merge, an earlier repo. */
function repoGatesReason(order: OrderView): string {
  return orderRepoGates(order)
    .flatMap((gate) => {
      if (gate.checking) return [`${gate.targetRepo}'s PR Checks are running. Its Merge Gate opens when they finish.`];
      if (gate.afterMerge?.state === "checking") return [`Reading ${gate.targetRepo}'s Checks on main.`];
      if (gate.state === "waiting" && gate.waitsFor) return [`${gate.targetRepo}'s merge Gate waits for ${waitsForText(gate.waitsFor)}.`];
      return [];
    })
    .join(" ");
}

function working(runs: readonly RunView[]): string {
  const running = runs.filter((run) => run.status === "Running");
  const ticketRuns = running.filter((run) => run.ticketId !== undefined).length;
  if (ticketRuns > 0) return `${ticketRuns} Ticket ${ticketRuns === 1 ? "Run is" : "Runs are"} working.`;
  if (running.some((run) => run.role === VERIFIER_ROLE)) return "The Verifier is working.";
  if (running.some((run) => run.role === CHANGELOG_ROLE)) return "The changelog Run is working.";
  if (running.some((run) => run.role === RETRO_ROLE)) return "The Retro is working.";
  if (running.some((run) => run.role === ONBOARDING_ROLE)) return "The Onboarding Run is working.";
  if (running.length > 0) return "The PM is working.";
  return "";
}

function nextDecision(order: OrderView): string {
  switch (order.phase) {
    case "Intake":
    case "Onboarding":
    case "Grilling":
      return "The next decision is the Spec Gate, after grilling.";
    case "SpecGate":
      return "The next decision is the Spec Gate.";
    case "Ticketing":
    case "Building":
    case "Paused":
      return "The next decision is the Merge Gate, after Verifying.";
    case "Verifying":
    case "MergeGate":
      return "The next decision is the Merge Gate.";
    default:
      return "";
  }
}

/** One Role's part of an Order's Cost. */
export interface RoleCost {
  readonly role: string;
  /** How many of the Order's Runs had the Role. The Supervisor's assessments have none. */
  readonly runs: number;
  readonly cost: Cost;
  /** Its share of the Order's estimated total, from 0 to 1. */
  readonly share: number;
}

/** How much of its cap an Order's Cost uses. */
export interface OrderCapUse {
  readonly costUsd: number;
  readonly capUsd: number;
  /** From 0 to 1; 1 when the cap is 0. */
  readonly share: number;
  /** True once the Cost reached the cap. */
  readonly reached: boolean;
}

export function orderCapUse(order: Pick<OrderView, "cost" | "costCapUsd">): OrderCapUse {
  const costUsd = order.cost.total.estimatedUsd;
  const capUsd = order.costCapUsd;
  return { costUsd, capUsd, share: capUsd > 0 ? Math.min(1, costUsd / capUsd) : 1, reached: costUsd >= capUsd };
}

/** The Order's Cost by Role, in the order the Roles first ran. */
export function orderCostByRole(order: Pick<OrderView, "runs" | "cost">): RoleCost[] {
  const total = order.cost.total.estimatedUsd;
  return order.cost.byRole.map(({ role, cost }) => ({
    role,
    runs: order.runs.filter((run) => run.role === role).length,
    cost,
    share: total > 0 ? cost.estimatedUsd / total : 0,
  }));
}

export interface RepoCost {
  /** The Target Repo; none for the Runs of the whole Order (grilling, the spec, Ticketing, Verifying, the Retro). */
  readonly targetRepo?: string;
  /** How many of the Order's Runs count under it. */
  readonly runs: number;
  readonly cost: Cost;
  /** Its share of the Order's estimated total, from 0 to 1. */
  readonly share: number;
}

/** A multi-repo Order's Cost by Target Repo, first repo first, then the whole Order's Runs. None for a one-repo Order. */
export function orderCostByRepo(order: Pick<OrderView, "targetRepo" | "tickets" | "runs" | "cost">): RepoCost[] {
  const { byRepo, orderWide } = order.cost;
  if (byRepo === undefined) return [];
  const total = order.cost.total.estimatedUsd;
  const repos = byRepo.map((entry) => entry.targetRepo);
  const runsOf = (targetRepo: string | undefined) =>
    order.runs.filter((run) => {
      const repo = runRepo(order, run);
      return targetRepo === undefined ? repo === undefined || !repos.includes(repo) : repo === targetRepo;
    }).length;
  const entries = [...byRepo, ...(orderWide ? [{ targetRepo: undefined, cost: orderWide }] : [])];
  return entries.map(({ targetRepo, cost }) => ({
    ...(targetRepo !== undefined && { targetRepo }),
    runs: runsOf(targetRepo),
    cost,
    share: total > 0 ? cost.estimatedUsd / total : 0,
  }));
}

/** A spec's first paragraph of prose (Markdown), on one line: past its headings, lists, quotes and code. Empty when it has none. */
export function specSummary(body: string): string {
  const paragraph: string[] = [];
  for (const line of body.split("\n").map((text) => text.trim())) {
    const prose = line !== "" && !/^(#|[-*+] |\d+\. |>|```|\|)/.test(line);
    if (prose) paragraph.push(line);
    else if (paragraph.length > 0) break;
  }
  return paragraph.join(" ");
}

/**
 * The Order's Tickets as waves for its Ticket graph: a Ticket sits one wave
 * right of its last blocker, in the order the Tickets were cut. Blockers
 * outside the Order are ignored, and a cycle is cut where it closes.
 */
export function ticketWaves<T extends Pick<TicketView, "id" | "blockedBy">>(tickets: readonly T[]): T[][] {
  const byId = new Map(tickets.map((ticket) => [ticket.id, ticket]));
  const depths = new Map<string, number>();
  const depth = (ticket: T, seen: ReadonlySet<string>): number => {
    const known = depths.get(ticket.id);
    if (known !== undefined) return known;
    const blockers = ticket.blockedBy.flatMap((id) => {
      const blocker = byId.get(id);
      return blocker && !seen.has(id) ? [blocker] : [];
    });
    const value = Math.max(-1, ...blockers.map((blocker) => depth(blocker, new Set([...seen, ticket.id])))) + 1;
    depths.set(ticket.id, value);
    return value;
  };
  const waves: T[][] = [];
  for (const ticket of tickets) (waves[depth(ticket, new Set([ticket.id]))] ??= []).push(ticket);
  return waves.filter((wave) => wave !== undefined);
}
