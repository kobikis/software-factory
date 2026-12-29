import type { ForemanContext } from "./context.ts";
import { evidenceMapForReviewers, type EvidenceMap } from "./evidence-map.ts";
import { describeFinishCheck } from "./finish-checks.ts";
import { isLens, reviewerName, type Lens } from "./lenses.ts";
import { mcpCallsForReviewers } from "./mcp-run-access.ts";
import { reviewerPending, withRun, type OrderView, type ReviewVerdict, type RunMcpCall, type RunView, type TicketView } from "./orders.ts";
import type { FinishCheck, RunEvent, RunRequest, Ticket, Tracker } from "./ports/index.ts";
import { REVIEWER_SKILL, reviewFocusOf, type ImplementerPass } from "./roles.ts";
import { skillPrompt } from "./skills.ts";
import { citedTestsForReviewers, type CitedTests } from "./cited-test-marks.ts";
import { specAsAgreed } from "./holdout.ts";
import { reviewingRoles } from "./small-orders.ts";
import { FINDING_MARKS, nonBlockingFindings, verdictContradiction } from "./verdict-consistency.ts";
import { ticketName } from "./ticket-ids.ts";

/** How many times a Ticket's Reviewers may send its work back before the Ticket fails. */
export const DEFAULT_MAX_REVIEW_ROUNDS = 3;

/** How a Reviewer ends its final message to pass the work. */
export const PASS_VERDICT = "<verdict>pass</verdict>";
/** How a Reviewer ends its final message, below its findings, to send the work back. */
export const CHANGES_VERDICT = "<verdict>changes</verdict>";

const VERDICT = /<verdict>\s*(pass|changes)\s*<\/verdict>/gi;

/** A Reviewer's last words, read: its verdict and the findings it gave for it. */
export function parseReview(summary: string): { readonly verdict: ReviewVerdict; readonly findings: string } | undefined {
  const last = [...summary.matchAll(VERDICT)].at(-1);
  if (!last) return undefined;
  return {
    verdict: last[1]!.toLowerCase() === "pass" ? "Passed" : "ChangesRequested",
    findings: summary.replace(VERDICT, "").trim(),
  };
}


/**
 * The prompt for one Role's Reviewer of a Ticket, or one of its Lenses: Matt
 * Pocock's code-review of the work since the Integration Branch, with how the
 * Implementer's finish check went and the MCP calls it made in the pass. For
 * a Verifier's fix Ticket, `spec` is the Order's approved spec: the Ticket
 * alone can't show that a fix undoes something the owner agreed (#354).
 */
export function reviewerPrompt(
  role: string,
  ticket: Ticket,
  integrationBranch: string,
  summary: string,
  finishCheck?: FinishCheck,
  evidenceMap?: EvidenceMap,
  contradiction?: string,
  name = `#${ticket.id}`,
  mcpCalls?: readonly RunMcpCall[],
  spec: readonly string[] = [],
  citedTests?: CitedTests,
): string {
  const calls = mcpCallsForReviewers(mcpCalls);
  const perspective = isLens(role) ? `through the ${role} Lens` : `from the ${role} Role's perspective`;
  return [
    skillPrompt(REVIEWER_SKILL, `the changes on this branch since ${integrationBranch}, for Ticket ${name}: ${ticket.title}, ${perspective}`),
    "",
    `You are the ${reviewerName(role)} of Ticket ${name}. You are read-only: don't edit files and don't commit. The Implementer's work is the current branch (HEAD); review every change since the Integration Branch ${integrationBranch}.`,
    `As the ${reviewerName(role)}, look hardest at ${reviewFocusOf(role)}.`,
    "",
    "The Ticket, which is the spec for this review:",
    ticket.body,
    ...(spec.length === 0
      ? []
      : [
          "",
          "This Ticket fixes something found after the Order's work was built. The Order's approved spec still holds:",
          "",
          ...spec,
          "",
          "Request changes for a fix that reverses something this spec states, naming the point, unless the Ticket says the owner changed it.",
        ]),
    ...(summary === "" ? [] : ["", "The Implementer's summary of its work:", summary]),
    ...(finishCheck === undefined ? [] : ["", "The Implementer's finish check, when it said it was done:", describeFinishCheck(finishCheck)]),
    ...(evidenceMap === undefined ? [] : ["", ...evidenceMapForReviewers(evidenceMap), ...citedTestsForReviewers(evidenceMap, citedTests)]),
    ...(calls.length === 0 ? [] : ["", ...calls]),
    "",
    `End your final message with your verdict: ${PASS_VERDICT} if the work can land as it is, or ${CHANGES_VERDICT} with a numbered list of findings above it that the Implementer can act on. Request changes only for real problems, not for taste.`,
    FINDING_MARKS,
    ...(contradiction === undefined ? [] : ["", `You are asked again. Your verdict last time contradicted your findings: ${contradiction}. Give a verdict that matches your findings.`]),
  ].join("\n");
}

/** A Ticket under review: the round its Reviewers are in and the work they judge. */
export interface Review {
  readonly round: number;
  readonly implementerRunId: string;
  readonly branch: string | undefined;
  readonly summary: string;
  readonly reviewerRunIds: readonly string[];
}

export interface ReviewsDeps extends Pick<ForemanContext, "now" | "order" | "save" | "emit"> {
  /** The tracker of an Order's Target Repo. */
  readonly ticketTracker: (order: OrderView, ticketId: string) => Tracker;
  /** The Lenses the Implementer Run's pass goes through, beside the Ticket's Role Reviewers (see lens-routing.ts). */
  readonly lensesFor: (order: OrderView, ticketId: string, implementerRunId: string) => Promise<readonly Lens[]>;
  readonly maxRounds: number;
  /** No Ticket gets a Reviewer or a Lens (`ForemanOptions.withoutReviewers`). */
  readonly withoutReviewers: boolean;
  /** Starts the Runs now if the Order may start Runs, or holds them until it may (an Order cap, the monthly ceiling). */
  readonly startWhenAllowed: (order: OrderView, start: () => Promise<void>) => Promise<void>;
  /**
   * Starts a read-only Reviewer Run of the Order, with its model and budget from Settings, and records it with these view fields.
   * Returns the Run's id, or undefined if it couldn't start.
   */
  readonly startReviewer: (order: OrderView, request: Omit<RunRequest, "orderId" | "targetRepo" | "model" | "budgetUsd" | "image">, view: Partial<RunView>) => Promise<string | undefined>;
  /** Starts another Implementer pass of the Ticket's current attempt for this reason (its prompt built by the Foreman), Diff-checked like every pass. Returns its Run's id, or undefined. */
  readonly startPass: (order: OrderView, ticket: Ticket, pass: ImplementerPass) => Promise<string | undefined>;
  readonly changeTicket: (order: OrderView, ticketId: string, change: Partial<TicketView>) => Promise<OrderView>;
  /** Fails the Run, and with it the Ticket's attempt, which the Foreman retries or hands to the owner. */
  readonly failRun: (runId: string, reason: string) => Promise<void>;
  /** Lands the reviewed work on the Integration Branch and completes the Ticket, or fails its Implementer Run. */
  readonly land: (order: OrderView, ticketId: string, implementerRunId: string, branch: string | undefined, summary: string) => Promise<void>;
}

/**
 * Role Reviewers (ADR-0002): when a Ticket's Implementer finishes, one
 * read-only Reviewer Run per Role on the Ticket (none for the one a small Order
 * was planned with, see `reviewingRoles`), and one per Lens its risk and
 * changed files call for, judges the work, before anything lands. When all of
 * them pass, the work lands; when any requests changes, their findings go to
 * a new Implementer pass on the same branch, which is reviewed again, up to
 * `maxRounds` times. Work that can't be reviewed, or that the Reviewers still
 * reject after the last round, fails its Implementer Run: a failed attempt at
 * the Ticket, like any other.
 * Reviewers and later passes start only while the Order may start Runs.
 */
export function createReviews(deps: ReviewsDeps) {
  /** Tickets under review, by Order and Ticket. */
  const reviews = new Map<string, Review>();
  /** Each Reviewer's findings, by Run. */
  const findingsOf = new Map<string, string>();
  /** The review round a Ticket's current Implementer pass leads to, if it isn't the first. */
  const pass = new Map<string, number>();
  /** The Implementer Run whose work each Ticket under review is, from the moment its round is due, even while held. */
  const reviewing = new Map<string, string>();
  /** Reviewer Runs asked again because their verdict contradicted their findings, with their Ticket's key: they get no third chance. */
  const verdictRetries = new Map<string, string>();
  /** Contradicted Reviewer Runs whose Role is due to be asked again, until the new Run starts: their Ticket's key and the contradiction. */
  const askingAgain = new Map<string, readonly [string, string]>();
  const key = (orderId: string, ticketId: string) => `${orderId}#${ticketId}`;

  async function published(order: OrderView, ticketId: string): Promise<Ticket | undefined> {
    try {
      return await deps.ticketTracker(order, ticketId).getTicket(ticketId);
    } catch (error) {
      console.error(`Foreman could not read Ticket ${ticketId} for review`, error);
      return undefined;
    }
  }

  async function comment(order: OrderView, ticketId: string, body: string): Promise<void> {
    try {
      await deps.ticketTracker(order, ticketId).comment(ticketId, body);
    } catch (error) {
      console.error(`Foreman could not comment a review on Ticket ${ticketId}`, error);
    }
  }

  /** Starts a review round of the Implementer's finished work: one Reviewer per reviewing Role and per Lens. A Ticket with neither, or in a factory without Reviewers, lands at once. */
  async function startRound(order: OrderView, ticketId: string, round: number, implementerRunId: string, branch: string | undefined, summary: string) {
    // Without Reviewers no Lens is chosen either: choosing one tells the Ticket it is coming.
    const lenses = deps.withoutReviewers ? [] : await deps.lensesFor(order, ticketId, implementerRunId);
    order = deps.order(order.id);
    const ticket = order.tickets.find((candidate) => candidate.id === ticketId)!;
    if (deps.withoutReviewers || (reviewingRoles(order, ticket).length === 0 && lenses.length === 0)) {
      pass.delete(key(order.id, ticketId));
      await deps.land(order, ticketId, implementerRunId, branch, summary);
      return;
    }
    // Unreviewed work never lands: without the Ticket's text there is nothing to review against.
    const tracked = await published(order, ticketId);
    if (!tracked) {
      await failAttempt(order, ticketId, implementerRunId, `Couldn't read Ticket ${ticketName(order, ticketId)} from the tracker to review its work.`);
      return;
    }
    const inReview = await deps.changeTicket(order, ticketId, { state: "InReview" });
    reviewing.set(key(order.id, ticketId), implementerRunId);
    await deps.startWhenAllowed(inReview, () => startReviewers(order.id, ticketId, round, implementerRunId, branch, summary, tracked, lenses));
  }

  /** The round's Reviewers start, one per Role and one per Lens, unless the attempt ended while they were held. */
  async function startReviewers(
    orderId: string,
    ticketId: string,
    round: number,
    implementerRunId: string,
    branch: string | undefined,
    summary: string,
    tracked: Ticket,
    lenses: readonly Lens[],
  ) {
    if (reviewing.get(key(orderId, ticketId)) !== implementerRunId) return;
    const order = deps.order(orderId);
    const ticket = order.tickets.find((candidate) => candidate.id === ticketId)!;
    const review: Review = { round, implementerRunId, branch, summary, reviewerRunIds: [] };
    const reviewerRunIds: string[] = [];
    for (const role of [...reviewingRoles(order, ticket), ...lenses]) {
      const runId = await startReviewer(orderId, role, tracked, review);
      if (runId === undefined) {
        await failAttempt(deps.order(order.id), ticketId, implementerRunId, `Couldn't start the ${reviewerName(role)} of Ticket ${ticketName(order, ticketId)}.`);
        return;
      }
      reviewerRunIds.push(runId);
    }
    reviews.set(key(order.id, ticketId), { ...review, reviewerRunIds });
    // The round started; until now a restart takes the Implementer's finish again, into this same round.
    pass.delete(key(order.id, ticketId));
  }

  /** One Role's Reviewer, or one Lens, of the review's work starts. Returns its Run's id, or undefined if it couldn't start. */
  function startReviewer(orderId: string, role: string, tracked: Ticket, review: Review, contradiction?: string): Promise<string | undefined> {
    const { implementerRunId, branch, summary } = review;
    const order = deps.order(orderId);
    // The pass under review is one Implementer Run: its own calls, never an earlier pass's.
    const implementer = order.runs.find((run) => run.id === implementerRunId);
    return deps.startReviewer(
      order,
      {
        role,
        ticketId: tracked.id,
        prompt: reviewerPrompt(
          role,
          tracked,
          order.integrationBranch ?? "the default branch",
          summary,
          implementer?.finishCheck,
          order.tickets.find((ticket) => ticket.id === tracked.id)?.evidenceMap,
          contradiction,
          ticketName(order, tracked.id),
          implementer?.mcpCalls,
          !isLens(role) && order.tickets.find((ticket) => ticket.id === tracked.id)?.fixesVerifyingRound !== undefined ? specAsAgreed(order) : [],
          order.tickets.find((ticket) => ticket.id === tracked.id)?.citedTests,
        ),
        ...(branch !== undefined && { baseBranch: branch }),
      },
      { role, ticketId: tracked.id, reviewer: true, ...(isLens(role) && { lens: role }) },
    );
  }

  /** The attempt's work can't land: its Implementer Run fails, which ends the review (see `forget`). */
  async function failAttempt(order: OrderView, ticketId: string, implementerRunId: string, reason: string): Promise<void> {
    forget(order.id, ticketId);
    await deps.failRun(implementerRunId, reason);
  }

  /** The Ticket's attempt is over: nothing more of its review starts or ends a round. */
  function forget(orderId: string, ticketId: string): void {
    reviews.delete(key(orderId, ticketId));
    reviewing.delete(key(orderId, ticketId));
    pass.delete(key(orderId, ticketId));
    for (const [runId, ticketKey] of verdictRetries) if (ticketKey === key(orderId, ticketId)) verdictRetries.delete(runId);
    for (const [runId, [ticketKey]] of askingAgain) if (ticketKey === key(orderId, ticketId)) askingAgain.delete(runId);
  }

  /**
   * The same Role's Reviewer starts again in the Reviewer Run's place, for the
   * same round, unless the attempt's review ended meanwhile; with
   * `contradiction`, because its verdict contradicted its findings.
   */
  async function startReviewerAgain(orderId: string, ticketId: string, previousRunId: string, contradiction?: string): Promise<void> {
    const current = () => reviews.get(key(orderId, ticketId));
    const inReview = () => deps.order(orderId).tickets.find((candidate) => candidate.id === ticketId)?.state === "InReview";
    if (!current()?.reviewerRunIds.includes(previousRunId) || !inReview()) return;
    await deps.startWhenAllowed(deps.order(orderId), async () => {
      const review = current();
      if (!review?.reviewerRunIds.includes(previousRunId) || !inReview()) return;
      const role = deps.order(orderId).runs.find((run) => run.id === previousRunId)!.role;
      const tracked = await published(deps.order(orderId), ticketId);
      const runId = tracked && (await startReviewer(orderId, role, tracked, review, contradiction));
      if (!runId) {
        await failAttempt(deps.order(orderId), ticketId, review.implementerRunId, `Couldn't start the ${reviewerName(role)} of Ticket ${ticketName(deps.order(orderId), ticketId)} again.`);
        return;
      }
      askingAgain.delete(previousRunId);
      // A Reviewer asked again keeps that standing if its sandbox fails and it starts once more.
      if (contradiction !== undefined || verdictRetries.has(previousRunId)) verdictRetries.set(runId, key(orderId, ticketId));
      reviews.set(key(orderId, ticketId), {
        ...review,
        reviewerRunIds: review.reviewerRunIds.map((id) => (id === previousRunId ? runId : id)),
      });
    });
  }

  /**
   * The Reviewer's verdict contradicts its findings: it is asked again once,
   * in a new Reviewer Run; a second contradiction is a failed review, which
   * fails its Run and so the attempt.
   */
  async function contradicted(order: OrderView, run: RunView, contradiction: string): Promise<void> {
    if (verdictRetries.has(run.id)) {
      await deps.failRun(run.id, `The ${reviewerName(run.role)}'s verdict contradicted its findings again: ${contradiction}.`);
      return;
    }
    // Finished without a verdict: the round waits for the Reviewer asked again in its place.
    const finished = deps.save(withRun(order, run.id, { status: "Finished" }));
    await deps.emit({ type: "RunFinished", at: deps.now(), order: finished, runId: run.id });
    const ticketId = run.ticketId!;
    askingAgain.set(run.id, [key(order.id, ticketId), contradiction]);
    await comment(finished, ticketId, `The ${reviewerName(run.role)}'s verdict contradicted its findings (${contradiction}), so it is asked again.`);
    await startReviewerAgain(order.id, ticketId, run.id, contradiction);
  }

  /** The round is over: land the work if every Reviewer passed, or send the findings back to the Implementer. */
  async function endRound(order: OrderView, ticketId: string, review: Review): Promise<void> {
    const reviewers = review.reviewerRunIds.map((runId) => order.runs.find((run) => run.id === runId)!);
    if (reviewers.every((run) => run.verdict === "Passed")) {
      forget(order.id, ticketId);
      await deps.land(order, ticketId, review.implementerRunId, review.branch, review.summary);
      return;
    }
    if (review.round >= deps.maxRounds) {
      const rounds = `${review.round} review round${review.round === 1 ? "" : "s"}`;
      await failAttempt(order, ticketId, review.implementerRunId, `Its Reviewers still request changes after ${rounds}.`);
      return;
    }
    const tracked = await published(order, ticketId);
    if (!tracked) {
      await failAttempt(order, ticketId, review.implementerRunId, `Couldn't read Ticket ${ticketName(order, ticketId)} to send its Reviewers' findings back.`);
      return;
    }
    // The round is over; the next pass starts when the Order may start Runs. The review is kept until it does, so a restart can start it.
    await deps.startWhenAllowed(order, () => startPass(order.id, ticketId, review, reviewers, tracked));
  }

  /** Sends the Reviewers' findings back to a new Implementer pass on the same work, unless the attempt ended while it was held. */
  async function startPass(orderId: string, ticketId: string, review: Review, reviewers: readonly RunView[], tracked: Ticket) {
    if (reviewing.get(key(orderId, ticketId)) !== review.implementerRunId) return;
    const order = deps.order(orderId);
    const ticket = order.tickets.find((candidate) => candidate.id === ticketId)!;
    const findings = reviewers
      .filter((run) => run.verdict === "ChangesRequested")
      .map((run) => `## The ${reviewerName(run.role)}'s findings\n\n${findingsOf.get(run.id) ?? ""}`)
      .join("\n\n");
    const runId = await deps.startPass(order, tracked, { findings });
    if (runId === undefined) {
      await failAttempt(order, ticketId, review.implementerRunId, `Couldn't start another Implementer pass on Ticket ${ticketName(order, ticketId)}.`);
      return;
    }
    reviews.delete(key(order.id, ticketId));
    reviewing.delete(key(order.id, ticketId));
    pass.set(key(order.id, ticketId), review.round + 1);
    await deps.changeTicket(deps.order(order.id), ticketId, { state: "Running", runId });
  }

  return {
    forget,

    /** What to keep across a restart: each review in progress, the findings it has, and the pass each Ticket is on. */
    snapshot(): ReviewsState {
      return {
        reviews: [...reviews],
        findings: [...findingsOf],
        passes: [...pass],
        reviewing: [...reviewing],
        verdictRetries: [...verdictRetries],
        askingAgain: [...askingAgain],
      };
    },

    restore(state: ReviewsState): void {
      for (const [key, review] of state.reviews) reviews.set(key, review);
      for (const [runId, findings] of state.findings) findingsOf.set(runId, findings);
      for (const [key, round] of state.passes) pass.set(key, round);
      for (const [key, runId] of state.reviewing) reviewing.set(key, runId);
      for (const [runId, key] of state.verdictRetries ?? []) verdictRetries.set(runId, key);
      for (const [runId, asking] of state.askingAgain ?? []) askingAgain.set(runId, asking);
    },

    /** Whether the Ticket has a review round in progress, its Reviewers started. */
    inProgress(orderId: string, ticketId: string): boolean {
      return reviews.has(key(orderId, ticketId));
    },

    /**
     * After a restart: the step a review round was due to take, held or about
     * to start when the factory went down, is taken again. A contradicted
     * Reviewer is asked again; a round whose Reviewers have all given their
     * verdicts ends (the work lands, or its findings go to a new Implementer
     * pass). Reviewers still at work, or starting again, carry on as they are.
     */
    async resume(orderId: string, ticketId: string): Promise<void> {
      const review = reviews.get(key(orderId, ticketId));
      if (!review) return;
      const order = deps.order(orderId);
      const reviewers = review.reviewerRunIds.map((runId) => order.runs.find((run) => run.id === runId));
      const askAgain = reviewers.filter((run) => run?.status === "Finished" && run.verdict === undefined);
      for (const run of askAgain) await startReviewerAgain(orderId, ticketId, run!.id, askingAgain.get(run!.id)?.[1]);
      if (askAgain.length === 0 && reviewers.every((run) => run !== undefined && run.status === "Finished")) await endRound(order, ticketId, review);
    },

    /**
     * A Reviewer Run failed to start its sandbox (see sandbox-failures.ts): the
     * same Role's Reviewer starts again for the same round, unless the
     * attempt's review ended meanwhile. The other Reviewers go on.
     */
    async retryReviewer(orderId: string, ticketId: string, failedRunId: string) {
      await startReviewerAgain(orderId, ticketId, failedRunId);
    },

    /** A Ticket's Implementer finished: its Reviewers start. */
    async implementerFinished(order: OrderView, implementerRunId: string, ticketId: string, branch: string | undefined, summary: string) {
      const round = pass.get(key(order.id, ticketId)) ?? 1;
      await startRound(order, ticketId, round, implementerRunId, branch, summary);
    },

    /**
     * A Reviewer Run finished. A Reviewer that committed is refused, and so
     * is one without a verdict: either fails its Run, and so its attempt at the Ticket.
     */
    async reviewerFinished(order: OrderView, run: RunView, event: Extract<RunEvent, { type: "RunFinished" }>, summary: string) {
      const commits = event.commits ?? [];
      if (commits.length > 0) {
        await deps.failRun(
          run.id,
          `The ${reviewerName(run.role)} is read-only, but it made ${commits.length} commit${commits.length === 1 ? "" : "s"}; none of it lands.`,
        );
        return;
      }
      const review = parseReview(summary);
      if (!review) {
        await deps.failRun(run.id, `The ${reviewerName(run.role)} finished without a verdict.`);
        return;
      }
      const contradiction = verdictContradiction(review);
      if (contradiction !== undefined) {
        await contradicted(order, run, contradiction);
        return;
      }
      findingsOf.set(run.id, review.findings);
      const left = review.verdict === "Passed" ? nonBlockingFindings(review.findings) : [];
      const finished = deps.save({
        ...order,
        runs: order.runs.map((candidate) =>
          candidate.id === run.id ? { ...candidate, status: "Finished", verdict: review.verdict, ...(left.length > 0 && { leftFindings: left }) } : candidate,
        ),
      });
      await deps.emit({ type: "RunFinished", at: deps.now(), order: finished, runId: run.id });
      const ticketId = run.ticketId!;
      await comment(
        finished,
        ticketId,
        review.verdict === "Passed"
          ? `The ${reviewerName(run.role)} passed this Ticket.${review.findings === "" ? "" : `\n\n${review.findings}`}`
          : `The ${reviewerName(run.role)} requested changes:\n\n${review.findings}`,
      );

      const current = reviews.get(key(order.id, ticketId));
      if (!current?.reviewerRunIds.includes(run.id)) return;
      const ticket = finished.tickets.find((candidate) => candidate.id === ticketId);
      if (!ticket || ticket.state === "Failed" || ticket.state === "Stopped" || ticket.state === "Done") return;
      const latest = deps.order(order.id);
      const pending = current.reviewerRunIds.some((runId) => {
        const reviewer = latest.runs.find((candidate) => candidate.id === runId);
        // A Reviewer that failed to start its sandbox starts again (see `retryReviewer`), and so does one that
        // finished without a verdict because its verdict contradicted its findings (see `contradicted`).
        return reviewer !== undefined && reviewerPending(reviewer);
      });
      if (!pending) await endRound(latest, ticketId, current);
    },
  };
}

/** The reviews' part of the factory's checkpoint. */
export interface ReviewsState {
  readonly reviews: readonly (readonly [string, Review])[];
  readonly findings: readonly (readonly [string, string])[];
  readonly passes: readonly (readonly [string, number])[];
  readonly reviewing: readonly (readonly [string, string])[];
  /** Reviewer Runs asked again after a contradictory verdict, with their Ticket's key. Missing from older checkpoints. */
  readonly verdictRetries?: readonly (readonly [string, string])[];
  /** Contradicted Reviewer Runs due to be asked again: their Ticket's key and the contradiction. Missing from older checkpoints. */
  readonly askingAgain?: readonly (readonly [string, readonly [string, string]])[];
}
