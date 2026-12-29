import type { ForemanContext } from "./context.ts";
import { countScenarios } from "./inbox-view.ts";
import { READY_FOR_AGENT } from "./labels.ts";
import { VERIFIER_ROLE } from "./phase-roles.ts";
import {
  BOOT_ENTRY,
  fixTicket,
  HOLDOUT_FIX,
  holdoutPage,
  parseVerdict,
  readHoldoutPage,
  setAsideScenarios,
  takeHoldoutScenarios,
  verifierPrompt,
  withholdScenarioText,
  type FixTicket,
  type HoldoutScenario,
  type RepoDocs,
  type ScenarioVerdict,
  type VerifierPlace,
} from "./holdout.ts";
import { holdoutSuitePath, readOrderSuite, type SuiteTaken } from "./holdout-suite.ts";
import type { CommandResult, ResolveInboxItem } from "./commands.ts";
import type { SpecConflictItem, VerifierFailedItem, VerifyingEscalationItem } from "./inbox.ts";
import type { Surface } from "./orders.ts";
import type { HoldoutView, OrderView, ScenarioResult, TicketView, VerifyingRound } from "./orders.ts";
import { ONBOARDING_FILES, repoIsOnboarded } from "./onboarding.ts";
import { duration, MAX_ATTEMPTS, retryBackoffMs } from "./retries.ts";
import { bootSteps, syncStep, type BootSteps } from "./run-recipe.ts";
import { docsSection, type DocsSection } from "./run-recipe-docs.ts";
import { companionBoot, companionsSection } from "./run-recipe-companions.ts";
import { evidenceByScenario } from "./evidence.ts";
import type { CompanionApp, EvidenceFile, ForemanPorts, ReadOnlyRepo, RunRequest } from "./ports/index.ts";
import { otherIntegrationBranches } from "./read-only-repos.ts";
import { openRepos } from "./repo-gates.ts";
import type { ModelRole } from "./settings.ts";
import { orderLabel, roleLabel } from "./tickets.ts";
import { orderTracker, sameRepo } from "./ticket-ids.ts";
import { errorText, plural } from "./text.ts";

/** What the Verifying loop needs from the Foreman it runs in. */
export interface VerifyingDeps extends Pick<ForemanContext, "now" | "order" | "save" | "serially" | "emit" | "post" | "openInboxItem" | "closeInboxItem" | "inbox"> {
  readonly ports: ForemanPorts;
  /** Starts a Run for the Order, adds it to the Order's Runs and announces it. Undefined if it couldn't start. */
  startRun(
    order: OrderView,
    request: Pick<RunRequest, "prompt" | "baseBranch" | "collectsEvidence" | "companions" | "targetRepo" | "readOnlyRepos"> & { readonly role: ModelRole },
  ): Promise<string | undefined>;
  /** The Repo image a Companion repo's app starts in, the one its own Runs would start in now: or why there is none yet. */
  companionImage(repo: string): Promise<{ readonly image: string } | { readonly wait: string } | { readonly unavailable: string }>;
  /** The dev values of a Companion repo's own Run Recipe's Required secrets, for its app alone. */
  companionSecrets(order: OrderView, repo: string): Promise<Readonly<Record<string, string>>>;
  /** Dispatches Ready Tickets across every building Order. */
  reconcile(): Promise<void>;
  /** Runs the task once the Order may start Runs (not while it is held). */
  startWhenAllowed(order: OrderView, start: () => Promise<void>): Promise<void>;
  /** Stops the Order for good, with its Runs. */
  abandon(order: OrderView, from: Surface): Promise<void>;
  /** Every Holdout Scenario passed and the Order is at its merge Gate: its PR is opened next. */
  reachedMergeGate(orderId: string): Promise<void>;
}

/** After this many failed Verifying rounds in a row, the Order waits for the owner instead of building again. */
export const MAX_VERIFYING_ROUNDS = 3;

/** A failed boot verdict, with a fix title saying what is wrong if the Verifier gave none. */
function withBootFixTitle(boot: ScenarioVerdict): ScenarioVerdict {
  return {
    ...boot,
    fix: { roles: [], ...boot.fix, title: boot.fix?.title ?? "Make the app boot from its Run Recipe and pass its health check" },
  };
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
    const { rest, scenarios, problem } = takeHoldoutScenarios(summary, order.targetRepos);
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
    const kept = deps.save({ ...deps.order(order.id), holdout: { path: page.path, scenarioCount: scenarios.length, rounds: [] } });
    return { order: kept, rest };
  }

  /**
   * The texts a small Order's plan may not repeat: the Holdout Scenarios in
   * the grilling PM's words, and those the Order kept before. Ask before
   * `keepScenarios`, which replaces the kept ones. Undefined when they can't
   * all be known: the PM's block was refused, or the Brain can't be read.
   */
  async function scenariosToHide(order: OrderView, summary: string): Promise<readonly string[] | undefined> {
    const { scenarios = [], problem } = takeHoldoutScenarios(summary, order.targetRepos);
    if (problem !== undefined) return undefined;
    const kept = await scenariosOf(order);
    if (kept.length < (order.holdout?.scenarioCount ?? 0)) return undefined;
    return [...scenarios, ...kept].map((scenario) => scenario.text);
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

  /**
   * What a round checks: the Order's own scenarios, less any the owner set
   * aside by keeping the spec they contradict, then the Holdout Suite of its Target Repos (earlier closed Orders' scenarios, the cross-repo ones
   * naming any of its repos among them). A round under way checks the suite
   * as it stood when the round started; `taken` says how much of it that is.
   * `hidden` is every scenario no fix Ticket may quote, the set-aside ones too.
   */
  async function roundScenarios(
    order: OrderView,
    round?: VerifyingRound,
  ): Promise<{ readonly scenarios: readonly HoldoutScenario[]; readonly hidden: readonly HoldoutScenario[]; readonly taken: SuiteTaken }> {
    const own = await scenariosOf(order);
    if (own.length === 0) return { scenarios: own, hidden: own, taken: {} };
    const setAside = setAsideScenarios(order.holdout);
    const suite = await readOrderSuite((path) => ports.brainStore.read(path), order.targetRepos, round === undefined ? undefined : takenBy(order, round));
    return {
      scenarios: [...own.filter((scenario) => !setAside.has(scenario.id)), ...suite.scenarios],
      hidden: [...own, ...suite.scenarios],
      taken: suite.taken,
    };
  }

  /** The suite a round took when it started. A round started before #212 took only its one repo's suite, by count. */
  function takenBy(order: OrderView, round: VerifyingRound): SuiteTaken {
    if (round.suite !== undefined) return round.suite;
    return round.suiteScenarios === undefined ? {} : { [holdoutSuitePath(order.targetRepo)]: round.suiteScenarios };
  }

  /**
   * Every Ticket is done: a new Verifying round checks every Holdout Scenario,
   * and the repo's Holdout Suite, against the Integration Branch.
   */
  async function startRound(orderId: string): Promise<void> {
    const order = deps.order(orderId);
    const { scenarios, taken } = await roundScenarios(order);
    if (scenarios.length === 0 && setAsideScenarios(order.holdout).size > 0) {
      await toMergeGate(orderId, "The owner set aside every Holdout Scenario of this Order, so there is nothing left to verify.");
      return;
    }
    if (scenarios.length === 0) {
      await deps.post(order, {
        author: "Factory",
        text: "There are no Holdout Scenarios for this Order, so the Verifier has nothing to check it against.",
      });
      return;
    }
    const number = order.holdout!.rounds.length + 1;
    // The suite may grow while the round goes on; every attempt and the verdict use the suite as the round started.
    withHoldout(order, { rounds: [...order.holdout!.rounds, { number, ...(Object.keys(taken).length > 0 && { suite: taken }) }] });
    await attempt(orderId, number);
  }

  /** Starts a Verifier Run for the round, which checks every Holdout Scenario. */
  async function attempt(orderId: string, number: number): Promise<void> {
    const order = deps.order(orderId);
    const round = roundOf(order, number);
    const { scenarios } = await roundScenarios(order, round);
    const setup = await runningTogether(order, scenarios);
    if ("failed" in setup) {
      await attemptFailed(orderId, number, setup.failed, { retry: setup.retry });
      return;
    }
    const { place, steps, docs, apps, readOnlyRepos } = setup;
    for (const repo of place.notRunning ?? []) {
      await deps.post(deps.order(orderId), {
        author: "Factory",
        text: `${repo} isn't running beside the Verifier: no Run Recipe of the repos it checks names it under ## Companions with a port. Name it in the Companions section of the repo that calls it to have it started.`,
      });
    }
    const runId = await deps.startRun(order, {
      role: VERIFIER_ROLE,
      prompt: verifierPrompt(order, scenarios, number, steps, docs, apps, place),
      collectsEvidence: true,
      ...(place.repo !== order.targetRepo && { targetRepo: place.repo }),
      ...(place.fromIntegrationBranch && order.integrationBranch !== undefined && { baseBranch: order.integrationBranch }),
      ...(apps.length > 0 && { companions: apps }),
      ...(readOnlyRepos.length > 0 && { readOnlyRepos }),
    });
    if (runId === undefined) {
      await attemptFailed(orderId, number, "Couldn't start the Verifier.", { retry: true });
      return;
    }
    const started = withRound(deps.order(orderId), number, { runId });
    const attemptNumber = (round.failures ?? 0) + 1;
    await deps.post(started, {
      author: "Factory",
      text: `Verifying round ${number}${attemptNumber > 1 ? ` (attempt ${attemptNumber} of ${MAX_ATTEMPTS})` : ""}: the Verifier checks ${scenarios.length} Holdout Scenarios.`,
    });
  }

  /**
   * Every app the round needs running together, read from their Run Recipes
   * on their default branches (#203, #212). The round needs the Order's Target
   * Repos and any other repo a scenario names. The Verifier works in the first
   * of them that no other's Run Recipe names as a Companion repo (the app on
   * top, such as web over its api), booting it itself: from the Integration
   * Branch when the Order changes it, else from its default branch. Every
   * Companion repo the needed repos' Run Recipes name starts beside it on the
   * port named, from the Integration Branch when it is one of the Order's
   * Target Repos, else from its default branch. A needed repo no Run Recipe
   * names with a port can't be started: the Verifier is told, and goes on
   * without it. A line of a Companions section that can't be read is told in
   * the conversation and left out.
   *
   * Or why the Verifier can't start, naming the repo: one that isn't
   * onboarded, whose Run Recipe can't boot its app, or that would clash on a
   * port needs the owner (no retry); an image that isn't ready yet, or a
   * recipe that couldn't be read, is retried.
   */
  async function runningTogether(
    order: OrderView,
    scenarios: readonly HoldoutScenario[],
  ): Promise<
    | {
        readonly place: VerifierPlace;
        readonly steps: BootSteps;
        readonly docs?: DocsSection;
        readonly apps: readonly CompanionApp[];
        readonly readOnlyRepos: readonly ReadOnlyRepo[];
      }
    | { readonly failed: string; readonly retry: boolean }
  > {
    const needed = [...new Set([...order.targetRepos, ...scenarios.flatMap((scenario) => scenario.repos ?? [])])];
    const recipes = new Map<string, string | undefined>();
    for (const repo of needed) {
      try {
        if (!order.targetRepos.includes(repo) && !(await repoIsOnboarded(ports, repo))) {
          return {
            failed: `The repo ${repo}, which a Holdout Scenario needs running, isn't onboarded, so the Verifier can't start its app. Place an Order on ${repo} to onboard it, then retry.`,
            retry: false,
          };
        }
        recipes.set(repo, await ports.repoHost.readFile(repo, ONBOARDING_FILES.runRecipe));
      } catch (error) {
        return { failed: `Couldn't read the Run Recipe${repo === order.targetRepo ? "" : ` of ${repo}`}: ${errorText(error)}`, retry: true };
      }
    }
    // Each Companion repo any needed repo's Run Recipe names, on the port the first to name it gives.
    const named = new Map<string, number>();
    const problems: string[] = [];
    for (const repo of needed) {
      const recipe = recipes.get(repo);
      if (recipe === undefined) continue;
      const read = companionsSection(recipe, repo);
      if (read.problem !== undefined) problems.push(repo === order.targetRepo ? read.problem : `${repo}: ${read.problem}`);
      for (const companion of read.companions ?? []) if (!named.has(companion.repo)) named.set(companion.repo, companion.port);
    }
    const home = needed.find((repo) => !named.has(repo)) ?? needed[0]!;
    const recipe = recipes.get(home);
    const steps = recipe === undefined ? undefined : bootSteps(recipe);
    if (steps === undefined) {
      return {
        failed:
          home === order.targetRepo
            ? `The Run Recipe (${ONBOARDING_FILES.runRecipe}) has no Boot or Health check section, so the Verifier can't boot the app.`
            : `${home}'s Run Recipe (${ONBOARDING_FILES.runRecipe}) has no Boot or Health check section, so the Verifier can't boot its app.`,
        retry: false,
      };
    }
    for (const problem of problems) await deps.post(order, { author: "Factory", text: problem });
    const beside = [...named].filter(([repo]) => repo !== home);
    for (const [index, [repo, port]] of beside.entries()) {
      const clash = beside.slice(0, index).find(([, other]) => other === port);
      if (clash !== undefined) {
        return {
          failed: `${clash[0]} and ${repo} would both listen on port ${port}, as the Run Recipes name them, so the Verifier can't start them together.`,
          retry: false,
        };
      }
    }
    const apps: CompanionApp[] = [];
    for (const [repo, port] of beside) {
      const app = await companionApp(order, repo, port);
      if ("failed" in app) return app;
      apps.push(app);
    }
    const ours = order.targetRepos.includes(home);
    const notRunning = needed.filter((repo) => repo !== home && !named.has(repo));
    // The docs the Order changes: of each repo it has Tickets in (its only one, for a one-repo Order).
    const changed = order.targetRepos.length === 1 ? order.targetRepos : order.targetRepos.filter((repo) => order.tickets.some((ticket) => ticket.targetRepo === repo));
    const otherDocs = changed.flatMap((repo): RepoDocs[] => {
      const docs = repo === home ? undefined : docsSection(recipes.get(repo)).docs;
      return docs === undefined || (docs.docs.length === 0 && docs.changelog === undefined) ? [] : [{ repo, docs }];
    });
    // Read from the other repos' Integration Branches, pinned as they stand now.
    const readOnlyRepos = (await otherIntegrationBranches(order, home, (repo, branch) => ports.repo.tip(repo, branch))).filter(({ repo }) =>
      otherDocs.some((other) => other.repo === repo),
    );
    return {
      place: {
        repo: home,
        fromIntegrationBranch: ours,
        ...(named.has(home) && { port: named.get(home)! }),
        ...(notRunning.length > 0 && { notRunning }),
        ...(order.targetRepos.length > 1 && { fixRepos: openRepos(order) }),
        ...(otherDocs.length > 0 && { otherDocs }),
      },
      steps,
      ...(changed.includes(home) && { docs: docsSection(recipe!).docs }),
      apps,
      readOnlyRepos,
    };
  }

  /**
   * A Companion repo ready for the runner to start beside the Verifier (#203):
   * in its Repo image, booted with its own Run Recipe, with its own dev
   * secrets, from the Order's Integration Branch when the Order changes it
   * (#212), else from its default branch.
   */
  async function companionApp(
    order: OrderView,
    repo: string,
    port: number,
  ): Promise<CompanionApp | { readonly failed: string; readonly retry: boolean }> {
    let companionRecipe: string | undefined;
    try {
      if (!(await repoIsOnboarded(ports, repo))) {
        return {
          failed: `The Companion repo ${repo} isn't onboarded, so the Verifier can't start its app. Place an Order on ${repo} to onboard it, then retry.`,
          retry: false,
        };
      }
      companionRecipe = await ports.repoHost.readFile(repo, ONBOARDING_FILES.runRecipe);
    } catch (error) {
      return { failed: `Couldn't read the Run Recipe of the Companion repo ${repo}: ${errorText(error)}`, retry: true };
    }
    const boot = companionRecipe === undefined ? undefined : companionBoot(companionRecipe);
    if (boot === undefined) {
      return {
        failed: `The Companion repo ${repo}'s Run Recipe (${ONBOARDING_FILES.runRecipe}) has no Boot or Health check command, so the Verifier can't start its app.`,
        retry: false,
      };
    }
    const image = await deps.companionImage(repo);
    if (!("image" in image)) {
      return { failed: `The Companion repo ${repo} has no Repo image to start its app in: ${"wait" in image ? image.wait : image.unavailable}`, retry: true };
    }
    const secrets = await deps.companionSecrets(deps.order(order.id), repo);
    const changed = order.targetRepos.includes(repo) && order.integrationBranch !== undefined;
    const sync = changed ? syncStep(companionRecipe!) : undefined;
    return { repo, ...(changed && { ref: order.integrationBranch! }), ...(sync !== undefined && { sync }), image: image.image, port, boot, ...(Object.keys(secrets).length > 0 && { secrets }) };
  }

  /**
   * The round's attempt failed: its Verifier Run failed or stalled, or its
   * verdict couldn't be used. The round is tried again after a backoff, up to
   * MAX_ATTEMPTS attempts; then, or at once when a retry can't help, the Order
   * waits for the owner in the Inbox. It never just stays in Verifying.
   */
  async function attemptFailed(
    orderId: string,
    number: number,
    what: string,
    { retry }: { readonly retry: boolean },
  ): Promise<void> {
    const order = deps.order(orderId);
    const failures = (roundOf(order, number).failures ?? 0) + 1;
    if (retry && failures < MAX_ATTEMPTS) {
      const backoff = retryBackoffMs(failures);
      const retryAt = new Date(ports.clock.now().getTime() + backoff).toISOString();
      const waiting = withRound(order, number, { failures, retryAt });
      await deps.post(waiting, {
        author: "Factory",
        text: `${what} Retrying Verifying round ${number} in ${duration(backoff)} (attempt ${failures + 1} of ${MAX_ATTEMPTS}).`,
      });
      ports.clock.setTimer(backoff, () => deps.serially(() => retryRound(orderId, number)));
      return;
    }
    const stuck = withRound(order, number, { failures });
    await deps.openInboxItem({
      kind: "VerifierFailed",
      orderId,
      title: `Retry or stop Verifying round ${number}: ${stuck.request}`,
      round: number,
      attempts: failures,
      reason: what,
    });
    await deps.post(deps.order(orderId), {
      author: "Factory",
      text: `${what} ${retry ? `Verifying round ${number} failed ${plural(failures, "time")}, so the` : "The"} Order waits for you in the Inbox.`,
    });
  }

  /** The round's backoff is over: its next attempt starts, unless the Order moved on (or was deleted) meanwhile. */
  async function retryRound(orderId: string, number: number): Promise<void> {
    const order = deps.order(orderId) as OrderView | undefined;
    const round = order?.holdout?.rounds.find((candidate) => candidate.number === number);
    if (order?.phase !== "Verifying" || round?.retryAt === undefined) return;
    const { retryAt: _, ...rest } = round;
    const ready = deps.save({
      ...order,
      holdout: { ...order.holdout!, rounds: order.holdout!.rounds.map((candidate) => (candidate.number === number ? rest : candidate)) },
    });
    await deps.startWhenAllowed(ready, () => attempt(orderId, number));
  }

  /** A Verifier Run failed or stalled. `retry: false` sends the Order straight to the owner. */
  async function runFailed(orderId: string, runId: string, reason: string, options: { readonly retry?: boolean } = {}): Promise<void> {
    const round = deps.order(orderId).holdout!.rounds.find((candidate) => candidate.runId === runId)!;
    await attemptFailed(orderId, round.number, `The VERIFIER Run failed: ${reason}`, { retry: options.retry !== false });
  }

  /** The round's Verifier Run was cut off (by the plan's usage limit): the round is gone, to start again from scratch. */
  function dropRound(orderId: string, runId: string): void {
    const order = deps.order(orderId);
    withHoldout(order, { rounds: order.holdout!.rounds.filter((round) => round.runId !== runId) });
  }

  /** True if the Run is a Verifier Run of the Order. */
  function verifies(order: OrderView, runId: string): boolean {
    return order.holdout?.rounds.some((round) => round.runId === runId) ?? false;
  }

  /**
   * The Verifier finished: each scenario's verdict is recorded. If none
   * failed, the Order moves to the merge Gate, where the owner sees any
   * outdated one (nothing to fix, so no Ticket). Otherwise each failure becomes a fix
   * Ticket and the Order goes back to Building. One that contradicts the
   * approved spec files nothing: the owner decides first, and the Order waits
   * in Verifying until they have decided on each.
   */
  async function finishRound(orderId: string, runId: string, summary: string): Promise<void> {
    const order = deps.order(orderId);
    const round = order.holdout!.rounds.find((candidate) => candidate.runId === runId)!;
    const { scenarios, hidden } = await roundScenarios(order, round);
    const read = parseVerdict(summary, scenarios);
    // The point reaches the owner, the spec's issue and Reviewers, so a scenario the Verifier quoted by mistake is taken out here, once.
    const verdict = "error" in read ? read : { ...read, verdicts: read.verdicts.map((entry) => (entry.contradictsSpec === undefined ? entry : { ...entry, contradictsSpec: withholdScenarioText(entry.contradictsSpec, hidden) })) };
    if ("error" in verdict) {
      await attemptFailed(orderId, round.number, `Couldn't read the Verifier's verdict: ${verdict.error}`, { retry: true });
      return;
    }
    const conflicts = verdict.verdicts.filter((candidate) => candidate.contradictsSpec !== undefined);
    const failed = verdict.verdicts.filter((candidate) => !candidate.passed && candidate.outdated !== true && candidate.contradictsSpec === undefined);
    const bootFailed = verdict.boot !== undefined && !verdict.boot.passed;
    // An app that never booted needs one fix, not one per scenario it kept from being checked.
    const toFix = bootFailed ? [withBootFixTitle(verdict.boot!)] : failed;
    const fixes = new Map<string, TicketView>();
    try {
      for (const failure of toFix) {
        fixes.set(failure.scenarioId, await fileFix(order, round.number, fixOf(order, failure, round.number, hidden)));
      }
    } catch (error) {
      await attemptFailed(orderId, round.number, `Couldn't file the fix Tickets: ${errorText(error)}`, { retry: true });
      return;
    }
    const { byScenario, rest } = evidenceByScenario(
      await evidenceOf(runId),
      scenarios.map((scenario) => scenario.id),
    );
    const results = verdict.verdicts.map(({ scenarioId, passed, evidence, outdated, contradictsSpec }): ScenarioResult => {
      const fix = fixes.get(scenarioId);
      const files = byScenario.get(scenarioId);
      return { scenarioId, passed, evidence, ...(outdated && { outdated }), ...(contradictsSpec !== undefined && { contradictsSpec }), ...(fix && { fixTicketId: fix.id }), ...(files && { files }) };
    });
    const bootFix = fixes.get(BOOT_ENTRY);
    const judgedRound: Partial<VerifyingRound> = {
      results,
      ...(verdict.boot !== undefined && {
        boot: { passed: verdict.boot.passed, evidence: verdict.boot.evidence, ...(bootFix && { fixTicketId: bootFix.id }) },
      }),
      ...(rest.length > 0 && { files: rest }),
    };
    const latest = deps.order(orderId);
    const judged = withHoldout(
      { ...latest, tickets: [...latest.tickets, ...fixes.values()] },
      { rounds: latest.holdout!.rounds.map((candidate) => (candidate.runId === runId ? { ...candidate, ...judgedRound } : candidate)) },
    );
    const { passed, scenarioCount, outdated } = countScenarios(results);
    const outdatedToo = outdated === undefined ? "" : ` ${outdated} from earlier Orders ${outdated === 1 ? "is" : "are"} outdated: what ${outdated === 1 ? "it checks" : "they check"} was removed on purpose, the Verifier says.`;
    if (conflicts.length > 0) {
      for (const { scenarioId, contradictsSpec, evidence, ...rest } of conflicts) {
        await deps.openInboxItem({
          kind: "SpecConflict",
          orderId,
          title: `Keep or change the spec: ${judged.request}`,
          round: round.number,
          scenarioId,
          point: contradictsSpec!,
          evidence,
          fix: fixOf(order, { scenarioId, evidence, ...rest }, round.number, hidden),
        });
      }
      const filed = fixes.size === 0 ? "" : ` Filed ${plural(fixes.size, "fix Ticket")}.`;
      const [contradict, them] = conflicts.length === 1 ? ["contradicts", "it"] : ["contradict", "them"];
      await deps.post(deps.order(orderId), {
        author: "Factory",
        text: `Verifying round ${round.number}: ${passed} of ${scenarioCount} Holdout Scenarios pass.${outdatedToo}${filed} ${conflicts.length} ${contradict} the approved spec, so nothing was filed for ${them}: the Order waits for you in the Inbox.`,
      });
      return;
    }
    if (failed.length === 0) {
      await toMergeGate(orderId, `Verifying round ${round.number}: all ${scenarioCount} Holdout Scenarios pass.${outdatedToo}`);
      return;
    }
    const outcome = bootFailed
      ? `Verifying round ${round.number}: the app didn't pass its health check, so no Holdout Scenario was checked. Filed ${plural(fixes.size, "fix Ticket")}`
      : `Verifying round ${round.number}: ${passed} of ${scenarioCount} Holdout Scenarios pass.${outdatedToo} Filed ${plural(fixes.size, "fix Ticket")}`;
    await afterFailedRound(orderId, round.number, results, outcome);
  }

  /** A failed round's fix Tickets are filed: back to Building, or to the owner after MAX_VERIFYING_ROUNDS failed rounds in a row. */
  async function afterFailedRound(orderId: string, number: number, results: readonly ScenarioResult[], outcome: string): Promise<void> {
    if (number % MAX_VERIFYING_ROUNDS !== 0) {
      await buildFixes(orderId, `${outcome} and went back to Building.`);
      return;
    }
    const { passed, scenarioCount } = countScenarios(results);
    await deps.openInboxItem({
      kind: "VerifyingEscalation",
      orderId,
      title: `Verifying failed ${MAX_VERIFYING_ROUNDS} rounds in a row: ${deps.order(orderId).request}`,
      failedRounds: MAX_VERIFYING_ROUNDS,
      passed,
      scenarioCount,
    });
    await deps.post(deps.order(orderId), {
      author: "Factory",
      text: `${outcome}. After ${MAX_VERIFYING_ROUNDS} failed rounds in a row, the Order waits for you in the Inbox.`,
    });
  }

  /** Nothing is left to fix: the Order is at its merge Gate, whose PR is prepared next. */
  async function toMergeGate(orderId: string, text: string): Promise<void> {
    const atGate = deps.save({ ...deps.order(orderId), phase: "MergeGate" });
    await deps.emit({ type: "OrderPhaseChanged", at: deps.now(), order: atGate });
    await deps.post(atGate, { author: "Factory", text });
    await deps.reachedMergeGate(orderId);
  }

  /**
   * The fix Ticket for a failed scenario, not yet filed. A multi-repo Order's
   * fix goes to the repo the Verifier names, if it is one of the Order's not
   * yet merged; else to the first such.
   */
  function fixOf(order: OrderView, failure: ScenarioVerdict, number: number, hidden: readonly HoldoutScenario[]): FixTicket {
    const open = openRepos(order);
    const named = failure.fix?.repo;
    const targetRepo = open.find((candidate) => named !== undefined && sameRepo(candidate, named)) ?? open[0] ?? order.targetRepo;
    return { ...fixTicket(failure, number, hidden), targetRepo };
  }

  /** Files a fix Ticket on its repo's tracker. The Order's Tickets get it from the caller. */
  async function fileFix(order: OrderView, number: number, { title, body, roles, targetRepo }: FixTicket): Promise<TicketView> {
    const ticket = await orderTracker(order, targetRepo, ports.trackerFor?.(targetRepo) ?? ports.tracker).createTicket({
      title,
      body,
      labels: [READY_FOR_AGENT, orderLabel(order.id), ...roles.map(roleLabel), HOLDOUT_FIX],
    });
    return { id: ticket.id, targetRepo, title, roles, blockedBy: [], state: "Blocked", fixesVerifyingRound: number };
  }

  /**
   * The owner decided which holds, the spec or the scenario that contradicts
   * it (#354). Keep the spec sets the scenario aside; Change the spec files
   * its fix Ticket and says so on the spec's issue, so the next reader of
   * either sees what was agreed. Once every one of the round is decided, the
   * Order goes on: to its merge Gate if nothing is left to fix, else to Building.
   */
  async function resolveSpecConflict(item: SpecConflictItem, command: ResolveInboxItem): Promise<CommandResult> {
    const { orderId, round: number, scenarioId, point } = item;
    const order = deps.order(orderId);
    const changed = command.decision === "reject";
    let fix: TicketView | undefined;
    if (changed) {
      const quoted = `> ${point.replaceAll("\n", "\n> ")}`;
      const agreed = `The owner decided that this Ticket holds over this point of the Order's approved spec, which no longer does:\n\n${quoted}`;
      try {
        fix = await fileFix(order, number, { ...item.fix, body: `${item.fix.body}\n\n${agreed}` });
      } catch (error) {
        return { ok: false, error: `Couldn't file the fix Ticket: ${errorText(error)}` };
      }
      await noteOnSpec(order, `The owner changed this point of the spec while the Order was being verified:\n\n${quoted}\n\nIt no longer holds. What holds instead is in the fix Ticket "${item.fix.title}".`);
    }
    await deps.closeInboxItem(item, { outcome: changed ? "Rejected" : "Approved", from: command.from });
    const latest = deps.order(orderId);
    const results = (roundOf(latest, number).results ?? []).map(
      (result): ScenarioResult =>
        result.scenarioId === scenarioId ? { ...result, specDecision: changed ? "changed" : "kept", ...(fix && { fixTicketId: fix.id }) } : result,
    );
    const decided = withRound({ ...latest, tickets: [...latest.tickets, ...(fix ? [fix] : [])] }, number, { results });
    await deps.post(decided, {
      author: "Factory",
      text: changed ? `Changed the spec on ${scenarioId}'s point, and filed a fix Ticket for it.` : `Kept the spec: ${scenarioId} is set aside and won't be checked again.`,
      from: command.from,
    });
    if (deps.inbox().some((open) => open.kind === "SpecConflict" && open.orderId === orderId)) return { ok: true, orderId };
    // Counted from this round's own results: after a regrilling, earlier rounds with the same number have left their Tickets behind.
    const filed = results.filter((result) => result.fixTicketId !== undefined).length;
    if (filed === 0) await toMergeGate(orderId, `Verifying round ${number}: nothing is left to fix.`);
    else await afterFailedRound(orderId, number, results, `Verifying round ${number}: filed ${plural(filed, "fix Ticket")}`);
    return { ok: true, orderId };
  }

  /** A comment on the spec's issue. Best effort: the decision counts whether or not the tracker takes it. */
  async function noteOnSpec(order: OrderView, text: string): Promise<void> {
    if (order.spec === undefined) return;
    try {
      await orderTracker(order, order.targetRepo, ports.trackerFor?.(order.targetRepo) ?? ports.tracker).comment(order.spec.ticketId, text);
    } catch (error) {
      console.error(`Foreman could not note the changed spec of Order ${order.id} on its issue`, error);
    }
  }

  /** The evidence files the Verifier Run kept. None if the store can't list them: the verdict still counts. */
  async function evidenceOf(runId: string): Promise<readonly EvidenceFile[]> {
    try {
      return await ports.evidenceStore.list(runId);
    } catch (error) {
      console.error(`Foreman could not list the evidence of Verifier Run ${runId}`, error);
      return [];
    }
  }

  /** Back to Building, where the reconcile loop dispatches the fix Tickets. */
  async function buildFixes(orderId: string, text: string): Promise<void> {
    const building = deps.save({ ...deps.order(orderId), phase: "Building" });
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
      await deps.abandon(deps.order(item.orderId), command.from);
      return { ok: true, orderId: item.orderId };
    }
    await deps.closeInboxItem(item, { outcome: "Approved", from: command.from });
    await buildFixes(item.orderId, "Trying again: building the fix Tickets, then verifying again.");
    return { ok: true, orderId: item.orderId };
  }

  /**
   * The owner decided on a Verifier that failed every attempt: Retry starts the
   * round again with a fresh round of attempts; Stop abandons the Order.
   */
  async function resolveVerifierFailed(item: VerifierFailedItem, command: ResolveInboxItem): Promise<CommandResult> {
    if (command.decision === "reject") {
      await deps.closeInboxItem(item, { outcome: "Rejected", from: command.from });
      await deps.abandon(deps.order(item.orderId), command.from);
      return { ok: true, orderId: item.orderId };
    }
    await deps.closeInboxItem(item, { outcome: "Approved", from: command.from });
    const order = deps.order(item.orderId);
    const { failures: _, retryAt: __, ...fresh } = roundOf(order, item.round);
    const again = deps.save({
      ...order,
      holdout: { ...order.holdout!, rounds: order.holdout!.rounds.map((round) => (round.number === item.round ? fresh : round)) },
    });
    await deps.startWhenAllowed(again, () => attempt(item.orderId, item.round));
    return { ok: true, orderId: item.orderId };
  }

  function roundOf(order: OrderView, number: number): VerifyingRound {
    return order.holdout!.rounds.find((round) => round.number === number)!;
  }

  function withRound(order: OrderView, number: number, change: Partial<VerifyingRound>): OrderView {
    return withHoldout(order, {
      rounds: order.holdout!.rounds.map((round) => (round.number === number ? { ...round, ...change } : round)),
    });
  }

  function withHoldout(order: OrderView, change: Partial<HoldoutView>): OrderView {
    return deps.save({ ...order, holdout: { ...order.holdout!, ...change } });
  }

  /**
   * After a restart, for an Order in Verifying that waits on nobody: its
   * round goes on where it stopped. A round waiting out a retry's backoff
   * retries when it was due (at once if that passed while the factory was
   * down); a round whose Verifier Run was lost or never started starts that
   * attempt again, which isn't a failed attempt; and an Order with no round
   * under way starts one.
   */
  async function recover(orderId: string): Promise<void> {
    const order = deps.order(orderId);
    if (order.phase !== "Verifying" || order.holdout === undefined) return;
    const round = order.holdout.rounds.at(-1);
    if (round === undefined || round.results !== undefined) {
      await deps.startWhenAllowed(order, () => startRound(orderId));
      return;
    }
    if (round.retryAt !== undefined) {
      const wait = Math.max(0, new Date(round.retryAt).getTime() - ports.clock.now().getTime());
      ports.clock.setTimer(wait, () => deps.serially(() => retryRound(orderId, round.number)));
      return;
    }
    const run = order.runs.find((candidate) => candidate.id === round.runId);
    if (run?.status === "Running" || run?.status === "WaitingOnOwner") return;
    await deps.startWhenAllowed(order, () => attempt(orderId, round.number));
  }

  return {
    keepScenarios,
    scenariosToHide,
    startRound,
    dropRound,
    recover,
    verifies,
    finishRound,
    runFailed,
    resolveEscalation,
    resolveVerifierFailed,
    resolveSpecConflict,
  };
}

export type Verifying = ReturnType<typeof createVerifying>;
