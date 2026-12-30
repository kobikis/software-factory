import type { ForemanContext } from "./context.ts";
import { evidenceMapForReviewers, type EvidenceMap } from "./evidence-map.ts";
import { describeFinishCheck } from "./finish-checks.ts";
import { isLens, reviewerName, type Lens } from "./lenses.ts";
import { mcpCallsForReviewers } from "./mcp-run-access.ts";
import { reviewerPending, reviewerState, withRun, type OrderView, type ReviewVerdict, type RunMcpCall, type RunView, type TicketView } from "./orders.ts";
import type { FinishCheck, RunEvent, RunRequest, Ticket, Tracker } from "./ports/index.ts";
import { REVIEWER_SKILL, reviewFocusOf, type ImplementerPass } from "./roles.ts";
import { skillPrompt } from "./skills.ts";
import { citedTestsForReviewers, type CitedTests } from "./cited-test-marks.ts";
import { specAsAgreed } from "./holdout.ts";
import { publicReason, SECOND_VENDOR_ROLE, SECOND_VENDOR_TRIES, secondVendorMissedText, type SecondVendorPlan, type SecondVendorRequest } from "./second-vendor.ts";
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
    ...reviewMaterial({ ticket, summary, finishCheck, evidenceMap, spec, citedTests }),
    ...(calls.length === 0 ? [] : ["", ...calls]),
    "",
    ...VERDICT_ASKED,
    ...(contradiction === undefined ? [] : ["", `You are asked again. Your verdict last time contradicted your findings: ${contradiction}. Give a verdict that matches your findings.`]),
  ].join("\n");
}

/** How every Reviewer is asked to end. */
const VERDICT_ASKED: readonly string[] = [
  `End your final message with your verdict: ${PASS_VERDICT} if the work can land as it is, or ${CHANGES_VERDICT} with a numbered list of findings above it that the Implementer can act on. Request changes only for real problems, not for taste.`,
  FINDING_MARKS,
];

/** What every Reviewer of a Ticket's pass is given to judge it by. */
interface ReviewMaterial {
  readonly ticket: Ticket;
  /** The Implementer's summary of its work. */
  readonly summary: string;
  readonly finishCheck?: FinishCheck | undefined;
  readonly evidenceMap?: EvidenceMap | undefined;
  /** The Order's approved spec, for a Verifier's fix Ticket. */
  readonly spec: readonly string[];
  readonly citedTests?: CitedTests | undefined;
}

function reviewMaterial({ ticket, summary, finishCheck, evidenceMap, spec, citedTests }: ReviewMaterial): readonly string[] {
  return [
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
  ];
}

/**
 * The prompt for a Ticket's Second-vendor Reviewer (ADR-0024). It is not Claude
 * Code, so it gets no slash command, and it reads the whole change rather than
 * one Role's side of it. What the Implementer's MCP calls were is left out:
 * that is other systems' data, and this prompt goes to another company.
 */
export function secondVendorPrompt(material: ReviewMaterial, integrationBranch: string, name: string): string {
  return [
    `You are the Second-vendor Reviewer of Ticket ${name}: ${material.ticket.title}. Another company's agent wrote this work and its own Reviewers read it too; you are here for what they are likely to miss together.`,
    "",
    `You are read-only: don't edit files, don't commit, and don't ask anything, since nobody answers. The Implementer's work is the current branch (HEAD). Review the whole change since the Integration Branch: \`git diff ${integrationBranch}...HEAD\`, with as much of the surrounding code as you need to judge it.`,
    "Look for behaviour that is wrong or missing against the Ticket, broken callers, lost or leaked data, security holes, races, and tests that would pass without the change. Confirm a finding in the code before you report it, and name the file and line.",
    "",
    ...reviewMaterial(material),
    "",
    ...VERDICT_ASKED,
  ].join("\n");
}

/** Why the round has no Second-vendor Reviewer when its Run didn't start. */
const COULD_NOT_START = "its Run couldn't start";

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
  /** The Ticket's Second-vendor Reviewer as a round starts: how to start it, why it can't review, or undefined when it gets none (second-vendor.ts). */
  readonly secondVendorFor: (ticket: TicketView) => SecondVendorPlan | undefined;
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
 *
 * A high-risk Ticket in a repo the owner allowed also gets the Second-vendor
 * Reviewer (ADR-0024). Its findings count like any Reviewer's, but it never
 * fails the attempt: when it can't review it is tried once more, and then the
 * round goes on without it and the Ticket says so.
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
    const secondVendor = deps.withoutReviewers ? undefined : deps.secondVendorFor(ticket);
    if (deps.withoutReviewers || (reviewingRoles(order, ticket).length === 0 && lenses.length === 0 && secondVendor === undefined)) {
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
    const secondVendor = deps.secondVendorFor(ticket);
    let missed: string | undefined;
    if (secondVendor !== undefined && "problem" in secondVendor) missed = secondVendor.problem;
    else if (secondVendor !== undefined) {
      const runId = await startSecondVendor(deps.order(orderId), tracked, review, secondVendor.request);
      if (runId === undefined) missed = COULD_NOT_START;
      else {
        reviewerRunIds.push(runId);
        await deps.changeTicket(deps.order(orderId), ticketId, { secondVendor: { state: "reviewing" } });
      }
    }
    reviews.set(key(order.id, ticketId), { ...review, reviewerRunIds });
    // The round started; until now a restart takes the Implementer's finish again, into this same round.
    pass.delete(key(order.id, ticketId));
    if (missed !== undefined) await withoutSecondVendor(orderId, ticketId, undefined, missed);
  }

  /** The round goes on without the Second-vendor Reviewer (its last Run, if it had one): the Ticket and its tracker Ticket say why, and the round ends if nobody else is at work. */
  async function withoutSecondVendor(orderId: string, ticketId: string, runId: string | undefined, why: string): Promise<void> {
    const reason = publicReason(why);
    const order = await deps.changeTicket(deps.order(orderId), ticketId, { secondVendor: { state: "missed", reason } });
    await comment(order, ticketId, `${secondVendorMissedText(reason)} The Ticket goes on with its other Reviewers.`);
    const review = reviews.get(key(orderId, ticketId));
    if (!review) return;
    const left = { ...review, reviewerRunIds: review.reviewerRunIds.filter((id) => id !== runId) };
    reviews.set(key(orderId, ticketId), left);
    if (!roundPending(deps.order(orderId), left)) await endRound(deps.order(orderId), ticketId, left);
  }

  /** Whether the round still waits for one of its Reviewers. */
  function roundPending(order: OrderView, review: Review): boolean {
    return review.reviewerRunIds.some((runId) => {
      const reviewer = order.runs.find((candidate) => candidate.id === runId);
      // A Reviewer that failed to start its sandbox starts again (see `retryReviewer`), and so does one that
      // finished without a verdict because its verdict contradicted its findings (see `contradicted`). A failed
      // Second-vendor Reviewer stays in the round only until its next try takes its place, or the round goes on without it.
      return reviewer !== undefined && (reviewerPending(reviewer) || secondVendorFailed(reviewer));
    });
  }

  const secondVendorFailed = (run: RunView): boolean => run.secondVendor !== undefined && run.status === "Failed";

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

  /** The review's Second-vendor Reviewer starts. Returns its Run's id, or undefined if it couldn't start. */
  function startSecondVendor(order: OrderView, tracked: Ticket, { implementerRunId, branch, summary }: Review, request: SecondVendorRequest): Promise<string | undefined> {
    const ticket = order.tickets.find((candidate) => candidate.id === tracked.id)!;
    const material = {
      ticket: tracked,
      summary,
      finishCheck: order.runs.find((run) => run.id === implementerRunId)?.finishCheck,
      evidenceMap: ticket.evidenceMap,
      // A multi-repo Order's spec tells of its other repos too, which the owner may not have allowed.
      spec: ticket.fixesVerifyingRound !== undefined && order.targetRepos.length === 1 ? specAsAgreed(order) : [],
      citedTests: ticket.citedTests,
    };
    return deps.startReviewer(
      order,
      {
        role: SECOND_VENDOR_ROLE,
        ticketId: tracked.id,
        prompt: secondVendorPrompt(material, order.integrationBranch ?? "the default branch", ticketName(order, tracked.id)),
        secondVendor: request,
        ...(branch !== undefined && { baseBranch: branch }),
      },
      { role: SECOND_VENDOR_ROLE, ticketId: tracked.id, reviewer: true, secondVendor: request.vendor },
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
   * `contradiction`, because its verdict contradicted its findings. The
   * Second-vendor Reviewer starts as the owner's Settings have it now, and
   * when it can't, the round goes on without it.
   */
  async function startReviewerAgain(orderId: string, ticketId: string, previousRunId: string, contradiction?: string): Promise<void> {
    const current = () => reviews.get(key(orderId, ticketId));
    const inReview = () => deps.order(orderId).tickets.find((candidate) => candidate.id === ticketId)?.state === "InReview";
    if (!current()?.reviewerRunIds.includes(previousRunId) || !inReview()) return;
    await deps.startWhenAllowed(deps.order(orderId), async () => {
      const review = current();
      if (!review?.reviewerRunIds.includes(previousRunId) || !inReview()) return;
      const { role, secondVendor } = deps.order(orderId).runs.find((run) => run.id === previousRunId)!;
      const tracked = await published(deps.order(orderId), ticketId);
      let runId: string | undefined;
      if (secondVendor !== undefined) {
        const plan = deps.secondVendorFor(deps.order(orderId).tickets.find((candidate) => candidate.id === ticketId)!) ?? { problem: "it is no longer allowed to read this Target Repo" };
        runId = tracked && "request" in plan ? await startSecondVendor(deps.order(orderId), tracked, review, plan.request) : undefined;
        if (runId === undefined) {
          await withoutSecondVendor(orderId, ticketId, previousRunId, "problem" in plan ? plan.problem : COULD_NOT_START);
          return;
        }
      } else runId = tracked && (await startReviewer(orderId, role, tracked, review, contradiction));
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
     * Reviewer is asked again, and one whose sandbox failed starts again; a round whose Reviewers have all given their
     * verdicts ends (the work lands, or its findings go to a new Implementer
     * pass). Reviewers still at work, or starting again, carry on as they are.
     */
    async resume(orderId: string, ticketId: string): Promise<void> {
      const review = reviews.get(key(orderId, ticketId));
      if (!review) return;
      const order = deps.order(orderId);
      const reviewers = review.reviewerRunIds.map((runId) => order.runs.find((run) => run.id === runId));
      // One whose sandbox failed to start waited out a backoff that went with the factory.
      const askAgain = reviewers.filter((run) => run !== undefined && (reviewerState(run) === "starting again" || secondVendorFailed(run)));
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

    /**
     * The Second-vendor Reviewer couldn't review: its Run failed, stalled,
     * reached its budget or gave no usable verdict. That never fails the
     * attempt. It is tried once more for the same pass, unless a retry can't
     * help; then the round goes on without it.
     */
    async secondVendorFailed(order: OrderView, run: RunView, reason: string, { retry = true }: { readonly retry?: boolean } = {}): Promise<void> {
      const failed = deps.save(withRun(order, run.id, { status: "Failed", failure: reason }));
      await deps.emit({ type: "RunFailed", at: deps.now(), order: failed, runId: run.id, reason });
      const ticketId = run.ticketId!;
      const review = reviews.get(key(order.id, ticketId));
      if (!review?.reviewerRunIds.includes(run.id)) return;
      const since = failed.runs.findIndex((candidate) => candidate.id === review.implementerRunId);
      const tries = failed.runs.slice(since + 1).filter((candidate) => candidate.ticketId === ticketId && secondVendorFailed(candidate)).length;
      if (retry && tries < SECOND_VENDOR_TRIES) await startReviewerAgain(order.id, ticketId, run.id);
      else await withoutSecondVendor(order.id, ticketId, run.id, reason);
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
      if (contradiction !== undefined && run.secondVendor !== undefined) {
        await deps.failRun(run.id, `The ${reviewerName(run.role)}'s verdict contradicted its findings: ${contradiction}.`);
        return;
      }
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
      if (run.secondVendor !== undefined) await deps.changeTicket(deps.order(order.id), ticketId, { secondVendor: { state: "reviewed" } });
      const latest = deps.order(order.id);
      if (!roundPending(latest, current)) await endRound(latest, ticketId, current);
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
