import { READINESS_BRANCH_PREFIX, readinessBranch } from "./branches.ts";
import type { CommandResult, ResolveInboxItem } from "./commands.ts";
import type { ForemanContext } from "./context.ts";
import type { ReadinessFailedItem } from "./inbox.ts";
import { MAX_CHECK_OUTPUT } from "./local-tests.ts";
import { ONBOARDING_FILES } from "./onboarding.ts";
import type { OrderView } from "./orders.ts";
import type { AppStartResult, CompanionBoot, FinishCheckRequest, ForemanPorts, TestRunResult } from "./ports/index.ts";
import { targetReposFixed } from "./proposed-repo.ts";
import { readinessFailedTitle, readyToBuild, repoReadiness, type PartProof, type ReadinessPart, type ReadinessProof, type RepoReadiness } from "./readiness-view.ts";
import { companionBoot, MAX_COMPANION_HEALTH_SECONDS } from "./run-recipe-companions.ts";
import { testCommand } from "./run-recipe.ts";
import { MAX_SANDBOX_FAILURES, SANDBOX_RETRY_BACKOFF_MS } from "./sandbox-failures.ts";
import { redactCredentials, redactValues } from "./secret-shapes.ts";
import type { DevSecrets } from "./secrets.ts";
import { errorText, listed } from "./text.ts";

/** How many times a repo's tests, or its app, may fail before the owner is asked: one flaky test doesn't stop an Order. */
export const READINESS_TRIES = 2;

/**
 * How long the app gets to become healthy, whatever its Run Recipe says: the
 * time starts with Boot, which often installs and builds first, and only the
 * owner's Mac decides how long that takes. An app that is up ends the wait.
 */
const APP_SECONDS = MAX_COMPANION_HEALTH_SECONDS;

/** The most of why a check couldn't run that its Inbox item keeps: its start. */
const MAX_ERROR = 1000;

export interface ReadinessDeps extends ForemanContext {
  readonly ports: Pick<ForemanPorts, "agentRunner" | "repo" | "repoHost">;
  /** The image the repo's Runs use, looked at just before: or why it isn't there yet, or why there is none. */
  testImage(targetRepo: string): Promise<{ readonly image: string } | { readonly wait: string } | { readonly unavailable: string }>;
  /** Runs `task` in the Foreman's turn once the repo's image is there. */
  whenImageReady(targetRepo: string, task: () => Promise<void>): void;
  /** The dev values of the repo's Required secrets, for its app alone. Rejects when they can't be read. */
  devSecrets(targetRepo: string): Promise<DevSecrets>;
  /** Runs `task` in the Foreman's turn after `delayMs`. */
  later(delayMs: number, task: () => Promise<void>): void;
  /** Dispatches the Tickets that waited for a check. */
  reconcile(): Promise<void>;
  /** "Fri 4 Dec, 15:45 UTC", in the owner's time zone. */
  ownerTime(at: string): string;
}

/** The checks' own part of the factory's checkpoint; how each Order's repos stand is on the Order. */
export interface ReadinessState {
  /** What passed last in each Target Repo, by its name, on one commit and image. */
  readonly passes: readonly (readonly [string, ReadinessProof])[];
}

/** One of an Order's Target Repos to check. */
interface Check {
  readonly orderId: string;
  readonly targetRepo: string;
}

/** A check under way: the commit and the image both its parts work on, and what they run. */
interface RunningCheck extends Check {
  readonly commit: string;
  readonly image: string;
  /** None: the Run Recipe has no Test section. */
  readonly test?: FinishCheckRequest;
  /** None: the Run Recipe has no app to boot. */
  readonly boot?: CompanionBoot;
}

/** What a proof is about: a commit of the repo's default branch in a sandbox image. */
export type ProvenOn = Pick<RunningCheck, "targetRepo" | "commit" | "image">;

const testsPassed = (result: TestRunResult) => result.outcome === "passed" && result.error === undefined && result.sandbox !== true;
const cameUp = (result: AppStartResult) => result.outcome === "healthy" && result.error === undefined && result.sandbox !== true;

/** What a check that failed for good, or couldn't run, tells the owner besides the repo. */
type Failure = Omit<ReadinessFailedItem, "id" | "kind" | "openedAt" | "title" | "orderId" | "targetRepo">;

/** How a check went so far when nothing went wrong yet. */
const NO_TRIES = { failed: { tests: 0, app: 0 }, notRun: 0 } as const;

/** What ran when it failed. */
type Ran = Pick<Failure, "part" | "command" | "commit">;

const NO_TESTS = "its Run Recipe has no Test section";
const NO_APP = "its Run Recipe lacks a Boot or a Health check command";

/**
 * What the conversation says of a check that passed: what each part showed,
 * now or before (`PartProof.reused`), or why it had nothing to run.
 */
function passedText({ targetRepo, test, boot }: RunningCheck, proof: ReadinessProof, ownerTime: ReadinessDeps["ownerTime"]): string {
  if (test === undefined && boot === undefined) return `${targetRepo}'s Readiness check skipped its tests and its app: ${NO_TESTS}, and ${NO_APP}.`;
  const parts = [
    ...(test === undefined ? [] : [{ proof: proof.tests, now: `its tests (\`${test.command}\`) pass`, before: `its tests (\`${test.command}\`) passed` }]),
    ...(boot === undefined ? [] : [{ proof: proof.app, now: "its app boots healthy", before: "its app booted healthy" }]),
  ];
  const showed = listed(parts.filter((part) => part.proof?.reused !== true).map((part) => part.now));
  const known = listed(parts.flatMap((part) => (part.proof?.reused === true ? [`${part.before} on ${ownerTime(part.proof.at)}`] : [])));
  const same = "on the same commit and image, so";
  const how =
    known === "" ? `${showed}.` : showed === "" ? `${known}, ${same} nothing ran again.` : `${showed}. ${known[0]!.toUpperCase()}${known.slice(1)}, ${same} that part didn't run again.`;
  const skipped = test === undefined ? ` The check skipped its tests: ${NO_TESTS}.` : boot === undefined ? ` The check skipped its app: ${NO_APP}.` : "";
  return `${targetRepo} is ready to build on: ${how}${skipped}`;
}

/**
 * The Readiness check (spec #290): before an Order builds on a Target Repo,
 * code shows that the repo still works, with no agent and no tokens. It starts
 * when the Order goes on to grilling, whatever holds the Order's Runs (Coding
 * Hours, a pause, a cap), and runs beside it: the repo's image is there, its
 * Run Recipe's Test command passes on its default branch, run as a Local
 * repo's `local tests` are, and then its app boots on the same commit and
 * passes its health check, as a Companion repo's is started, with its dev
 * secrets. Only Building waits for it (`mayBuild`).
 *
 * A part that fails runs once more, on the default branch as it is then; the
 * tests don't run again for the app's sake while the commit and the image are
 * the same (`RepoReadiness.proof`). A check
 * that couldn't run (a sandbox that didn't start, a host that can't be
 * reached) isn't the repo's failure: it is tried again after a backoff, up to
 * MAX_SANDBOX_FAILURES times in a row. After either, one Inbox item asks the
 * owner: Check again, or Go on anyway for this Order alone. An image that is
 * still building, or failed and has an item of its own, is waited for.
 *
 * What passed is the factory's, not the Order's (`passes`): the next check of
 * the repo on the same commit and image, whichever Order's, takes it over part
 * by part and runs only the rest. A failure is never taken over, nor is Go on
 * anyway.
 *
 * One check at a time has a sandbox, in the whole factory: the others queue,
 * so a second Order's finds what the first one's proved. An abandoned Order's
 * queued checks are dropped. One at work isn't stopped midway: it keeps the
 * sandbox until it ends, and tells its Order nothing; a pass still counts for
 * the others.
 *
 * Where each check stands is on its Order, so in the checkpoint, and so are
 * the passes; the queue,
 * the sandbox and the tries are in memory, and `recover` starts an unfinished
 * check afresh after a restart.
 */
export function createReadiness(deps: ReadinessDeps) {
  const { ports } = deps;
  /** Checks waiting for the one sandbox, first come first served. */
  const queue: Check[] = [];
  /** The check whose sandbox is at work. */
  let running: RunningCheck | undefined;
  /**
   * Every check this process has in hand (queued, at work, waiting for an image or a backoff), by Order and repo, and how
   * it went so far: each part's failures, and how often in a row it couldn't run.
   */
  const tries = new Map<string, { readonly failed: Readonly<Record<ReadinessPart, number>>; readonly notRun: number }>();

  /** What passed last in each Target Repo, for whichever Order: the factory's own, so it outlives them all. */
  const passes = new Map<string, ReadinessProof>();

  const keyOf = ({ orderId, targetRepo }: Check) => `${orderId} ${targetRepo}`;
  const triesOf = (check: Check) => tries.get(keyOf(check)) ?? NO_TRIES;

  /** The check's repo still waits for it: its Order may have been abandoned, or deleted, meanwhile. */
  function wanted({ orderId, targetRepo }: Check): boolean {
    const order = deps.order(orderId) as OrderView | undefined;
    return order !== undefined && order.phase !== "Abandoned" && order.phase !== "Closed" && repoReadiness(order, targetRepo)?.state === "checking";
  }

  /** Keeps how the check's repo stands on its Order. A repo keeps its number of runs, what it proved, and its place among the Order's repos. */
  function set({ orderId, targetRepo }: Check, change: Partial<RepoReadiness> & Pick<RepoReadiness, "state">): OrderView {
    const order = deps.order(orderId);
    const readiness = order.readiness ?? [];
    const { runs, proof } = repoReadiness(order, targetRepo) ?? { runs: 0 };
    const next = { targetRepo, runs, ...(proof !== undefined && { proof }), ...change } as RepoReadiness;
    const known = readiness.some((candidate) => candidate.targetRepo === targetRepo);
    return deps.save({ ...order, readiness: known ? readiness.map((candidate) => (candidate.targetRepo === targetRepo ? next : candidate)) : [...readiness, next] });
  }

  async function say(order: OrderView, text: string, from?: ResolveInboxItem["from"]): Promise<void> {
    await deps.post(order, { author: "Factory", text, ...(from !== undefined && { from }) });
  }

  /** What was proven on the very commit and image the check is on now: nothing yet, when either changed. */
  function provenOn({ orderId, targetRepo, commit, image }: RunningCheck): ReadinessProof {
    const proof = repoReadiness(deps.order(orderId), targetRepo)?.proof;
    return proof?.commit === commit && proof.image === image ? proof : { commit, image };
  }

  function prove(check: RunningCheck, part: ReadinessPart, outcome: PartProof["outcome"]): void {
    set(check, { state: "checking", proof: { ...provenOn(check), [part]: { outcome, at: deps.now() } } });
  }

  /** Keeps that the part passed for the Orders to come. What passed on another commit or image is of no more use. */
  function remember({ targetRepo, commit, image }: ProvenOn, part: ReadinessPart): void {
    const known = passes.get(targetRepo);
    const same = known?.commit === commit && known.image === image ? known : { commit, image };
    passes.set(targetRepo, { ...same, [part]: { outcome: "passed", at: deps.now() } });
  }

  /** Takes over each part that passed before on the very commit and image the check is on, and that this Order hasn't shown itself. */
  function reuse(check: RunningCheck): void {
    const known = passes.get(check.targetRepo);
    if (known?.commit !== check.commit || known.image !== check.image) return;
    const own = provenOn(check);
    const taken = (part: ReadinessPart) => (own[part] === undefined && known[part] !== undefined ? { [part]: { ...known[part], reused: true } } : {});
    set(check, { state: "checking", proof: { ...own, ...taken("tests"), ...taken("app") } });
  }

  async function begin(check: Check): Promise<void> {
    tries.set(keyOf(check), NO_TRIES);
    await say(set(check, { state: "checking" }), `Checking in the background that ${check.targetRepo} is ready to build on. Building waits for it.`);
    await enqueue(check);
  }

  async function enqueue(check: Check): Promise<void> {
    queue.push(check);
    await next();
  }

  /** Gives the sandbox to the next check that can use it. */
  async function next(): Promise<void> {
    while (running === undefined) {
      const check = queue.shift();
      if (check === undefined) return;
      if (wanted(check)) await run(check);
      else tries.delete(keyOf(check));
    }
  }

  /** Everything is read afresh each time: the image, the default branch's commit and the Run Recipe. */
  async function run(check: Check): Promise<void> {
    const { orderId, targetRepo } = check;
    const chosen = await deps.testImage(targetRepo);
    if ("wait" in chosen) {
      deps.whenImageReady(targetRepo, () => enqueue(check));
      return;
    }
    if ("unavailable" in chosen) return notRun(check, "there is no sandbox image for it", chosen.unavailable);
    let commit: string;
    try {
      commit = await ports.repo.defaultBranchTip(targetRepo);
    } catch (error) {
      return notRun(check, "its default branch couldn't be fetched", errorText(error));
    }
    let recipe: string;
    try {
      recipe = (await ports.repoHost.readFile(targetRepo, ONBOARDING_FILES.runRecipe)) ?? "";
    } catch (error) {
      return notRun(check, "its Run Recipe couldn't be read", errorText(error), { commit });
    }
    const test = testCommand(recipe);
    const boot = companionBoot(recipe);
    const ready: RunningCheck = { ...check, commit, image: chosen.image, ...(test !== undefined && { test }), ...(boot !== undefined && { boot }) };
    reuse(ready);
    await goOn(ready);
  }

  /** Runs the first part that isn't proven yet on this commit and image. None left: the repo is ready. */
  async function goOn(check: RunningCheck): Promise<void> {
    if (provenOn(check).tests === undefined) {
      if (check.test !== undefined) return runTests(check, check.test);
      prove(check, "tests", "skipped");
    }
    if (provenOn(check).app === undefined) {
      if (check.boot !== undefined) return startApp(check, check.boot);
      prove(check, "app", "skipped");
    }
    await passed(check);
  }

  async function runTests(check: RunningCheck, test: FinishCheckRequest): Promise<void> {
    const { orderId, targetRepo, commit, image } = check;
    const ran: Ran = { part: "tests", command: test.command, commit };
    await inSandbox(check, ran, (testBranch) =>
      ports.agentRunner.runTests({ orderId, targetRepo, branch: commit, testBranch, test, image }, (result) => ended(check, testsPassed(result) && "tests", () => tested(check, ran, result))),
    );
  }

  /** The app gets its repo's dev secrets, as a Companion's does, on the commit whose tests passed. */
  async function startApp(check: RunningCheck, boot: CompanionBoot): Promise<void> {
    const { orderId, targetRepo, commit, image } = check;
    const ran: Ran = { part: "app", command: boot.boot, commit };
    let secrets: DevSecrets;
    try {
      secrets = await deps.devSecrets(targetRepo);
    } catch (error) {
      return notRun(check, "its dev secrets couldn't be read", errorText(error), ran);
    }
    const { values } = secrets;
    await inSandbox(check, ran, (appBranch) =>
      ports.agentRunner.startApp({ orderId, targetRepo, appBranch, commit, boot: { ...boot, healthCheckSeconds: APP_SECONDS }, image, ...(Object.keys(values).length > 0 && { secrets: values }) }, (result) =>
        ended(check, cameUp(result) && "app", () => started(check, ran, secrets, result)),
      ),
    );
  }

  /** Takes the one sandbox for a part, on a throwaway branch of its own, until `ended`. */
  async function inSandbox(check: RunningCheck, ran: Ran, start: (branch: string) => Promise<void>): Promise<void> {
    const { orderId, targetRepo } = check;
    const runs = repoReadiness(deps.order(orderId), targetRepo)!.runs + 1;
    set(check, { state: "checking", runs });
    running = check;
    try {
      await start(readinessBranch(orderId, runs));
    } catch (error) {
      running = undefined;
      await notRun(check, "the sandbox couldn't start", errorText(error), ran);
    }
  }

  /** The sandbox is free again. The part that passed in it, if it did, counts for every Order; the rest is taken unless nobody waits for it any more. */
  function ended(check: RunningCheck, shown: ReadinessPart | false, take: () => Promise<void>): Promise<void> {
    return deps.serially(async () => {
      running = undefined;
      if (shown !== false) remember(check, shown);
      if (wanted(check)) await take();
      else tries.delete(keyOf(check));
      await next();
    });
  }

  /** The tests ran, or their sandbox couldn't run them. */
  async function tested(check: RunningCheck, ran: Ran, result: TestRunResult): Promise<void> {
    if (result.error !== undefined || result.sandbox === true) {
      return notRun(check, result.sandbox === true ? "the sandbox couldn't start" : "the sandbox couldn't run its tests", result.error ?? "no reason given.", ran);
    }
    if (testsPassed(result)) return proved(check, "tests");
    await failed(check, "tests", { problem: result.timedOut === true ? "its tests ran past their time limit" : "its tests fail", ...ran, ...outputEnd(result.output) });
  }

  /** The app came up and is stopped again, or didn't, or its sandbox couldn't start it. Whatever it printed may hold its secrets. */
  async function started(check: RunningCheck, ran: Ran, { values, missing }: DevSecrets, result: AppStartResult): Promise<void> {
    const clean = (text: string) => redactValues(text, Object.values(values));
    if (result.error !== undefined || result.sandbox === true) {
      return notRun(check, result.sandbox === true ? "the sandbox couldn't start" : "the sandbox couldn't start its app", clean(result.error ?? "no reason given."), ran);
    }
    if (cameUp(result)) return proved(check, "app");
    await failed(check, "app", {
      problem: "its app didn't come up",
      ...ran,
      ...(result.reason !== undefined && { reason: redactCredentials(clean(result.reason)).slice(0, MAX_ERROR) }),
      ...(missing.length > 0 && { missingSecrets: missing }),
      ...outputEnd(clean(result.output ?? "")),
    });
  }

  /** The end of what a part printed. Redacted before it is cut, so no credential's end is left at the start of what is kept. */
  function outputEnd(printed = ""): Pick<Failure, "output"> {
    const output = redactCredentials(printed).slice(-MAX_CHECK_OUTPUT);
    return output === "" ? {} : { output };
  }

  async function proved(check: RunningCheck, part: ReadinessPart): Promise<void> {
    prove(check, part, "passed");
    tries.set(keyOf(check), { ...triesOf(check), notRun: 0 });
    await goOn(check);
  }

  /** The repo's own failure: the part runs once more, in its turn, and then the owner is asked. */
  async function failed(check: RunningCheck, part: ReadinessPart, failure: Failure): Promise<void> {
    const before = triesOf(check).failed;
    const times = before[part] + 1;
    if (times >= READINESS_TRIES) return askOwner(check, failure);
    tries.set(keyOf(check), { failed: { ...before, [part]: times }, notRun: 0 });
    queue.push({ orderId: check.orderId, targetRepo: check.targetRepo });
  }

  /** It couldn't be checked, which isn't the repo's doing: tried again after a backoff, until its limit. */
  async function notRun(check: Check, problem: string, error: string, ran: Ran = {}): Promise<void> {
    const before = triesOf(check);
    const times = before.notRun + 1;
    if (times >= MAX_SANDBOX_FAILURES) return askOwner(check, { problem, notRun: true, error: redactCredentials(error).slice(0, MAX_ERROR), ...ran });
    tries.set(keyOf(check), { ...before, notRun: times });
    deps.later(SANDBOX_RETRY_BACKOFF_MS, () => enqueue(check));
  }

  async function passed(check: RunningCheck): Promise<void> {
    tries.delete(keyOf(check));
    await say(set(check, { state: "passed" }), passedText(check, provenOn(check), deps.ownerTime));
    await build(check);
  }

  async function askOwner(check: Check, failure: Failure): Promise<void> {
    const { orderId, targetRepo } = check;
    tries.delete(keyOf(check));
    const title = readinessFailedTitle({ targetRepo, problem: failure.problem, ...(failure.notRun === true && { notRun: true }) });
    await say(set(check, { state: "failed" }), `${title}. Building waits for you in the Inbox.`);
    await deps.openInboxItem({ kind: "ReadinessFailed", title, orderId, targetRepo, ...failure });
  }

  /** An Order in Building may have Tickets that waited for this. */
  async function build({ orderId }: Check): Promise<void> {
    if (deps.order(orderId).phase === "Building") await deps.reconcile();
  }

  /** The Order goes on to grilling: each of its Target Repos that wasn't checked for it yet is, in the background. */
  async function start(orderId: string): Promise<void> {
    for (const targetRepo of deps.order(orderId).targetRepos) {
      if (repoReadiness(deps.order(orderId), targetRepo) === undefined) await begin({ orderId, targetRepo });
    }
  }

  return {
    start,

    /** Onboarding's proof of a repo's tests counts too, for the commit and the image it is about. */
    remember,

    /**
     * First thing after a restart, once the sandboxes a killed factory left
     * are stopped: the throwaway branches its checks worked on go, in the
     * clone of every repo it was still checking, for an abandoned Order too.
     * One that can't be removed is only logged: no check uses its name again.
     */
    async removeLeftovers(orders: readonly OrderView[]): Promise<void> {
      const cutOff = orders.flatMap((order) => order.readiness ?? []).filter(({ state, runs }) => state === "checking" && runs > 0);
      for (const targetRepo of new Set(cutOff.map((readiness) => readiness.targetRepo))) {
        try {
          const { failed } = await ports.repo.deleteBranches(targetRepo, READINESS_BRANCH_PREFIX);
          for (const { branch, error } of failed) console.warn(`Foreman could not delete branch ${branch}, which a Readiness check left in ${targetRepo}: ${error}`);
        } catch (error) {
          console.warn(`Foreman could not delete the branches that Readiness checks left in ${targetRepo}: ${errorText(error)}`);
        }
      }
    },

    /**
     * After a restart, with the Runs of `orders` (every open Order) taken up
     * again: each check the factory went down on, wherever it was, runs again
     * with its two tries, less the parts that passed on the same commit and
     * image, and says nothing new. An open item
     * and the owner's Go on anyway were kept with the Order. An Order saved
     * before the check existed has none: one still in its first grilling gets
     * it now, and one past that builds without it.
     */
    async recover(orders: readonly OrderView[]): Promise<void> {
      for (const order of orders) {
        if (order.readiness === undefined && order.phase === "Grilling" && !targetReposFixed(order)) await start(order.id);
      }
      for (const { id: orderId, readiness } of orders) {
        for (const { targetRepo, state } of readiness ?? []) {
          const check = { orderId, targetRepo };
          if (state !== "checking" || tries.has(keyOf(check))) continue;
          tries.set(keyOf(check), NO_TRIES);
          queue.push(check);
        }
      }
      await next();
    },

    /** Whether the Order may start Implementer Runs: every check of its Target Repos passed, or the owner let it through. */
    mayBuild(orderId: string): boolean {
      return readyToBuild(deps.order(orderId));
    },

    /** Check again starts the check afresh, with its two tries. Go on anyway lets this Order, and no other, build on the repo as it is. */
    async resolve(item: ReadinessFailedItem, command: ResolveInboxItem): Promise<CommandResult<ResolveInboxItem>> {
      const { orderId, targetRepo } = item;
      const check = { orderId, targetRepo };
      if (command.decision === "approve") {
        await deps.closeInboxItem(item, { outcome: "Approved", from: command.from });
        await begin(check);
        return { ok: true, orderId };
      }
      await deps.closeInboxItem(item, { outcome: "Rejected", from: command.from });
      await say(set(check, { state: "allowed" }), `Building goes on without ${targetRepo} passing its Readiness check, as you chose.`, command.from);
      await build(check);
      return { ok: true, orderId };
    },

    snapshot(): ReadinessState {
      return { passes: [...passes] };
    },

    /** Missing from checkpoints saved before the factory kept what passed. */
    restore(state: ReadinessState | undefined): void {
      for (const [targetRepo, proof] of state?.passes ?? []) passes.set(targetRepo, proof);
    },

    /** The image the check at work uses, which no clean-up may remove. */
    imagesInUse(): readonly string[] {
      return running === undefined ? [] : [running.image];
    },
  };
}

export type Readiness = ReturnType<typeof createReadiness>;
