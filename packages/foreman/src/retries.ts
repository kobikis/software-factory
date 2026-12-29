import { READY_FOR_HUMAN } from "./labels.ts";
import type { FailedTicketItem } from "./inbox.ts";
import type { RunView, StreamedActivity, TicketView } from "./orders.ts";
import type { Clock, Timer } from "./ports/index.ts";
import { FAILURE_KIND_WORDS, repeatedFailureText, timesInARow, type FailureSignature, type RepeatedFailure } from "./failure-signatures.ts";

/**
 * How a Run is failed: `retry: false` hands its Ticket straight to the owner
 * (saying why in `reason`); `signature` is the failure's signature when the
 * caller knows it better than the Run shows (a conflict); `repeated` says it
 * failed the same way as before, which stops the Ticket at once.
 */
export interface FailRunOptions {
  readonly retry?: boolean;
  readonly reason?: string;
  readonly signature?: FailureSignature;
  readonly repeated?: true;
  /** How many times in a row it failed the same way, when more than twice (a conflict pass limit). */
  readonly times?: number;
}

/**
 * Retries and stalled Runs. A Ticket gets this many attempts (Implementer
 * Runs) before it is handed to the owner; each retry waits longer than the last.
 */
export const MAX_ATTEMPTS = 3;

/** The wait before the first retry. Each later retry waits twice as long as the one before. */
export const FIRST_RETRY_BACKOFF_MS = 60_000;

/** A working Run that reports nothing for this long is stalled: it is stopped and counted as a failed attempt. */
export const STALL_TIMEOUT_MS = 20 * 60_000;

/** How many of a Run's latest activities its view keeps, for the Run drill-down. */
export const ACTIVITY_KEPT = 20;


/** The wait before the next attempt, after `failures` failed attempts in a row: 1 minute, then 2, then 4, … */
export function retryBackoffMs(failures: number): number {
  return FIRST_RETRY_BACKOFF_MS * 2 ** Math.max(0, failures - 1);
}

/** Why a stalled Run failed. */
export const STALLED_REASON = `No activity for ${STALL_TIMEOUT_MS / 60_000} minutes, so the Run was stopped.`;

/** Why a Reviewer's Question or credential request left the Inbox: another Run of its attempt failed first. */
export const REVIEW_ENDED_REASON = "The Ticket's attempt failed, so this Reviewer was stopped and its review ended.";

/** Why a Question, a credential request or an MCP call to decide on left the Inbox: its Ticket is done, e.g. because the owner closed it on the tracker. */
export const TICKET_DONE_REASON = "The Ticket is done, so nothing waits for this any more.";

/** What the owner is told in the Order's conversation when a Ticket's Run failed. */
export function failureMessage(run: RunView, reason: string, ticket: TicketView, retryInMs?: number, name = `#${ticket.id}`): string {
  const failed = `The ${run.role.toUpperCase()} Run failed: ${reason}`;
  if (retryInMs === undefined) {
    return `${failed} Ticket ${name} failed ${MAX_ATTEMPTS} times, so it's marked ${READY_FOR_HUMAN} and waits for you in the Inbox.`;
  }
  return `${failed} Retrying Ticket ${name} in ${duration(retryInMs)} (attempt ${(run.attempt ?? 1) + 1} of ${MAX_ATTEMPTS}).`;
}

export function duration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes >= 1) return minutes === 1 ? "1 minute" : `${minutes} minutes`;
  const seconds = Math.round(ms / 1000);
  return seconds === 1 ? "1 second" : `${seconds} seconds`;
}

/** The Inbox headline for a Ticket that failed every attempt, or stopped on the same failure twice in a row. */
export function failedTicketTitle(ticket: TicketView, repeated?: RepeatedFailure, name = `#${ticket.id}`): string {
  if (repeated !== undefined) return `Ticket ${name} stopped: ${ticket.title} (the same ${FAILURE_KIND_WORDS[repeated.kind]} ${timesInARow(repeated)})`;
  return `Retry or take over Ticket ${name}: ${ticket.title} (failed ${MAX_ATTEMPTS} times)`;
}

/** What the owner is told in the Order's conversation when a Ticket stops on the same failure twice in a row. */
export function repeatedStopText(ticketId: string, repeated: RepeatedFailure, name = `#${ticketId}`): string {
  return `Ticket ${name} hit the same ${FAILURE_KIND_WORDS[repeated.kind]} ${timesInARow(repeated)}, so a retry wouldn't help: it's marked ${READY_FOR_HUMAN} and waits for you in the Inbox.`;
}

/**
 * Each failed attempt of the latest round, oldest first, as the Inbox item
 * lists them: the Run that failed each attempt first, one per attempt, however
 * many of its Runs (a review round's Reviewers, say) failed.
 */
export function failedAttempts(runs: readonly RunView[], ticketId: string): FailedTicketItem["attempts"] {
  const firstFailures = new Map<number, RunView>();
  for (const run of runs) {
    // A second vendor that couldn't review failed no attempt.
    if (run.ticketId !== ticketId || run.status !== "Failed" || run.secondVendor !== undefined) continue;
    if (!firstFailures.has(run.attempt ?? 1)) firstFailures.set(run.attempt ?? 1, run);
  }
  return [...firstFailures.values()]
    .slice(-MAX_ATTEMPTS)
    .map((run) => ({ runId: run.id, attempt: run.attempt ?? 1, reason: run.failure ?? "Unknown" }));
}

/** The tracker comment that hands a Ticket to the owner. */
export function gaveUpComment(attempts: FailedTicketItem["attempts"], repeated?: RepeatedFailure): string {
  return [
    ...(repeated === undefined ? [] : [`**The factory stopped this Ticket early.** ${repeatedFailureText(repeated)}`, ""]),
    `**The factory gave up on this Ticket after ${attempts.length} failed ${attempts.length === 1 ? "attempt" : "attempts"}:**`,
    "",
    ...attempts.map(({ attempt, reason }) => `${attempt}. ${reason}`),
    "",
    `It is labelled ${READY_FOR_HUMAN} until the owner retries it.`,
  ].join("\n");
}

/** The Run's view after it reported `activity`: its latest activities, newest last, and when it last did something. */
export function withActivity(run: RunView, activity: StreamedActivity, at: string): Partial<RunView> {
  return { lastActivityAt: at, activity: [...(run.activity ?? []), { ...activity, at }].slice(-ACTIVITY_KEPT) };
}

/**
 * Notices stalled Runs. Every working Run has a timer that fires
 * `STALL_TIMEOUT_MS` after it started, was resumed, or last reported
 * anything; a Run that stops working (waits on the owner, finishes, fails or
 * is stopped) loses its timer.
 */
export class RunWatchdog {
  readonly #timers = new Map<string, Timer>();
  readonly #clock: Clock;
  readonly #onStalled: (runId: string) => unknown;

  constructor(clock: Clock, onStalled: (runId: string) => unknown) {
    this.#clock = clock;
    this.#onStalled = onStalled;
  }

  /** Brings the timers in line with which Runs are working now. */
  sync(runs: readonly RunView[]): void {
    for (const run of runs) {
      const watched = this.#timers.has(run.id);
      if (run.status === "Running" && !watched) this.#arm(run.id);
      if (run.status !== "Running" && watched) {
        this.#timers.get(run.id)!.cancel();
        this.#timers.delete(run.id);
      }
    }
  }

  /** The Run did something: its stall timer starts over. */
  touch(runId: string): void {
    if (!this.#timers.has(runId)) return;
    this.#timers.get(runId)!.cancel();
    this.#arm(runId);
  }

  #arm(runId: string): void {
    this.#timers.set(
      runId,
      this.#clock.setTimer(STALL_TIMEOUT_MS, () => {
        this.#timers.delete(runId);
        return this.#onStalled(runId);
      }),
    );
  }
}
