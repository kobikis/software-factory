import type { ForemanContext } from "./context.ts";
import type { CommandResult, ResolveInboxItem } from "./commands.ts";
import { READY_FOR_AGENT } from "./labels.ts";
import { isDelivered, pullRequestName } from "./delivered-branches.ts";
import { localTestsBranch, orderDeliveredBranch } from "./branches.ts";
import { isLocalRepo } from "./target-repos.ts";
import { readTestCommand } from "./finish-checks.ts";
import { MERGE_GATE_RETURNS, type DeliveryRefusedItem, type InboxItem, type MergeGateItem } from "./inbox.ts";
import { LOCAL_TESTS, localTestsBlock, localTestsCheck, localTestsPhrase, localTestsText, PENDING_LOCAL_TESTS, unrunnableLocalTests } from "./local-tests.ts";
import { duration } from "./retries.ts";
import { MAX_SANDBOX_FAILURES, SANDBOX_RETRY_BACKOFF_MS } from "./sandbox-failures.ts";
import type { MergeGateView, OrderView, Surface, TicketView } from "./orders.ts";
import type { ChangeSize, Check, FinishCheckRequest, ForemanPorts, PullRequestChecks, RepoPullRequest, TestRunResult } from "./ports/index.ts";
import { orderLabel, roleLabel } from "./tickets.ts";
import { errorText, plural, usd } from "./text.ts";

/** The image the local tests run in, or why they wait for one, or why there is none. */
export type TestImage = { readonly image: string } | { readonly wait: string } | { readonly unavailable: string };

/** What the merge Gate needs from the Foreman it runs in. */
export interface MergeGateDeps extends Pick<ForemanContext, "now" | "order" | "save" | "serially" | "emit" | "post" | "openInboxItem" | "closeInboxItem" | "inbox"> {
  readonly ports: ForemanPorts;
  orders(): readonly OrderView[];
  /**
   * The sandbox image the Target Repo's tests run in now (its Repo image, or
   * the Base image), looked at just before; or why they wait for it to be
   * built, or why there is none to run in.
   */
  testImage(targetRepo: string): Promise<TestImage>;
  /** Runs `task`, in the Foreman's turn, once the Target Repo's image is there to run in. */
  whenImageReady(targetRepo: string, task: () => Promise<void>): void;
  /** Dispatches Ready Tickets across every building Order. */
  reconcile(): Promise<void>;
  /** Runs `task` after `delayMs`, in turn with the Foreman's commands and Run events. */
  later(delayMs: number, task: () => Promise<void>): void;
  /** Replaces an open Inbox item with `item`, its newer self, on every Surface. */
  updateInboxItem(item: InboxItem): Promise<void>;
  /** Back to Building by way of Ticketing: a PM Run cuts the owner's comment into more Tickets for the Order. */
  ticketFeedback(order: OrderView, comment: string): Promise<void>;
  /** Back to Grilling with the owner's comment, so the spec Gate runs again. */
  regrill(order: OrderView, comment: string): Promise<void>;
  /** The Order's code reached main, so its Target Repo has room for a waiting Order. */
  repoFreed(targetRepo: string): Promise<void>;
  /** The Order's PR merged into main (or the owner merged its Delivered branch): its Retro starts. */
  merged(orderId: string): Promise<void>;
  /** Abandons the Order, as the owner chose on a Surface. */
  abandon(order: OrderView, from: Surface): Promise<void>;
}

/** How often the Foreman reads a PR's pending Checks. */
export const CHECKS_POLL_MS = 30_000;
/** After this long the Gate opens anyway, showing the Checks still pending. */
export const CHECKS_TIMEOUT_MS = 60 * 60_000;
/**
 * How long after a push the Gate waits, on a host that registers CI late
 * (GitHub), before it trusts the pushed commit's Checks as the whole set: an
 * empty rollup, or one holding only a status that doesn't depend on the
 * commit, isn't a pass.
 */
export const CHECKS_SETTLE_MS = 90_000;

/** How long a refused delivery waits before each next try: 1, 2 and 5 minutes, then every 15. */
export const DELIVERY_RETRY_MINUTES: readonly number[] = [1, 2, 5, 15];

/** The wait after the `tries`th refused delivery in a row. */
export function deliveryRetryBackoffMs(tries: number): number {
  return DELIVERY_RETRY_MINUTES[Math.min(tries, DELIVERY_RETRY_MINUTES.length) - 1]! * 60_000;
}

/** The title of the Ticket filed when main conflicts with the Integration Branch. */
export const MERGE_MAIN_TITLE = "Merge main into the Integration Branch";

/** What the Order merges as: its spec's title, or else its request. */
function titleOf(order: OrderView): string {
  return order.spec?.title ?? order.request;
}

/** The last Verifying round's verdicts, with its Verifier Run, boot verdict and evidence files. */
function lastVerdicts(order: OrderView): MergeGateItem["holdout"] {
  const round = [...(order.holdout?.rounds ?? [])].reverse().find((candidate) => candidate.results);
  const results = round?.results ?? [];
  return {
    passed: results.filter((result) => result.passed).length,
    scenarioCount: results.length,
    results,
    ...(round?.runId !== undefined && { runId: round.runId }),
    ...(round?.boot !== undefined && { boot: round.boot }),
    ...(round?.files !== undefined && { files: round.files }),
  };
}

/** The PR's description: what the owner needs to review the Order as one change. */
function pullRequestBody(order: OrderView): string {
  const { passed, scenarioCount } = lastVerdicts(order);
  return [
    order.request,
    "",
    ...(order.spec ? [`Spec: ${order.spec.url}`, ""] : []),
    "## Tickets",
    ...order.tickets.map((ticket) => `- #${ticket.id} ${ticket.title}`),
    "",
    "## Holdout",
    `${passed} of ${scenarioCount} Holdout Scenarios pass.`,
    "",
    "## Cost",
    `${usd(order.cost.total.estimatedUsd)} estimated.`,
    "",
    "Opened by the Software Factory at the Order's merge Gate. Only the owner merges it.",
  ].join("\n");
}

/** What the conversation says once the Integration Branch is pushed to the Order's PR, or delivered into a Local repo. */
function deliveryLead(order: OrderView, pullRequest: RepoPullRequest, brought: number): string {
  const merged = brought > 0 ? `Merged ${plural(brought, "commit")} from main into the Integration Branch and ` : "";
  if (isDelivered(pullRequest)) {
    const { branch, folder } = pullRequest.delivered;
    return brought > 0 ? `${merged}delivered it as branch ${branch} in ${folder}.` : `Delivered the Integration Branch as branch ${branch} in ${folder}.`;
  }
  if (brought > 0) return `${merged}pushed it to PR #${pullRequest.number}. Waiting for its Checks.`;
  const reopened = order.mergeGate?.pullRequest.number === pullRequest.number;
  return `${reopened ? "Pushed the Integration Branch to" : "Opened"} PR #${pullRequest.number} from the Integration Branch to main. Waiting for its Checks.`;
}

function checksSummary(checks: readonly Check[]): string {
  if (checks.length === 0) return "no Checks";
  const failed = checks.filter((check) => check.state === "failed").length;
  const pending = checks.filter((check) => check.state === "pending").length;
  const parts = [`${checks.length - failed - pending} of ${checks.length} Checks pass`];
  if (failed > 0) parts.push(`${failed} failed`);
  if (pending > 0) parts.push(`${pending} still pending`);
  return parts.join(", ");
}

/**
 * The merge Gate: one PR per Order from its Integration Branch to main, opened
 * when Verifying passes. Before the Gate opens, whatever main gained since the
 * Integration Branch was cut (another Order on the repo merged) is merged in,
 * and the PR's Checks run on that. Only the owner's approval merges the PR.
 */
export function createMergeGate(deps: MergeGateDeps) {
  const { ports } = deps;
  /** Bumped whenever an Order's Gate is prepared afresh, so stale Check polls stop. */
  const generations = new Map<string, number>();
  const startedChecking = new Map<string, number>();
  /** Each Order's local tests' sandbox failures in a row, while they run again. */
  const testSandboxFailures = new Map<string, number>();
  /** The image each local tests run is running in, by Order and Gate generation, until it ends: old images in use aren't cleaned up. */
  const testImages = new Map<string, string>();

  /**
   * Why the Gate couldn't be prepared. It is tried again after a restart, and
   * a Local repo's on the timer too, so the same reason is said only once.
   */
  async function sayOnce(orderId: string, text: string): Promise<void> {
    const order = deps.order(orderId);
    if (order.conversation.at(-1)?.text !== text) await deps.post(order, { author: "Factory", text });
  }

  function withGate(order: OrderView, gate: MergeGateView): OrderView {
    return deps.save({ ...order, mergeGate: gate });
  }

  /**
   * Verifying passed (or main moved under a waiting Gate): main is merged
   * into the Integration Branch, the branch is pushed to the Order's one PR,
   * and the Gate opens once its Checks are done.
   */
  async function prepare(orderId: string): Promise<void> {
    const generation = (generations.get(orderId) ?? 0) + 1;
    generations.set(orderId, generation);
    testSandboxFailures.delete(orderId);
    const order = deps.order(orderId);
    if (order.phase !== "MergeGate") return;
    const branch = order.integrationBranch;
    if (branch === undefined) {
      await sayOnce(orderId, "There is no Integration Branch to merge.");
      return;
    }
    let brought: number;
    let head: string;
    try {
      const outcome = await ports.repo.mergeDefaultBranch(order.targetRepo, branch, `Merge main into ${branch}`);
      if (!outcome.merged) {
        await mainConflicts(orderId, outcome.conflicts);
        return;
      }
      brought = outcome.commits.length;
      head = outcome.commit;
    } catch (error) {
      await sayOnce(orderId, `Couldn't merge main into the Integration Branch: ${errorText(error)}`);
      return;
    }
    let pullRequest: RepoPullRequest;
    try {
      pullRequest = await ports.repoHost.proposeBranch({
        targetRepo: order.targetRepo,
        branch,
        title: titleOf(order),
        body: pullRequestBody(deps.order(orderId)),
        deliverAs: orderDeliveredBranch(orderId),
      });
    } catch (error) {
      if (isLocalRepo(order.targetRepo)) {
        await deliveryRefused(orderId, errorText(error));
        return;
      }
      await sayOnce(orderId, `Couldn't open the merge PR: ${errorText(error)}`);
      return;
    }
    if (isDelivered(pullRequest)) {
      await delivered(orderId, generation, pullRequest, brought);
      return;
    }
    const pushed = withGate(deps.order(orderId), { pullRequest, checks: [], checking: true, head });
    await deps.post(pushed, { author: "Factory", text: deliveryLead(order, pullRequest, brought) });
    startedChecking.set(orderId, ports.clock.now().getTime());
    await readChecks(orderId, generation);
  }

  /**
   * A Local repo's Integration Branch is delivered: the Gate opens at once,
   * its one Check, the local tests, pending while the agent runner runs them.
   */
  async function delivered(orderId: string, generation: number, pullRequest: RepoPullRequest, brought: number): Promise<void> {
    const refused = refusedItemOf(orderId);
    if (refused) await deps.closeInboxItem(refused, { outcome: "Withdrawn", comment: `Delivered ${refused.branch}.` });
    const order = deps.order(orderId);
    const test = await readTestCommand(ports.repoHost, order.targetRepo);
    const checks = [test.request ? PENDING_LOCAL_TESTS : unrunnableLocalTests(test)];
    const gated = withGate(deps.order(orderId), { pullRequest, checks, checking: false });
    await open(await deps.post(gated, { author: "Factory", text: deliveryLead(order, pullRequest, brought) }));
    if (test.request) await runLocalTests(orderId, generation, test.request);
  }

  /**
   * Has the agent runner run the Run Recipe's Test command on the Integration
   * Branch, in a sandbox with no credentials. Only the result of the Gate's
   * latest preparation counts: a new commit prepares it afresh.
   */
  async function runLocalTests(orderId: string, generation: number, test: FinishCheckRequest): Promise<void> {
    const order = deps.order(orderId);
    const ended = (result: TestRunResult) => localTestsEnded(orderId, generation, test, result);
    const chosen = await deps.testImage(order.targetRepo);
    if ("wait" in chosen) {
      // The repo's image is being built, or its build failed: the tests stay pending until it's there.
      await showLocalTests(orderId, { name: LOCAL_TESTS, state: "pending", reason: chosen.wait });
      deps.whenImageReady(order.targetRepo, async () => {
        if (generations.get(orderId) === generation && deps.order(orderId).phase === "MergeGate" && deps.order(orderId).mergeGate) {
          await runLocalTests(orderId, generation, test);
        }
      });
      return;
    }
    // No image to run them in: not the tests' doing, so they run again after a backoff, as when the sandbox fails to start.
    if ("unavailable" in chosen) return ended({ outcome: "failed", error: chosen.unavailable, sandbox: true });
    const { image } = chosen;
    const running = `${orderId} ${generation}`;
    testImages.set(running, image);
    const over = (result: TestRunResult) => {
      testImages.delete(running);
      return ended(result);
    };
    try {
      await ports.agentRunner.runTests(
        { orderId, targetRepo: order.targetRepo, branch: order.integrationBranch!, testBranch: localTestsBranch(orderId), test, image },
        (result) => deps.serially(() => over(result)),
      );
    } catch (error) {
      await over({ outcome: "failed", error: errorText(error) });
    }
  }

  /**
   * The local tests ended: the Order's Gate and its open item show how, with
   * the end of their output. A sandbox that failed to start isn't the tests'
   * doing: they stay pending and run again after a backoff, up to
   * MAX_SANDBOX_FAILURES times in a row.
   */
  async function localTestsEnded(orderId: string, generation: number, test: FinishCheckRequest, result: TestRunResult): Promise<void> {
    const current = () => generations.get(orderId) === generation && deps.order(orderId).phase === "MergeGate" && !!deps.order(orderId).mergeGate;
    if (!current()) return;
    const failures = result.sandbox === true ? (testSandboxFailures.get(orderId) ?? 0) + 1 : 0;
    testSandboxFailures.set(orderId, failures);
    if (failures > 0 && failures < MAX_SANDBOX_FAILURES) {
      const reason = `The sandbox failed to start, retrying in ${duration(SANDBOX_RETRY_BACKOFF_MS)}: ${result.error ?? "no reason given."}`;
      await showLocalTests(orderId, { name: LOCAL_TESTS, state: "pending", reason });
      await sayOnce(orderId, `The local tests' sandbox failed to start, which isn't the tests' doing: they run again in ${duration(SANDBOX_RETRY_BACKOFF_MS)}.`);
      deps.later(SANDBOX_RETRY_BACKOFF_MS, async () => {
        if (current()) await runLocalTests(orderId, generation, test);
      });
      return;
    }
    const check = localTestsCheck(test, result, failures);
    await deps.post(await showLocalTests(orderId, check), { author: "Factory", text: localTestsText(test, check) });
  }

  /** The Order's Gate and its open item show the local tests as `check`. */
  async function showLocalTests(orderId: string, check: Check): Promise<OrderView> {
    const order = deps.order(orderId);
    const updated = withGate(order, { ...order.mergeGate!, checks: [check] });
    const item = openItemOf(orderId);
    if (item) await deps.updateInboxItem({ ...item, checks: [check] });
    return updated;
  }

  /** After a restart, local tests that were running died with the runner: they run again. */
  async function rerunLocalTests(orderId: string, item: MergeGateItem): Promise<void> {
    const generation = (generations.get(orderId) ?? 0) + 1;
    generations.set(orderId, generation);
    testSandboxFailures.delete(orderId);
    const test = await readTestCommand(ports.repoHost, deps.order(orderId).targetRepo);
    if (test.request) {
      await runLocalTests(orderId, generation, test.request);
      return;
    }
    const check = unrunnableLocalTests(test);
    const order = deps.order(orderId);
    withGate(order, { ...order.mergeGate!, checks: [check] });
    await deps.updateInboxItem({ ...item, checks: [check] });
  }

  function openItemOf(orderId: string): MergeGateItem | undefined {
    return deps.inbox().find((item): item is MergeGateItem => item.kind === "MergeGate" && item.orderId === orderId);
  }

  function refusedItemOf(orderId: string): DeliveryRefusedItem | undefined {
    return deps.inbox().find((item): item is DeliveryRefusedItem => item.kind === "DeliveryRefused" && item.orderId === orderId);
  }

  /**
   * A Local repo's Integration Branch couldn't be delivered, e.g. the owner
   * has that branch checked out: the conversation says why once, the
   * DeliveryRefused item shows the last reason and the next try, and the
   * factory tries again after its backoff.
   */
  async function deliveryRefused(orderId: string, reason: string): Promise<void> {
    await sayOnce(orderId, `Couldn't deliver the Integration Branch: ${reason}`);
    const item = refusedItemOf(orderId);
    const tries = (item?.tries ?? 0) + 1;
    const backoff = deliveryRetryBackoffMs(tries);
    const nextTryAt = new Date(ports.clock.now().getTime() + backoff).toISOString();
    if (item) {
      await deps.updateInboxItem({ ...item, reason, tries, nextTryAt });
    } else {
      const branch = orderDeliveredBranch(orderId);
      await deps.openInboxItem({
        kind: "DeliveryRefused",
        orderId,
        title: `Let the factory deliver ${branch}: ${titleOf(deps.order(orderId))}`,
        branch,
        reason,
        tries,
        nextTryAt,
      });
    }
    deps.later(backoff, () => tryDeliveryAgain(orderId, tries));
  }

  /** A refused delivery's backoff is over: it is tried again, unless it was tried meanwhile or the Order moved on. */
  async function tryDeliveryAgain(orderId: string, tries: number): Promise<void> {
    if (refusedItemOf(orderId)?.tries !== tries || deps.order(orderId).phase !== "MergeGate") return;
    await prepare(orderId);
  }

  /** The owner decided on a refused delivery: Try now tries again at once (the item stays open if it is refused again); Stop abandons the Order. */
  async function resolveDeliveryRefused(item: DeliveryRefusedItem, command: ResolveInboxItem): Promise<CommandResult> {
    if (command.decision === "reject") {
      await deps.closeInboxItem(item, { outcome: "Rejected", from: command.from });
      await deps.abandon(deps.order(item.orderId), command.from);
      return { ok: true, orderId: item.orderId };
    }
    await prepare(item.orderId);
    return { ok: true, orderId: item.orderId };
  }

  /**
   * Reads the PR's Checks; while any is pending, reads them again later. Opens
   * the Gate once they are done. On a host that says which commit it read
   * them on, they count only once it reads the pushed commit, and not before
   * the settle window after the push has passed: right after a push GitHub
   * may not have registered the commit's CI yet. A read that fails tells
   * nothing, so it waits too.
   */
  async function readChecks(orderId: string, generation: number): Promise<void> {
    const order = deps.order(orderId);
    const gate = order.mergeGate;
    if (generations.get(orderId) !== generation || order.phase !== "MergeGate" || !gate?.checking) return;
    let read: PullRequestChecks | undefined;
    try {
      read = await ports.repoHost.checks(order.targetRepo, gate.pullRequest.number);
    } catch (error) {
      console.error(`Foreman could not read the Checks of Order ${orderId}`, error);
    }
    const waited = ports.clock.now().getTime() - (startedChecking.get(orderId) ?? 0);
    const onHead = read !== undefined && (read.head === undefined || gate.head === undefined || read.head === gate.head);
    const checks = onHead ? read!.checks : gate.checks;
    const settling = read?.head !== undefined && waited < CHECKS_SETTLE_MS;
    const waiting = !onHead || settling || checks.some((check) => check.state === "pending");
    if (waiting && waited < CHECKS_TIMEOUT_MS) {
      withGate(deps.order(orderId), { ...gate, checks });
      deps.later(CHECKS_POLL_MS, () => readChecks(orderId, generation));
      return;
    }
    await open(withGate(deps.order(orderId), { ...gate, checks, checking: false }));
  }

  /** How big the PR is, as the host says; the Gate opens without it when the host can't say. */
  async function sizeOf(targetRepo: string, pullRequest: RepoPullRequest): Promise<ChangeSize | undefined> {
    try {
      return await ports.repoHost.changeSize(targetRepo, pullRequest.number);
    } catch (error) {
      console.error(`Foreman could not read the size of ${pullRequestName(pullRequest)}`, error);
      return undefined;
    }
  }

  /** The Gate opens in the Inbox with everything the owner decides on. */
  async function open(order: OrderView): Promise<void> {
    const { pullRequest, checks } = order.mergeGate!;
    const text = isDelivered(pullRequest)
      ? `The merge Gate is open: ${pullRequestName(pullRequest)}, ${localTestsPhrase(checks)}. Merge it yourself with \`${pullRequest.delivered.mergeCommand}\`, then press Done (or let the factory notice).`
      : `The merge Gate is open: ${pullRequestName(pullRequest)} has ${checksSummary(checks)}.`;
    const told = await deps.post(order, { author: "Factory", text });
    const size = await sizeOf(order.targetRepo, pullRequest);
    await deps.openInboxItem({
      kind: "MergeGate",
      orderId: told.id,
      title: `Merge ${titleOf(told)} into main`,
      pullRequest,
      ...(size && { changeSize: size }),
      checks,
      holdout: lastVerdicts(told),
      cost: told.cost.total,
    });
  }

  /** Main conflicts with the Integration Branch: a Ticket to merge it in sends the Order back to Building. */
  async function mainConflicts(orderId: string, conflicts: readonly string[]): Promise<void> {
    const order = deps.order(orderId);
    const roles = order.tickets[0]?.roles ?? ["backend"];
    const body = [
      "Main gained commits that conflict with this Order's Integration Branch in:",
      ...conflicts.map((path) => `- ${path}`),
      "",
      "Merge the Target Repo's default branch from origin into your branch (`git fetch origin` then `git merge origin/<default branch>`),",
      "resolve the conflicts so both sides' intent survives, make sure the tests pass, and commit the merge.",
    ].join("\n");
    let ticket: TicketView;
    try {
      const created = await (ports.trackerFor?.(order.targetRepo) ?? ports.tracker).createTicket({
        title: MERGE_MAIN_TITLE,
        body,
        labels: [READY_FOR_AGENT, orderLabel(orderId), ...roles.map(roleLabel)],
      });
      ticket = { id: created.id, targetRepo: order.targetRepo, title: MERGE_MAIN_TITLE, roles, blockedBy: [], state: "Blocked" };
    } catch (error) {
      await deps.post(order, { author: "Factory", text: `Couldn't file the Ticket to merge main in: ${errorText(error)}` });
      return;
    }
    const latest = deps.order(orderId);
    const building = deps.save({ ...latest, phase: "Building", tickets: [...latest.tickets, ticket] });
    await deps.emit({ type: "OrderPhaseChanged", at: deps.now(), order: building });
    await deps.post(building, {
      author: "Factory",
      text: `Main conflicts with the Integration Branch in ${conflicts.join(", ")}. Filed Ticket #${ticket.id} to merge it in and went back to Building.`,
    });
    await deps.reconcile();
  }

  /**
   * The owner decided. Approve merges the PR into main (a Delivered branch the
   * owner merged themselves, so Done only closes the item); the Order moves on
   * to Retro and every other Order waiting at a Gate on the repo takes in the
   * new main. Reject goes back to Building or to Grilling, as the owner chose.
   */
  async function resolve(item: MergeGateItem, command: ResolveInboxItem): Promise<CommandResult> {
    const order = deps.order(item.orderId);
    if (command.decision === "approve") {
      // A Local repo's Done waits for its local tests to pass, as a failed GitHub Check keeps a PR from merging.
      const blocked = isDelivered(item.pullRequest) ? localTestsBlock(item.checks) : undefined;
      if (blocked !== undefined) return { ok: false, error: blocked };
      return approved(item, command.from);
    }
    const comment = typeof command.comment === "string" ? command.comment.trim() : "";
    if (comment === "") return { ok: false, error: "Rejecting needs a comment saying what to change." };
    const backTo = MERGE_GATE_RETURNS.find((choice) => choice === command.backTo);
    if (backTo === undefined) {
      return { ok: false, error: "Rejecting the merge Gate needs a choice: back to Building or back to Grilling." };
    }
    await deps.closeInboxItem(item, { outcome: "Rejected", from: command.from, comment, backTo });
    // A rejected Delivered branch is deleted from the owner's folder; the reworked Integration Branch is delivered afresh.
    if (isDelivered(item.pullRequest)) {
      try {
        await ports.repoHost.closePullRequest(order.targetRepo, item.pullRequest.number, `Rejected in the factory's Inbox: ${comment}`);
      } catch (error) {
        await deps.post(order, { author: "Factory", text: `Couldn't delete ${pullRequestName(item.pullRequest)}: ${errorText(error)}` });
      }
    }
    const commented = await deps.post(order, { author: "Owner", text: comment, from: command.from });
    if (backTo === "Building") await deps.ticketFeedback(commented, comment);
    else await deps.regrill(commented, comment);
    return { ok: true, orderId: order.id };
  }

  /**
   * The Order's work reached main: by merging its PR, or because the owner
   * merged its Delivered branch (pressing Done on a Surface, or seen by the
   * factory, with no Surface).
   */
  async function approved(item: MergeGateItem, from?: Surface): Promise<CommandResult> {
    const order = deps.order(item.orderId);
    const delivered = isDelivered(item.pullRequest);
    if (!delivered) {
      try {
        await ports.repoHost.mergePullRequest(order.targetRepo, item.pullRequest.number);
      } catch (error) {
        return { ok: false, error: `Couldn't merge PR #${item.pullRequest.number}: ${errorText(error)}` };
      }
    }
    const surface = from === undefined ? {} : { from };
    await deps.closeInboxItem(item, { outcome: "Approved", ...surface });
    const merged = deps.save({ ...deps.order(order.id), phase: "Retro" });
    await deps.emit({ type: "OrderPhaseChanged", at: deps.now(), order: merged });
    const name = pullRequestName(item.pullRequest);
    const text = `${name[0]!.toUpperCase()}${name.slice(1)} is merged into main.`;
    await deps.post(merged, { author: "Factory", text, ...surface });
    await mainMoved(merged, from);
    // Until each repo merges at its own Gate (#210), the one Gate's merge frees the Order's place in each.
    for (const targetRepo of merged.targetRepos) await deps.repoFreed(targetRepo);
    await deps.merged(merged.id);
    return { ok: true, orderId: order.id };
  }

  /** Main moved: every other Order on the repo at its merge Gate merges it in and runs its Checks again. */
  async function mainMoved(merged: OrderView, from?: Surface): Promise<void> {
    const waiting = deps
      .orders()
      .filter((other) => other.id !== merged.id && other.targetRepo === merged.targetRepo && other.phase === "MergeGate");
    for (const other of waiting) {
      const item = openItemOf(other.id);
      if (item) {
        await deps.closeInboxItem(item, {
          outcome: "Withdrawn",
          ...(from && { from }),
          comment: "Main moved: the Order takes it in and runs its Checks again first.",
        });
      }
      await prepare(other.id);
    }
  }

  /** An abandoned Order's PR is closed, unmerged. */
  async function abandoned(order: OrderView, from: Surface): Promise<void> {
    generations.set(order.id, (generations.get(order.id) ?? 0) + 1);
    const gate = order.mergeGate;
    if (!gate) return;
    try {
      await ports.repoHost.closePullRequest(order.targetRepo, gate.pullRequest.number, `The Order was abandoned from the ${from === "ui" ? "UI" : "Slack"}.`);
    } catch (error) {
      console.error(`Foreman could not close the merge PR of Order ${order.id}`, error);
    }
  }

  /**
   * After a restart, for an Order at its merge Gate: reading its Checks goes
   * on where it stopped, within the same hour; a Gate that never opened, and
   * isn't waiting on Checks, is prepared again (pushing an unchanged branch
   * to its open PR changes nothing). An open Gate stays as it was.
   */
  async function recover(orderId: string): Promise<void> {
    const order = deps.order(orderId);
    if (order.phase !== "MergeGate") return;
    const item = openItemOf(orderId);
    if (item) {
      if (isDelivered(item.pullRequest) && item.checks.some((check) => check.state === "pending")) await rerunLocalTests(orderId, item);
      return;
    }
    const refused = refusedItemOf(orderId);
    if (refused) {
      const wait = Math.max(0, Date.parse(refused.nextTryAt) - ports.clock.now().getTime());
      deps.later(wait, () => tryDeliveryAgain(orderId, refused.tries));
      return;
    }
    if (!order.mergeGate?.checking) {
      await prepare(orderId);
      return;
    }
    const generation = (generations.get(orderId) ?? 0) + 1;
    generations.set(orderId, generation);
    if (!startedChecking.has(orderId)) startedChecking.set(orderId, ports.clock.now().getTime());
    await readChecks(orderId, generation);
  }

  /**
   * On the Foreman's timer: a Local repo's Order at its merge Gate whose
   * Gate couldn't be prepared (say, main couldn't be merged in) tries again.
   * A refused delivery waits out its own backoff instead.
   */
  async function retryDeliveries(): Promise<void> {
    for (const order of deps.orders()) {
      if (order.phase !== "MergeGate" || !isLocalRepo(order.targetRepo) || order.mergeGate?.checking) continue;
      // A refused delivery waits out its own backoff.
      if (openItemOf(order.id) || refusedItemOf(order.id)) continue;
      await prepare(order.id);
    }
  }

  return {
    prepare,
    resolve,
    approved,
    /** The sandbox images the local tests run in now. */
    imagesInUse(): readonly string[] {
      return [...testImages.values()];
    },
    retryDeliveries,
    resolveDeliveryRefused,
    abandoned,
    recover,
    /** What to keep across a restart: when each Order started waiting for its Checks. */
    snapshot(): MergeGateState {
      return { startedChecking: [...startedChecking] };
    },
    restore(state: MergeGateState): void {
      for (const [orderId, at] of state.startedChecking) startedChecking.set(orderId, at);
    },
  };
}

export type MergeGate = ReturnType<typeof createMergeGate>;

/** The merge Gate's part of the factory's checkpoint. */
export interface MergeGateState {
  /** When each Order started waiting for its Checks, in milliseconds. */
  readonly startedChecking: readonly (readonly [string, number])[];
}
