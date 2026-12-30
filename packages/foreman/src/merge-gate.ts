import type { ForemanContext } from "./context.ts";
import { countScenarios } from "./inbox-view.ts";
import type { CommandResult, ResolveInboxItem } from "./commands.ts";
import { READY_FOR_AGENT } from "./labels.ts";
import { isDelivered, pullRequestName } from "./delivered-branches.ts";
import { localTestsBranch, orderDeliveredBranch } from "./branches.ts";
import { isLocalRepo } from "./target-repos.ts";
import { readTestCommand } from "./finish-checks.ts";
import { MERGE_GATE_RETURNS, type DeliveryRefusedItem, type InboxItem, type MergeGateItem, type PostMergeChecksItem } from "./inbox.ts";
import { LOCAL_TESTS, localTestsBlock, localTestsCheck, localTestsPhrase, localTestsText, PENDING_LOCAL_TESTS, unrunnableLocalTests } from "./local-tests.ts";
import { duration } from "./retries.ts";
import { CHECKS_POLL_MS, CHECKS_SETTLE_MS, CHECKS_TIMEOUT_MS, createBehindMerges } from "./behind-merges.ts";
import { MAX_SANDBOX_FAILURES, SANDBOX_RETRY_BACKOFF_MS } from "./sandbox-failures.ts";
import type { MergeGateView, OrderView, RepoMergeGateView, Surface, TicketView } from "./orders.ts";
import { readDiffCheckSettings } from "./diff-checks.ts";
import { lookHereFirst, lookHereFirstSection, type LookHere } from "./look-here-first.ts";
import { lastVerifiedRound } from "./orders.ts";
import type { ChangeSize, Check, FinishCheckRequest, ForemanPorts, PullRequestChecks, RepoPullRequest, TestRunResult } from "./ports/index.ts";
import { orderLabel, roleLabel } from "./tickets.ts";
import { errorText, plural, usd } from "./text.ts";
import { gateDependencies, gateWaitsFor, hasRepoGates, mergeGateIn, repoGateOf, repoMerged, waitsForText } from "./repo-gates.ts";
import { orderTicketId, ticketName, trackerTicketId } from "./ticket-ids.ts";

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
  /**
   * Back to Building by way of Ticketing: a PM Run cuts the owner's comment
   * into more Tickets for the Order; with `targetRepo` (a multi-repo Order's
   * rejected Gate), Tickets in that repo only.
   */
  ticketFeedback(order: OrderView, comment: string, targetRepo?: string): Promise<void>;
  /** Back to Grilling with the owner's comment, so the spec Gate runs again. */
  regrill(order: OrderView, comment: string): Promise<void>;
  /** The Order's code reached the repo's main (or it had nothing to merge there), so the repo has room for a waiting Order. */
  repoFreed(targetRepo: string): Promise<void>;
  /** The Order's PR merged into main (or the owner merged its Delivered branch), every repo's for a multi-repo Order: its Retro starts. */
  merged(orderId: string): Promise<void>;
  /** Abandons the Order, as the owner chose on a Surface. */
  abandon(order: OrderView, from: Surface): Promise<void>;
}

export { CHECKS_POLL_MS, CHECKS_SETTLE_MS, CHECKS_TIMEOUT_MS };

/** How long a refused delivery waits before each next try: 1, 2 and 5 minutes, then every 15. */
export const DELIVERY_RETRY_MINUTES: readonly number[] = [1, 2, 5, 15];

/** The wait after the `tries`th refused delivery in a row. */
export function deliveryRetryBackoffMs(tries: number): number {
  return DELIVERY_RETRY_MINUTES[Math.min(tries, DELIVERY_RETRY_MINUTES.length) - 1]! * 60_000;
}

/** The title of the Ticket filed when main conflicts with the Integration Branch. */
/** How long a multi-repo Order's GitHub Gate that couldn't be prepared (main not merged in, its PR not opened) waits to try again. */
export const PREPARE_RETRY_MS = 5 * 60_000;
export const MERGE_MAIN_TITLE = "Merge main into the Integration Branch";

/** What the Order merges as: its spec's title, or else its request. */
function titleOf(order: OrderView): string {
  return order.spec?.title ?? order.request;
}

/** The last Verifying round's verdicts, with its Verifier Run, boot verdict and evidence files. */
function lastVerdicts(order: OrderView): MergeGateItem["holdout"] {
  const round = lastVerifiedRound(order);
  const results = round?.results ?? [];
  return {
    ...countScenarios(results),
    results,
    ...(round?.runId !== undefined && { runId: round.runId }),
    ...(round?.boot !== undefined && { boot: round.boot }),
    ...(round?.files !== undefined && { files: round.files }),
  };
}

/**
 * The PR's description: what deserves the owner's attention first, then what
 * they need to review the Order as one change. A multi-repo Order's PR lists the repo's own Tickets, by their
 * numbers in its tracker, and names the Order's other repos.
 */
function pullRequestBody(order: OrderView, targetRepo: string, lookFirst: readonly LookHere[]): string {
  const { passed, scenarioCount, outdated } = lastVerdicts(order);
  const multi = hasRepoGates(order);
  const tickets = multi ? order.tickets.filter((ticket) => ticket.targetRepo === targetRepo) : order.tickets;
  const others = order.targetRepos.filter((repo) => repo !== targetRepo);
  return [
    ...lookHereFirstSection(lookFirst),
    order.request,
    "",
    ...(order.spec ? [`Spec: ${order.spec.url}`, ""] : []),
    ...(multi ? [`One of the Order's ${order.targetRepos.length} Target Repos; it also changes ${others.join(", ")}, each merged at its own Gate.`, ""] : []),
    "## Tickets",
    ...tickets.map((ticket) => `- #${multi ? trackerTicketId(ticket.id) : ticket.id} ${ticket.title}`),
    "",
    "## Holdout",
    `${passed} of ${scenarioCount} Holdout Scenarios pass.${outdated === undefined ? "" : ` ${outdated} more from earlier Orders ${outdated === 1 ? "is" : "are"} outdated.`}`,
    "",
    "## Cost",
    `${usd(order.cost.total.estimatedUsd)} estimated.`,
    "",
    "Opened by the Software Factory at the Order's merge Gate. Only the owner merges it.",
  ].join("\n");
}

/** What the conversation says once the Integration Branch is pushed to the Order's PR, or delivered into a Local repo. */
function deliveryLead(order: OrderView, targetRepo: string, pullRequest: RepoPullRequest, brought: number): string {
  const merged = brought > 0 ? `Merged ${plural(brought, "commit")} from main into the Integration Branch and ` : "";
  if (isDelivered(pullRequest)) {
    const { branch, folder } = pullRequest.delivered;
    return brought > 0 ? `${merged}delivered it as branch ${branch} in ${folder}.` : `Delivered the Integration Branch as branch ${branch} in ${folder}.`;
  }
  if (brought > 0) return `${merged}pushed it to PR #${pullRequest.number}. Waiting for its Checks.`;
  const reopened = mergeGateIn(order, targetRepo)?.pullRequest.number === pullRequest.number;
  return `${reopened ? "Pushed the Integration Branch to" : "Opened"} PR #${pullRequest.number} from the Integration Branch to main. Waiting for its Checks.`;
}

/** What the conversation says about one repo's Gate: a multi-repo Order's messages name the repo first. */
function about(order: OrderView, targetRepo: string, text: string): string {
  return hasRepoGates(order) ? `${targetRepo}: ${text}` : text;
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
 *
 * A multi-repo Order has a Gate per Target Repo (#210), each with its own PR.
 * A repo's Gate opens once every repo it depends on (through cross-repo
 * blockers) has merged and passed its Checks on main; repos with no
 * dependency between them open theirs independently. The Order goes on to
 * its Retro once every repo has merged.
 */
export function createMergeGate(deps: MergeGateDeps) {
  const { ports } = deps;
  /** Bumped whenever a Gate is prepared afresh, so stale Check polls stop. Keyed by `keyOf`. */
  const generations = new Map<string, number>();
  const startedChecking = new Map<string, number>();
  /** When each merged repo started waiting for its Checks on main, by `afterKeyOf`. */
  const startedAfterMerge = new Map<string, number>();
  /** Each Gate's local tests' sandbox failures in a row, while they run again. */
  const testSandboxFailures = new Map<string, number>();
  /** The image each local tests run is running in, by Gate and generation, until it ends: old images in use aren't cleaned up. */
  const testImages = new Map<string, string>();
  /** Approved PRs that were behind main, brought up to date and waiting for their Checks before they merge. */
  const behindMerges = createBehindMerges({ ...deps, ports, order: (id) => deps.order(id) });

  /** A Gate's key in the maps above: a one-repo Order's id, as always; `<order> <repo>` for a multi-repo Order's. */
  function keyOf(orderId: string, targetRepo: string): string {
    return hasRepoGates(deps.order(orderId)) ? `${orderId} ${targetRepo}` : orderId;
  }

  /** A merged repo's Checks on main, keyed apart from its Gate. */
  function afterKeyOf(orderId: string, targetRepo: string): string {
    return `${orderId} ${targetRepo} merged`;
  }

  function nextGeneration(key: string): number {
    const generation = (generations.get(key) ?? 0) + 1;
    generations.set(key, generation);
    return generation;
  }

  /**
   * Why the Gate couldn't be prepared. It is tried again after a restart, and
   * a Local repo's on the timer too, so the same reason is said only once.
   */
  async function sayOnce(orderId: string, text: string): Promise<void> {
    const order = deps.order(orderId);
    if (order.conversation.at(-1)?.text !== text) await deps.post(order, { author: "Factory", text });
  }

  /** The repo's Gate in a multi-repo Order changed by `update` (a Gate not planned yet starts out waiting). */
  function withRepoGate(order: OrderView, targetRepo: string, update: (gate: RepoMergeGateView) => RepoMergeGateView): OrderView {
    const mergeGates = order.targetRepos.map((repo) => {
      const gate = repoGateOf(order, repo) ?? { targetRepo: repo, state: "waiting" as const };
      return repo === targetRepo ? update(gate) : gate;
    });
    return deps.save({ ...order, mergeGates });
  }

  /** The repo's PR and its Checks: a one-repo Order's one Gate, or the repo's open Gate in a multi-repo Order. */
  function withGate(order: OrderView, targetRepo: string, gate: MergeGateView): OrderView {
    if (!hasRepoGates(order)) return deps.save({ ...order, mergeGate: gate });
    return withRepoGate(order, targetRepo, ({ waitsFor: _, ...current }) => ({ ...current, state: "open", mergeGate: gate }));
  }

  /** True while the repo's Gate is due and not merged: being prepared, reading its Checks, or open in the Inbox. */
  function atGate(order: OrderView, targetRepo: string): boolean {
    if (order.phase !== "MergeGate") return false;
    return hasRepoGates(order) ? repoGateOf(order, targetRepo)?.state === "open" : order.targetRepo === targetRepo;
  }

  /** The repos whose Gates wait for `targetRepo`'s merge, in the Order's repo order. */
  function dependentsOf(order: OrderView, targetRepo: string): string[] {
    const after = gateDependencies(order);
    return order.targetRepos.filter((repo) => after.get(repo)?.has(targetRepo));
  }

  /**
   * Verifying passed (or main moved under a waiting Gate): main is merged
   * into the Integration Branch, the branch is pushed to the Order's one PR,
   * and the Gate opens once its Checks are done. A multi-repo Order's Gates
   * that are due are prepared so, each in its repo; the others wait.
   */
  async function prepare(orderId: string): Promise<void> {
    const order = deps.order(orderId);
    if (!hasRepoGates(order)) {
      await prepareRepo(orderId, order.targetRepo);
      return;
    }
    await resumeAfterMerge(orderId);
    await advance(orderId);
  }

  /**
   * Back at its Gates after going back to Building: a merged repo's Checks
   * on main that were still being read are read again, and failed ones are
   * put in front of the owner again (both stopped when the Order left).
   */
  async function resumeAfterMerge(orderId: string): Promise<void> {
    for (const gate of deps.order(orderId).mergeGates ?? []) {
      if (gate.state !== "merged") continue;
      if (gate.afterMerge?.state === "checking") await readAfterMerge(orderId, gate.targetRepo, nextGeneration(afterKeyOf(orderId, gate.targetRepo)));
      if (gate.afterMerge?.state === "failed" && !afterMergeItemOf(orderId, gate.targetRepo)) await askAfterMerge(orderId, gate.targetRepo);
    }
  }

  /**
   * A multi-repo Order's Gates move on: each repo that is due and not yet
   * prepared is prepared; one the Order changed nothing in has no Gate and
   * frees its place; the rest wait, saying what for.
   */
  async function advance(orderId: string): Promise<void> {
    for (const targetRepo of deps.order(orderId).targetRepos) {
      const order = deps.order(orderId);
      if (order.phase !== "MergeGate") return;
      const gate = repoGateOf(order, targetRepo);
      if (gate !== undefined && gate.state !== "waiting") continue;
      const nothing = await nothingToMerge(order, targetRepo);
      if (nothing !== undefined) {
        const unchanged = withRepoGate(order, targetRepo, () => ({ targetRepo, state: "unchanged" }));
        await deps.post(unchanged, { author: "Factory", text: nothing });
        await deps.repoFreed(targetRepo);
        continue;
      }
      const waitsFor = gateWaitsFor(order, targetRepo);
      if (waitsFor.length > 0) {
        if (gate?.waitsFor?.join() === waitsFor.join()) continue;
        const waiting = withRepoGate(order, targetRepo, (current) => ({ ...current, state: "waiting", waitsFor }));
        await deps.post(waiting, { author: "Factory", text: `${targetRepo}'s merge Gate waits for ${waitsForText(waitsFor)}.` });
        continue;
      }
      withRepoGate(order, targetRepo, ({ waitsFor: _, ...current }) => ({ ...current, state: "open" }));
      await prepareRepo(orderId, targetRepo);
    }
  }

  /**
   * Why a multi-repo Order's repo has nothing to merge, if so: it has no
   * Tickets, or none of them landed a commit on its Integration Branch (each
   * ended without a change). Undefined if it has, or if its branch couldn't
   * be read (its Gate is prepared, and says what went wrong).
   */
  async function nothingToMerge(order: OrderView, targetRepo: string): Promise<string | undefined> {
    if (!order.tickets.some((ticket) => ticket.targetRepo === targetRepo)) return `The Order changed nothing in ${targetRepo}, so it has no merge Gate there.`;
    if (order.integrationBranch === undefined) return undefined;
    try {
      if ((await ports.repo.log(targetRepo, order.integrationBranch)).length > 0) return undefined;
    } catch {
      return undefined;
    }
    return `None of the Order's Tickets in ${targetRepo} landed a commit, so it has no merge Gate there.`;
  }

  /** Prepares the repo's Gate: main merged into its Integration Branch, which is pushed to its PR (or delivered). */
  async function prepareRepo(orderId: string, targetRepo: string): Promise<void> {
    const key = keyOf(orderId, targetRepo);
    const generation = nextGeneration(key);
    testSandboxFailures.delete(key);
    const order = deps.order(orderId);
    if (!atGate(order, targetRepo)) return;
    const branch = order.integrationBranch;
    if (branch === undefined) {
      await sayOnce(orderId, "There is no Integration Branch to merge.");
      return;
    }
    let brought: number;
    let head: string;
    try {
      const outcome = await ports.repo.mergeDefaultBranch(targetRepo, branch, `Merge main into ${branch}`);
      if (!outcome.merged) {
        await mainConflicts(orderId, targetRepo, outcome.conflicts);
        return;
      }
      brought = outcome.commits.length;
      head = outcome.commit;
    } catch (error) {
      await couldNotPrepare(orderId, targetRepo, generation, `Couldn't merge main into the Integration Branch: ${errorText(error)}`);
      return;
    }
    let pullRequest: RepoPullRequest;
    try {
      pullRequest = await ports.repoHost.proposeBranch({
        targetRepo,
        branch,
        title: titleOf(order),
        body: pullRequestBody(deps.order(orderId), targetRepo, await lookFirst(deps.order(orderId), targetRepo)),
        deliverAs: orderDeliveredBranch(orderId),
      });
    } catch (error) {
      if (isLocalRepo(targetRepo)) {
        await deliveryRefused(orderId, targetRepo, errorText(error));
        return;
      }
      await couldNotPrepare(orderId, targetRepo, generation, `Couldn't open the merge PR: ${errorText(error)}`);
      return;
    }
    if (isDelivered(pullRequest)) {
      await delivered(orderId, targetRepo, generation, pullRequest, brought);
      return;
    }
    const pushed = withGate(deps.order(orderId), targetRepo, { pullRequest, checks: [], checking: true, head });
    await deps.post(pushed, { author: "Factory", text: about(order, targetRepo, deliveryLead(order, targetRepo, pullRequest, brought)) });
    startedChecking.set(key, ports.clock.now().getTime());
    await readChecks(orderId, targetRepo, generation);
  }

  /**
   * The repo's Gate couldn't be prepared, for `why`. A multi-repo Order's
   * GitHub Gate tries again after PREPARE_RETRY_MS while nothing else
   * prepared it, so the Order doesn't wait on a Gate with no PR (a Local
   * repo's is tried again on the Foreman's timer; a one-repo Order's after a
   * restart, as before).
   */
  async function couldNotPrepare(orderId: string, targetRepo: string, generation: number, why: string): Promise<void> {
    const order = deps.order(orderId);
    if (!hasRepoGates(order) || isLocalRepo(targetRepo)) {
      await sayOnce(orderId, about(order, targetRepo, why));
      return;
    }
    await sayOnce(orderId, about(order, targetRepo, `${why} It's tried again in ${duration(PREPARE_RETRY_MS)}.`));
    deps.later(PREPARE_RETRY_MS, async () => {
      if (generations.get(keyOf(orderId, targetRepo)) === generation && atGate(deps.order(orderId), targetRepo)) await prepareRepo(orderId, targetRepo);
    });
  }

  /**
   * A Local repo's Integration Branch is delivered: the Gate opens at once,
   * its one Check, the local tests, pending while the agent runner runs them.
   */
  async function delivered(orderId: string, targetRepo: string, generation: number, pullRequest: RepoPullRequest, brought: number): Promise<void> {
    const refused = refusedItemOf(orderId, targetRepo);
    if (refused) await deps.closeInboxItem(refused, { outcome: "Withdrawn", comment: `Delivered ${refused.branch}.` });
    const order = deps.order(orderId);
    const test = await readTestCommand(ports.repoHost, targetRepo);
    const checks = [test.request ? PENDING_LOCAL_TESTS : unrunnableLocalTests(test)];
    const gated = withGate(deps.order(orderId), targetRepo, { pullRequest, checks, checking: false });
    await open(await deps.post(gated, { author: "Factory", text: about(order, targetRepo, deliveryLead(order, targetRepo, pullRequest, brought)) }), targetRepo);
    if (test.request) await runLocalTests(orderId, targetRepo, generation, test.request);
  }

  /** True while the repo's Gate is still the one prepared as `generation`, and has its PR. */
  function stillCurrent(orderId: string, targetRepo: string, generation: number): boolean {
    const order = deps.order(orderId);
    return generations.get(keyOf(orderId, targetRepo)) === generation && atGate(order, targetRepo) && !!mergeGateIn(order, targetRepo);
  }

  /**
   * Has the agent runner run the Run Recipe's Test command on the Integration
   * Branch, in a sandbox with no credentials, its Lint first when it has one. Only the result of the Gate's
   * latest preparation counts: a new commit prepares it afresh.
   */
  async function runLocalTests(orderId: string, targetRepo: string, generation: number, test: FinishCheckRequest): Promise<void> {
    const order = deps.order(orderId);
    const ended = (result: TestRunResult) => localTestsEnded(orderId, targetRepo, generation, test, result);
    const chosen = await deps.testImage(targetRepo);
    if ("wait" in chosen) {
      // The repo's image is being built, or its build failed: the tests stay pending until it's there.
      await showLocalTests(orderId, targetRepo, { name: LOCAL_TESTS, state: "pending", reason: chosen.wait });
      deps.whenImageReady(targetRepo, async () => {
        if (stillCurrent(orderId, targetRepo, generation)) await runLocalTests(orderId, targetRepo, generation, test);
      });
      return;
    }
    // No image to run them in: not the tests' doing, so they run again after a backoff, as when the sandbox fails to start.
    if ("unavailable" in chosen) return ended({ outcome: "failed", error: chosen.unavailable, sandbox: true });
    const { image } = chosen;
    const running = `${keyOf(orderId, targetRepo)} ${generation}`;
    testImages.set(running, image);
    const over = (result: TestRunResult) => {
      testImages.delete(running);
      return ended(result);
    };
    try {
      await ports.agentRunner.runTests(
        { orderId, targetRepo, branch: order.integrationBranch!, testBranch: localTestsBranch(orderId), test, image, ...(test.lint !== undefined && { lint: test.lint }) },
        (result) => deps.serially(() => over(result)),
      );
    } catch (error) {
      await over({ outcome: "failed", error: errorText(error) });
    }
  }

  /**
   * The local tests ended: the Gate and its open item show how, with the end
   * of their output. A sandbox that failed to start isn't the tests' doing:
   * they stay pending and run again after a backoff, up to
   * MAX_SANDBOX_FAILURES times in a row.
   */
  async function localTestsEnded(orderId: string, targetRepo: string, generation: number, test: FinishCheckRequest, result: TestRunResult): Promise<void> {
    const current = () => stillCurrent(orderId, targetRepo, generation);
    if (!current()) return;
    const key = keyOf(orderId, targetRepo);
    const failures = result.sandbox === true ? (testSandboxFailures.get(key) ?? 0) + 1 : 0;
    testSandboxFailures.set(key, failures);
    if (failures > 0 && failures < MAX_SANDBOX_FAILURES) {
      const reason = `The sandbox failed to start, retrying in ${duration(SANDBOX_RETRY_BACKOFF_MS)}: ${result.error ?? "no reason given."}`;
      await showLocalTests(orderId, targetRepo, { name: LOCAL_TESTS, state: "pending", reason });
      await sayOnce(
        orderId,
        about(deps.order(orderId), targetRepo, `The local tests' sandbox failed to start, which isn't the tests' doing: they run again in ${duration(SANDBOX_RETRY_BACKOFF_MS)}.`),
      );
      deps.later(SANDBOX_RETRY_BACKOFF_MS, async () => {
        if (current()) await runLocalTests(orderId, targetRepo, generation, test);
      });
      return;
    }
    const check = localTestsCheck(test, result, failures);
    const shown = await showLocalTests(orderId, targetRepo, check);
    await deps.post(shown, { author: "Factory", text: about(shown, targetRepo, localTestsText(test, check, result.lint)) });
  }

  /** The repo's Gate and its open item show the local tests as `check`. */
  async function showLocalTests(orderId: string, targetRepo: string, check: Check): Promise<OrderView> {
    const order = deps.order(orderId);
    const updated = withGate(order, targetRepo, { ...mergeGateIn(order, targetRepo)!, checks: [check] });
    const item = openItemOf(orderId, targetRepo);
    if (item) await deps.updateInboxItem({ ...item, checks: [check] });
    return updated;
  }

  /** The PR's branch moved to `head` while the Gate was open: the Gate and its open item are about that commit from now on. */
  async function headMoved(orderId: string, targetRepo: string, head: string, checks: readonly Check[]): Promise<void> {
    const order = deps.order(orderId);
    const gate = mergeGateIn(order, targetRepo);
    if (!gate) return;
    withGate(order, targetRepo, { ...gate, head, checks });
    const item = openItemOf(orderId, targetRepo);
    if (item) await deps.updateInboxItem({ ...item, checks });
  }

  /** After a restart, local tests that were running died with the runner: they run again. */
  async function rerunLocalTests(orderId: string, targetRepo: string, item: MergeGateItem): Promise<void> {
    const key = keyOf(orderId, targetRepo);
    const generation = nextGeneration(key);
    testSandboxFailures.delete(key);
    const test = await readTestCommand(ports.repoHost, targetRepo);
    if (test.request) {
      await runLocalTests(orderId, targetRepo, generation, test.request);
      return;
    }
    const check = unrunnableLocalTests(test);
    const order = deps.order(orderId);
    withGate(order, targetRepo, { ...mergeGateIn(order, targetRepo)!, checks: [check] });
    await deps.updateInboxItem({ ...item, checks: [check] });
  }

  /** The repo's open merge Gate item: a one-repo Order's item names no repo. */
  function openItemOf(orderId: string, targetRepo: string): MergeGateItem | undefined {
    return deps
      .inbox()
      .find((item): item is MergeGateItem => item.kind === "MergeGate" && item.orderId === orderId && (item.targetRepo ?? targetRepo) === targetRepo);
  }

  function afterMergeItemOf(orderId: string, targetRepo: string): PostMergeChecksItem | undefined {
    return deps
      .inbox()
      .find((item): item is PostMergeChecksItem => item.kind === "PostMergeChecks" && item.orderId === orderId && item.targetRepo === targetRepo);
  }

  function refusedItemOf(orderId: string, targetRepo: string): DeliveryRefusedItem | undefined {
    return deps
      .inbox()
      .find((item): item is DeliveryRefusedItem => item.kind === "DeliveryRefused" && item.orderId === orderId && (item.targetRepo ?? targetRepo) === targetRepo);
  }

  /**
   * A Local repo's Integration Branch couldn't be delivered, e.g. the owner
   * has that branch checked out: the conversation says why once, the
   * DeliveryRefused item shows the last reason and the next try, and the
   * factory tries again after its backoff.
   */
  async function deliveryRefused(orderId: string, targetRepo: string, reason: string): Promise<void> {
    const order = deps.order(orderId);
    await sayOnce(orderId, about(order, targetRepo, `Couldn't deliver the Integration Branch: ${reason}`));
    const item = refusedItemOf(orderId, targetRepo);
    const tries = (item?.tries ?? 0) + 1;
    const backoff = deliveryRetryBackoffMs(tries);
    const nextTryAt = new Date(ports.clock.now().getTime() + backoff).toISOString();
    if (item) {
      await deps.updateInboxItem({ ...item, reason, tries, nextTryAt });
    } else {
      const branch = orderDeliveredBranch(orderId);
      const multi = hasRepoGates(order);
      await deps.openInboxItem({
        kind: "DeliveryRefused",
        orderId,
        ...(multi && { targetRepo }),
        title: `Let the factory deliver ${branch}${multi ? ` into ${targetRepo}` : ""}: ${titleOf(deps.order(orderId))}`,
        branch,
        reason,
        tries,
        nextTryAt,
      });
    }
    deps.later(backoff, () => tryDeliveryAgain(orderId, targetRepo, tries));
  }

  /** A refused delivery's backoff is over: it is tried again, unless it was tried meanwhile or the Order moved on. */
  async function tryDeliveryAgain(orderId: string, targetRepo: string, tries: number): Promise<void> {
    if (refusedItemOf(orderId, targetRepo)?.tries !== tries || !atGate(deps.order(orderId), targetRepo)) return;
    await prepareRepo(orderId, targetRepo);
  }

  /** The owner decided on a refused delivery: Try now tries again at once (the item stays open if it is refused again); Stop abandons the Order. */
  async function resolveDeliveryRefused(item: DeliveryRefusedItem, command: ResolveInboxItem): Promise<CommandResult> {
    if (command.decision === "reject") {
      await deps.closeInboxItem(item, { outcome: "Rejected", from: command.from });
      await deps.abandon(deps.order(item.orderId), command.from);
      return { ok: true, orderId: item.orderId };
    }
    await prepareRepo(item.orderId, item.targetRepo ?? deps.order(item.orderId).targetRepo);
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
  async function readChecks(orderId: string, targetRepo: string, generation: number): Promise<void> {
    const order = deps.order(orderId);
    const key = keyOf(orderId, targetRepo);
    const gate = mergeGateIn(order, targetRepo);
    if (generations.get(key) !== generation || !atGate(order, targetRepo) || !gate?.checking) return;
    let read: PullRequestChecks | undefined;
    try {
      read = await ports.repoHost.checks(targetRepo, gate.pullRequest.number);
    } catch (error) {
      console.error(`Foreman could not read the Checks of Order ${orderId} in ${targetRepo}`, error);
    }
    const waited = ports.clock.now().getTime() - (startedChecking.get(key) ?? 0);
    const onHead = read !== undefined && (read.head === undefined || gate.head === undefined || read.head === gate.head);
    const checks = onHead ? read!.checks : gate.checks;
    const settling = read?.head !== undefined && waited < CHECKS_SETTLE_MS;
    const waiting = !onHead || settling || checks.some((check) => check.state === "pending");
    if (waiting && waited < CHECKS_TIMEOUT_MS) {
      withGate(deps.order(orderId), targetRepo, { ...gate, checks });
      deps.later(CHECKS_POLL_MS, () => readChecks(orderId, targetRepo, generation));
      return;
    }
    await open(withGate(deps.order(orderId), targetRepo, { ...gate, checks, checking: false }), targetRepo, read?.needsReview);
  }

  /** "Look here first" for the repo's Gate, with the repo's own idea of a test file (its Diff check's). */
  async function lookFirst(order: OrderView, targetRepo: string): Promise<readonly LookHere[]> {
    const { rules } = await readDiffCheckSettings(ports.repoHost, targetRepo);
    return lookHereFirst(order, targetRepo, rules.testFiles);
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

  /** The Gate opens in the Inbox with everything the owner decides on. A multi-repo Order's names its repo. */
  async function open(order: OrderView, targetRepo: string, needsReview?: true): Promise<void> {
    const { pullRequest, checks } = mergeGateIn(order, targetRepo)!;
    const text = isDelivered(pullRequest)
      ? `The merge Gate is open: ${pullRequestName(pullRequest)}, ${localTestsPhrase(checks)}. Merge it yourself with \`${pullRequest.delivered.mergeCommand}\`, then press Done (or let the factory notice).`
      : `The merge Gate is open: ${pullRequestName(pullRequest)} has ${checksSummary(checks)}.${needsReview ? " It needs an approving review before it can merge." : ""}`;
    const told = await deps.post(order, { author: "Factory", text: about(order, targetRepo, text) });
    const size = await sizeOf(targetRepo, pullRequest);
    const multi = hasRepoGates(told);
    await deps.openInboxItem({
      kind: "MergeGate",
      orderId: told.id,
      ...(multi && { targetRepo }),
      title: `Merge ${titleOf(told)} into ${multi ? targetRepo : "main"}`,
      pullRequest,
      ...(size && { changeSize: size }),
      checks,
      holdout: lastVerdicts(told),
      lookHereFirst: await lookFirst(told, targetRepo),
      ...(needsReview && { needsReview }),
      cost: told.cost.total,
    });
  }

  /**
   * A multi-repo Order goes back to Building (or Grilling): each Gate not yet
   * merged waits for Verifying to pass again, its open item withdrawn and
   * its Check polls stopped. Its PR stays open, to be pushed again. Repos
   * that merged stay merged.
   */
  async function leaveGates(orderId: string, why: string): Promise<void> {
    const order = deps.order(orderId);
    if (!hasRepoGates(order)) return;
    for (const targetRepo of order.targetRepos) {
      const gate = repoGateOf(deps.order(orderId), targetRepo);
      // A merged repo's failed Checks on main wait for the Order to be back at its Gates: Stop would abandon it while it builds.
      const afterMerge = afterMergeItemOf(orderId, targetRepo);
      if (afterMerge) await deps.closeInboxItem(afterMerge, { outcome: "Withdrawn", comment: why });
      if (gate === undefined || repoMerged(deps.order(orderId), targetRepo)) continue;
      nextGeneration(keyOf(orderId, targetRepo));
      for (const item of [openItemOf(orderId, targetRepo), refusedItemOf(orderId, targetRepo)]) {
        if (item) await deps.closeInboxItem(item, { outcome: "Withdrawn", comment: why });
      }
      withRepoGate(deps.order(orderId), targetRepo, ({ targetRepo: repo, mergeGate }) => ({
        targetRepo: repo,
        state: "waiting",
        ...(mergeGate && { mergeGate: { ...mergeGate, checking: false } }),
      }));
    }
  }

  /** Main conflicts with the Integration Branch: a Ticket in that repo to merge it in sends the Order back to Building. */
  async function mainConflicts(orderId: string, targetRepo: string, conflicts: readonly string[]): Promise<void> {
    const order = deps.order(orderId);
    const roles = order.tickets.find((ticket) => ticket.targetRepo === targetRepo)?.roles ?? order.tickets[0]?.roles ?? ["backend"];
    const body = [
      "Main gained commits that conflict with this Order's Integration Branch in:",
      ...conflicts.map((path) => `- ${path}`),
      "",
      "Merge the Target Repo's default branch from origin into your branch (`git fetch origin` then `git merge origin/<default branch>`),",
      "resolve the conflicts so both sides' intent survives, make sure the tests pass, and commit the merge.",
    ].join("\n");
    let ticket: TicketView;
    try {
      const created = await (ports.trackerFor?.(targetRepo) ?? ports.tracker).createTicket({
        title: MERGE_MAIN_TITLE,
        body,
        labels: [READY_FOR_AGENT, orderLabel(orderId), ...roles.map(roleLabel)],
      });
      ticket = { id: orderTicketId(order, targetRepo, created.id), targetRepo, title: MERGE_MAIN_TITLE, roles, blockedBy: [], state: "Blocked" };
    } catch (error) {
      await deps.post(order, { author: "Factory", text: about(order, targetRepo, `Couldn't file the Ticket to merge main in: ${errorText(error)}`) });
      return;
    }
    await leaveGates(orderId, `Main conflicts with ${targetRepo}'s Integration Branch, so the Order went back to Building; this Gate opens again once Verifying passes.`);
    const latest = deps.order(orderId);
    const building = deps.save({ ...latest, phase: "Building", tickets: [...latest.tickets, ticket] });
    await deps.emit({ type: "OrderPhaseChanged", at: deps.now(), order: building });
    await deps.post(building, {
      author: "Factory",
      text: about(
        building,
        targetRepo,
        `Main conflicts with the Integration Branch in ${conflicts.join(", ")}. Filed Ticket ${ticketName(building, ticket.id)} to merge it in and went back to Building.`,
      ),
    });
    await deps.reconcile();
  }

  /**
   * The owner decided. Approve merges the PR into main (a Delivered branch the
   * owner merged themselves, so Done only closes the item); the Order moves on
   * to Retro and every other Order waiting at a Gate on the repo takes in the
   * new main. Reject goes back to Building or to Grilling, as the owner chose:
   * a multi-repo Order's rejected repo gets the new Tickets, and its other
   * Gates not yet merged wait for Verifying to pass again.
   */
  async function resolve(item: MergeGateItem, command: ResolveInboxItem): Promise<CommandResult> {
    const order = deps.order(item.orderId);
    const targetRepo = item.targetRepo ?? order.targetRepo;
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
    behindMerges.stop(item.id);
    await deps.closeInboxItem(item, { outcome: "Rejected", from: command.from, comment, backTo });
    // A rejected Delivered branch is deleted from the owner's folder; the reworked Integration Branch is delivered afresh.
    if (isDelivered(item.pullRequest)) {
      try {
        await ports.repoHost.closePullRequest(targetRepo, item.pullRequest.number, `Rejected in the factory's Inbox: ${comment}`);
      } catch (error) {
        await deps.post(order, { author: "Factory", text: `Couldn't delete ${pullRequestName(item.pullRequest)}: ${errorText(error)}` });
      }
    }
    await leaveGates(order.id, `${targetRepo}'s merge Gate was rejected back to ${backTo}; this Gate opens again once Verifying passes.`);
    const commented = await deps.post(deps.order(order.id), { author: "Owner", text: comment, from: command.from });
    if (backTo === "Building") await deps.ticketFeedback(commented, comment, ...(hasRepoGates(commented) ? [targetRepo] : []));
    else await deps.regrill(commented, comment);
    return { ok: true, orderId: order.id };
  }

  /**
   * The repo's work reached main: by merging its PR, or because the owner
   * merged its Delivered branch (pressing Done on a Surface, or seen by the
   * factory, with no Surface). A one-repo Order goes on to its Retro; a
   * multi-repo Order once every repo has merged.
   */
  async function approved(item: MergeGateItem, from?: Surface): Promise<CommandResult> {
    const order = deps.order(item.orderId);
    const targetRepo = item.targetRepo ?? order.targetRepo;
    const delivered = isDelivered(item.pullRequest);
    if (!delivered) {
      // One behind main is brought up to date first and merges once its Checks pass; the item stays open meanwhile.
      const { number, url } = item.pullRequest;
      const gate = mergeGateIn(order, targetRepo);
      const refusal = behindMerges.refusal(item.id);
      if (refusal !== undefined) return { ok: false, error: refusal };
      const outcome = await behindMerges.merge({
        itemId: item.id,
        orderId: order.id,
        targetRepo,
        number,
        url,
        ...(from && { from }),
        ...(gate?.head !== undefined && { head: gate.head }),
        headMoved: (head, checks) => headMoved(order.id, targetRepo, head, checks),
        approveAgain: async () => {
          const latest = deps.inbox().find((open): open is MergeGateItem => open.id === item.id && open.kind === "MergeGate");
          if (latest === undefined) return undefined;
          const result = await approved(latest, from);
          return result.ok ? undefined : result.error;
        },
      });
      if ("error" in outcome) return { ok: false, error: `Couldn't merge PR #${number}: ${outcome.error}` };
      if ("waiting" in outcome) return { ok: true, orderId: order.id };
    }
    const surface = from === undefined ? {} : { from };
    await deps.closeInboxItem(item, { outcome: "Approved", ...surface });
    const name = pullRequestName(item.pullRequest);
    const text = `${name[0]!.toUpperCase()}${name.slice(1)} is merged into main.`;
    if (!hasRepoGates(order)) {
      const merged = deps.save({ ...deps.order(order.id), phase: "Retro" });
      await deps.emit({ type: "OrderPhaseChanged", at: deps.now(), order: merged });
      await deps.post(merged, { author: "Factory", text, ...surface });
      await mainMoved(merged, targetRepo, from);
      await deps.repoFreed(targetRepo);
      await deps.merged(merged.id);
      return { ok: true, orderId: order.id };
    }
    // Repos whose Gates wait for this one wait for its Checks on main too; a Local repo has none, so its Gates order by merge alone.
    const watched = dependentsOf(order, targetRepo).length > 0 && !delivered && !isLocalRepo(targetRepo);
    const merged = withRepoGate(deps.order(order.id), targetRepo, ({ waitsFor: _, ...gate }) => ({
      ...gate,
      state: "merged",
      ...(watched && { afterMerge: { checks: [], state: "checking" as const } }),
    }));
    await deps.post(merged, { author: "Factory", text: about(merged, targetRepo, text), ...surface });
    await mainMoved(merged, targetRepo, from);
    await deps.repoFreed(targetRepo);
    const latest = deps.order(order.id);
    if (latest.targetRepos.every((repo) => repoMerged(latest, repo))) {
      const done = deps.save({ ...latest, phase: "Retro" });
      await deps.emit({ type: "OrderPhaseChanged", at: deps.now(), order: done });
      await deps.post(done, { author: "Factory", text: "Every Target Repo is merged into main." });
      await deps.merged(done.id);
      return { ok: true, orderId: order.id };
    }
    if (watched) {
      const key = afterKeyOf(order.id, targetRepo);
      startedAfterMerge.set(key, ports.clock.now().getTime());
      await readAfterMerge(order.id, targetRepo, nextGeneration(key));
    } else {
      await advance(order.id);
    }
    return { ok: true, orderId: order.id };
  }

  /**
   * Reads a merged repo's Checks on main, which the Gates depending on it
   * wait for, as `readChecks` reads a PR's: again later while any is pending
   * or the host may not have registered them yet. Once they pass, the next
   * Gates open; a failed one (or one still pending after the timeout) puts a
   * PostMergeChecks item in front of the owner instead.
   */
  async function readAfterMerge(orderId: string, targetRepo: string, generation: number): Promise<void> {
    const key = afterKeyOf(orderId, targetRepo);
    const order = deps.order(orderId);
    const gate = repoGateOf(order, targetRepo);
    const after = gate?.afterMerge;
    if (generations.get(key) !== generation || order.phase !== "MergeGate" || gate?.state !== "merged" || after?.state !== "checking") return;
    const pullRequest = gate.mergeGate!.pullRequest;
    let read: PullRequestChecks | undefined;
    try {
      read = await ports.repoHost.postMergeChecks(targetRepo, pullRequest.number);
    } catch (error) {
      console.error(`Foreman could not read the Checks on main of ${targetRepo} for Order ${orderId}`, error);
    }
    const waited = ports.clock.now().getTime() - (startedAfterMerge.get(key) ?? 0);
    const checks = read?.checks ?? after.checks;
    const commit = read?.head ?? after.commit;
    const settling = read?.head !== undefined && waited < CHECKS_SETTLE_MS;
    const waiting = read === undefined || settling || checks.some((check) => check.state === "pending");
    if (waiting && waited < CHECKS_TIMEOUT_MS) {
      withRepoGate(order, targetRepo, (current) => ({ ...current, afterMerge: { ...after, checks, ...(commit !== undefined && { commit }) } }));
      deps.later(CHECKS_POLL_MS, () => readAfterMerge(orderId, targetRepo, generation));
      return;
    }
    const passed = !waiting && checks.every((check) => check.state === "passed");
    const settled = withRepoGate(order, targetRepo, (current) => ({
      ...current,
      afterMerge: { checks, ...(commit !== undefined && { commit }), state: passed ? "passed" : "failed" },
    }));
    if (passed) {
      await deps.post(settled, { author: "Factory", text: `${targetRepo}'s Checks on main after its merge pass: ${checksSummary(checks)}.` });
      await advance(orderId);
      return;
    }
    await askAfterMerge(orderId, targetRepo);
  }

  /** The repo's Checks on main after its merge failed: the owner chooses whether the Gates waiting for it go on. */
  async function askAfterMerge(orderId: string, targetRepo: string): Promise<void> {
    const order = deps.order(orderId);
    const gate = repoGateOf(order, targetRepo)!;
    const { checks, commit } = gate.afterMerge!;
    const waitingRepos = dependentsOf(order, targetRepo).filter((repo) => !repoMerged(order, repo));
    await deps.post(order, {
      author: "Factory",
      text: `${targetRepo}'s Checks on main after its merge didn't pass (${checksSummary(checks)}), so the merge Gate of ${waitingRepos.join(" and ")} stays closed until you choose.`,
    });
    await deps.openInboxItem({
      kind: "PostMergeChecks",
      orderId,
      title: `${targetRepo}'s Checks failed on main after merging ${titleOf(order)}`,
      targetRepo,
      pullRequest: gate.mergeGate!.pullRequest,
      ...(commit !== undefined && { commit }),
      checks,
      waiting: waitingRepos,
    });
  }

  /** The owner chose on a repo's failed Checks after its merge: Go on opens the Gates waiting for it; Stop abandons the Order. */
  async function resolvePostMergeChecks(item: PostMergeChecksItem, command: ResolveInboxItem): Promise<CommandResult> {
    if (command.decision === "reject") {
      await deps.closeInboxItem(item, { outcome: "Rejected", from: command.from });
      await deps.abandon(deps.order(item.orderId), command.from);
      return { ok: true, orderId: item.orderId };
    }
    await deps.closeInboxItem(item, { outcome: "Approved", from: command.from });
    const going = withRepoGate(deps.order(item.orderId), item.targetRepo, (gate) => ({
      ...gate,
      afterMerge: { checks: item.checks, ...(item.commit !== undefined && { commit: item.commit }), ...gate.afterMerge, state: "overridden" },
    }));
    await deps.post(going, { author: "Factory", text: `Going on past ${item.targetRepo}'s failed Checks on main, as the owner chose.`, from: command.from });
    await advance(item.orderId);
    return { ok: true, orderId: item.orderId };
  }

  /** Main moved: every other Order at its Gate in the repo merges it in and runs its Checks again. */
  async function mainMoved(merged: OrderView, targetRepo: string, from?: Surface): Promise<void> {
    const waiting = deps.orders().filter((other) => other.id !== merged.id && atGate(other, targetRepo));
    for (const other of waiting) {
      const item = openItemOf(other.id, targetRepo);
      if (item) {
        await deps.closeInboxItem(item, {
          outcome: "Withdrawn",
          ...(from && { from }),
          comment: "Main moved: the Order takes it in and runs its Checks again first.",
        });
      }
      await prepareRepo(other.id, targetRepo);
    }
  }

  /** An abandoned Order's PRs are closed, unmerged; a multi-repo Order's merged repos stay as they are. */
  async function abandoned(order: OrderView, from: Surface): Promise<void> {
    for (const targetRepo of order.targetRepos) {
      nextGeneration(keyOf(order.id, targetRepo));
      nextGeneration(afterKeyOf(order.id, targetRepo));
    }
    const open = hasRepoGates(order)
      ? (order.mergeGates ?? []).filter((gate) => gate.state !== "merged").flatMap((gate) => (gate.mergeGate ? [{ targetRepo: gate.targetRepo, gate: gate.mergeGate }] : []))
      : order.mergeGate
        ? [{ targetRepo: order.targetRepo, gate: order.mergeGate }]
        : [];
    for (const { targetRepo, gate } of open) {
      try {
        await ports.repoHost.closePullRequest(targetRepo, gate.pullRequest.number, `The Order was abandoned from the ${from === "ui" ? "UI" : "Slack"}.`);
      } catch (error) {
        console.error(`Foreman could not close the merge PR of Order ${order.id} in ${targetRepo}`, error);
      }
    }
  }

  /**
   * After a restart, for an Order at its merge Gate: reading its Checks goes
   * on where it stopped, within the same hour; a Gate that never opened, and
   * isn't waiting on Checks, is prepared again (pushing an unchanged branch
   * to its open PR changes nothing). An open Gate stays as it was. A
   * multi-repo Order's merged repos go on reading their Checks on main, and
   * Gates that became due meanwhile are prepared.
   */
  async function recover(orderId: string): Promise<void> {
    const order = deps.order(orderId);
    if (order.phase !== "MergeGate") return;
    if (!hasRepoGates(order)) {
      await recoverRepo(orderId, order.targetRepo);
      return;
    }
    for (const gate of order.mergeGates ?? []) {
      if (gate.state === "open") await recoverRepo(orderId, gate.targetRepo);
      if (gate.state === "merged" && gate.afterMerge?.state === "checking") {
        const key = afterKeyOf(orderId, gate.targetRepo);
        if (!startedAfterMerge.has(key)) startedAfterMerge.set(key, ports.clock.now().getTime());
        await readAfterMerge(orderId, gate.targetRepo, nextGeneration(key));
      }
    }
    await advance(orderId);
  }

  async function recoverRepo(orderId: string, targetRepo: string): Promise<void> {
    const item = openItemOf(orderId, targetRepo);
    if (item) {
      if (isDelivered(item.pullRequest) && item.checks.some((check) => check.state === "pending")) await rerunLocalTests(orderId, targetRepo, item);
      return;
    }
    const refused = refusedItemOf(orderId, targetRepo);
    if (refused) {
      const wait = Math.max(0, Date.parse(refused.nextTryAt) - ports.clock.now().getTime());
      deps.later(wait, () => tryDeliveryAgain(orderId, targetRepo, refused.tries));
      return;
    }
    if (!mergeGateIn(deps.order(orderId), targetRepo)?.checking) {
      await prepareRepo(orderId, targetRepo);
      return;
    }
    const key = keyOf(orderId, targetRepo);
    const generation = nextGeneration(key);
    if (!startedChecking.has(key)) startedChecking.set(key, ports.clock.now().getTime());
    await readChecks(orderId, targetRepo, generation);
  }

  /**
   * On the Foreman's timer: a Local repo's Gate that couldn't be prepared
   * (say, main couldn't be merged in) tries again. A refused delivery waits
   * out its own backoff instead.
   */
  async function retryDeliveries(): Promise<void> {
    for (const { id, targetRepos } of deps.orders()) {
      for (const targetRepo of targetRepos) {
        const order = deps.order(id);
        if (!isLocalRepo(targetRepo) || !atGate(order, targetRepo) || mergeGateIn(order, targetRepo)?.checking) continue;
        // A refused delivery waits out its own backoff.
        if (openItemOf(id, targetRepo) || refusedItemOf(id, targetRepo)) continue;
        await prepareRepo(id, targetRepo);
      }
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
    resolvePostMergeChecks,
    abandoned,
    recover,
    /** What to keep across a restart: when each Gate started waiting for its Checks, and each merged repo for its Checks on main. */
    snapshot(): MergeGateState {
      return { startedChecking: [...startedChecking], ...(startedAfterMerge.size > 0 && { startedAfterMerge: [...startedAfterMerge] }) };
    },
    restore(state: MergeGateState): void {
      for (const [key, at] of state.startedChecking) startedChecking.set(key, at);
      for (const [key, at] of state.startedAfterMerge ?? []) startedAfterMerge.set(key, at);
    },
  };
}

export type MergeGate = ReturnType<typeof createMergeGate>;

/** The merge Gate's part of the factory's checkpoint. */
export interface MergeGateState {
  /** When each Gate started waiting for its Checks, in milliseconds: by Order id, or `<order> <repo>` for a multi-repo Order's. */
  readonly startedChecking: readonly (readonly [string, number])[];
  /** When each merged repo of a multi-repo Order started waiting for its Checks on main, by `<order> <repo> merged`. */
  readonly startedAfterMerge?: readonly (readonly [string, number])[];
}
