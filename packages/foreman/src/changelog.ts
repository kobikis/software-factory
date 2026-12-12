import type { ForemanContext } from "./context.ts";
import { ONBOARDING_FILES } from "./onboarding.ts";
import type { ChangelogView, OrderView } from "./orders.ts";
import { CHANGELOG_ROLE } from "./phase-roles.ts";
import type { CommitSummary, ForemanPorts, RunRequest } from "./ports/index.ts";
import { docsSection, type DocsSection } from "./run-recipe-docs.ts";
import { errorText } from "./text.ts";

/** What the changelog step needs from the Foreman it runs in. */
export interface ChangelogDeps extends Pick<ForemanContext, "order" | "save" | "post"> {
  readonly ports: Pick<ForemanPorts, "repoHost" | "repo">;
  /** Starts an Implementer-kind Run for the Order on its Integration Branch. Undefined if it couldn't start. */
  startRun(order: OrderView, request: Pick<RunRequest, "role" | "prompt" | "baseBranch" | "editablePaths">): Promise<string | undefined>;
  /** The step is over, whatever came of it: the Order's Verifying round starts. */
  verify(orderId: string): Promise<void>;
}

/** The changelog Run's prompt: the Order's spec, its Tickets and their commits, and where the entry goes. */
export function changelogPrompt(order: OrderView, changelog: NonNullable<DocsSection["changelog"]>): string {
  const commits: CommitSummary[] = order.tickets.flatMap((ticket) => ticket.commits ?? []);
  return [
    `You write the changelog entry for the Order "${order.request}" on ${order.targetRepo}. Your checkout is its Integration Branch${order.integrationBranch ? ` (${order.integrationBranch})` : ""}, which holds every Ticket's finished work.`,
    "",
    `Add one entry for this Order to ${changelog.path}${changelog.placement === undefined ? "" : `, ${changelog.placement}`}. Follow the file's existing style, headings and sections. Say what changed for the repo's users: new features and behaviour, new or changed config fields and their defaults, warnings, errors, events and provider options. Leave out refactors, tests, Tickets and the factory. If the file already has an entry for this work, bring it up to date instead of adding another.`,
    `Change only ${changelog.path}: the factory fails the Run if your commits change any other file. Commit the entry in one commit, and end with a one-line summary of it.`,
    "",
    "The Order's spec:",
    "",
    order.spec?.body ?? order.request,
    "",
    "Its Tickets:",
    ...order.tickets.map((ticket) => `- #${ticket.id}: ${ticket.title}`),
    ...(commits.length === 0
      ? []
      : ["", "The commits they landed on the Integration Branch (read each with `git show <sha>`):", ...commits.map((commit) => `- ${commit.sha.slice(0, 12)} ${commit.subject}`)]),
  ].join("\n");
}

/**
 * The Order's one changelog entry (#196): when its last Ticket lands and the
 * Run Recipe's Docs section names a `changelog`, one Implementer-kind Run,
 * which may change only that file, writes the entry on its own branch from
 * the Integration Branch, and the entry lands there before the Verifying round
 * starts. Once per Order, not per Ticket, so parallel Tickets never conflict
 * on the file, and a later Verifying round (after fix Tickets) doesn't write
 * another. A Run that fails, or an entry that can't land, never holds the
 * Order up: Verifying starts all the same, and the conversation says the
 * entry is missing. The step's state is kept on the Order (`changelog`).
 */
export function createChangelog(deps: ChangelogDeps) {
  function withChangelog(orderId: string, changelog: ChangelogView | undefined): OrderView {
    const { changelog: _, ...order } = deps.order(orderId);
    return deps.save(changelog === undefined ? order : { ...order, changelog });
  }

  /**
   * Every Ticket is done: the changelog Run starts, if the Order has none yet
   * and its Run Recipe names a changelog. True when it started; then the step
   * starts Verifying when it ends. False: Verifying starts now.
   */
  async function start(orderId: string): Promise<boolean> {
    const order = deps.order(orderId);
    if (order.changelog !== undefined || order.integrationBranch === undefined) return false;
    let recipe: string | undefined;
    try {
      recipe = await deps.ports.repoHost.readFile(order.targetRepo, ONBOARDING_FILES.runRecipe);
    } catch (error) {
      await deps.post(order, { author: "Factory", text: `Couldn't read the Run Recipe to find the changelog, so the Order has no changelog entry: ${errorText(error)}` });
      return false;
    }
    const changelog = docsSection(recipe).docs?.changelog;
    if (changelog === undefined) return false;
    const runId = await deps.startRun(order, {
      role: CHANGELOG_ROLE,
      prompt: changelogPrompt(order, changelog),
      baseBranch: order.integrationBranch,
      editablePaths: [changelog.path],
    });
    if (runId === undefined) {
      await missing(orderId, changelog.path, "its Run couldn't start");
      return false;
    }
    const writing = withChangelog(orderId, { path: changelog.path, runId, state: "writing" });
    await deps.post(writing, { author: "Factory", text: `A changelog Run writes the Order's entry in ${changelog.path} before Verifying.` });
    return true;
  }

  /** True if the Run is the Order's changelog Run. */
  function owns(order: OrderView, runId: string): boolean {
    return order.changelog?.runId === runId;
  }

  async function missing(orderId: string, path: string, why: string, runId?: string): Promise<void> {
    const order = withChangelog(orderId, { path, ...(runId !== undefined && { runId }), state: "missing", reason: why });
    await deps.post(order, {
      author: "Factory",
      text: `The Order has no changelog entry in ${path}: ${why}. Verifying goes on without it; the entry can still be added before the merge.`,
    });
  }

  /** The changelog Run finished: its commit lands on the Integration Branch, then Verifying starts. */
  async function finished(orderId: string, runId: string, branch: string | undefined, commits: readonly string[] | undefined): Promise<void> {
    const order = deps.order(orderId);
    const { path } = order.changelog!;
    if (branch === undefined || commits === undefined || commits.length === 0) {
      await missing(orderId, path, "its Run finished without a commit", runId);
    } else {
      let why: string | undefined;
      try {
        const outcome = await deps.ports.repo.merge(order.targetRepo, {
          from: branch,
          into: order.integrationBranch!,
          message: `Merge the changelog entry for "${order.request}"\n\nFrom ${branch}.`,
        });
        if (!outcome.merged) why = `its branch ${branch} conflicts with the Integration Branch in ${outcome.conflicts.join(", ")}`;
      } catch (error) {
        why = `couldn't merge ${branch} into the Integration Branch: ${errorText(error)}`;
      }
      if (why !== undefined) await missing(orderId, path, why, runId);
      else await deps.post(withChangelog(orderId, { path, runId, state: "written" }), { author: "Factory", text: `The changelog entry is on the Integration Branch, in ${path}.` });
    }
    await deps.verify(orderId);
  }

  /** The changelog Run failed or stalled: the entry is missing, and Verifying starts. */
  async function failed(orderId: string, runId: string, reason: string): Promise<void> {
    await missing(orderId, deps.order(orderId).changelog!.path, `the changelog Run failed: ${reason.replace(/\.$/, "")}`, runId);
    await deps.verify(orderId);
  }

  /** The changelog Run was cut off through no fault of its own (the plan limit, a restart): it starts again from scratch. */
  async function restart(orderId: string): Promise<void> {
    withChangelog(orderId, undefined);
    if (!(await start(orderId))) await deps.verify(orderId);
  }

  /**
   * After a restart, for an Order in Verifying: true while the changelog step
   * is under way, its Run still at work, or started again if it was lost.
   * False when there is none: Verifying goes on as it would.
   */
  async function recover(orderId: string): Promise<boolean> {
    const order = deps.order(orderId);
    if (order.changelog?.state !== "writing") return false;
    const run = order.runs.find((candidate) => candidate.id === order.changelog!.runId);
    if (run?.status === "Running" || run?.status === "WaitingOnOwner") return true;
    await restart(orderId);
    return true;
  }

  return { start, owns, finished, failed, restart, recover };
}

export type Changelog = ReturnType<typeof createChangelog>;
