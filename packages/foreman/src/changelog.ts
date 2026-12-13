import type { ForemanContext } from "./context.ts";
import { ONBOARDING_FILES } from "./onboarding.ts";
import type { ChangelogView, OrderView, RepoChangelogView } from "./orders.ts";
import { CHANGELOG_ROLE } from "./phase-roles.ts";
import type { CommitSummary, ForemanPorts, RunRequest } from "./ports/index.ts";
import { docsSection, type DocsSection } from "./run-recipe-docs.ts";
import { errorText } from "./text.ts";
import { ticketName } from "./ticket-ids.ts";

/** What the changelog step needs from the Foreman it runs in. */
export interface ChangelogDeps extends Pick<ForemanContext, "order" | "save" | "post"> {
  readonly ports: Pick<ForemanPorts, "repoHost" | "repo">;
  /** Starts an Implementer-kind Run for the Order on its Integration Branch (in `targetRepo` when the request names one). Undefined if it couldn't start. */
  startRun(order: OrderView, request: Pick<RunRequest, "role" | "prompt" | "baseBranch" | "editablePaths" | "targetRepo">): Promise<string | undefined>;
  /** The step is over, whatever came of it: the Order's Verifying round starts. */
  verify(orderId: string): Promise<void>;
}

/** True for an Order with several Target Repos, which writes one changelog entry per repo (#211). */
function manyRepos(order: Pick<OrderView, "targetRepos">): boolean {
  return order.targetRepos.length > 1;
}

/**
 * The changelog Run's prompt for `repo` (the Order's first by default): the
 * Order's spec, that repo's Tickets and their commits, and where the entry goes.
 */
export function changelogPrompt(order: OrderView, changelog: NonNullable<DocsSection["changelog"]>, repo: string = order.targetRepo): string {
  const tickets = order.tickets.filter((ticket) => ticket.targetRepo === repo);
  const commits: CommitSummary[] = tickets.flatMap((ticket) => ticket.commits ?? []);
  const others = order.targetRepos.filter((other) => other !== repo);
  return [
    `You write the changelog entry for the Order "${order.request}" on ${repo}. Your checkout is its Integration Branch${order.integrationBranch ? ` (${order.integrationBranch})` : ""}, which holds every Ticket's finished work${others.length === 0 ? "" : " in this repo"}.`,
    ...(others.length === 0
      ? []
      : ["", `The Order also changes ${others.join(", ")}, which keep${others.length === 1 ? "s" : ""} an entry of ${others.length === 1 ? "its" : "their"} own. Describe only ${repo}'s side of the change.`]),
    "",
    `Add one entry for this Order to ${changelog.path}${changelog.placement === undefined ? "" : `, ${changelog.placement}`}. Follow the file's existing style, headings and sections. Say what changed for the repo's users: new features and behaviour, new or changed config fields and their defaults, warnings, errors, events and provider options. Leave out refactors, tests, Tickets and the factory. If the file already has an entry for this work, bring it up to date instead of adding another.`,
    `Change only ${changelog.path}: the factory fails the Run if your commits change any other file. Commit the entry in one commit, and end with a one-line summary of it.`,
    "",
    "The Order's spec:",
    "",
    order.spec?.body ?? order.request,
    "",
    others.length === 0 ? "Its Tickets:" : `Its Tickets in ${repo}:`,
    ...tickets.map((ticket) => `- ${ticketName(order, ticket.id)}: ${ticket.title}`),
    ...(commits.length === 0
      ? []
      : ["", "The commits they landed on the Integration Branch (read each with `git show <sha>`):", ...commits.map((commit) => `- ${commit.sha.slice(0, 12)} ${commit.subject}`)]),
  ].join("\n");
}

/** The Order's changelog entries, each with its repo: a one-repo Order's one entry, or a multi-repo Order's one per repo. */
function entriesOf(order: OrderView): readonly RepoChangelogView[] {
  if (manyRepos(order)) return order.changelogs ?? [];
  return order.changelog === undefined ? [] : [{ ...order.changelog, targetRepo: order.targetRepo }];
}

/**
 * The Order's changelog entries (#196, #211): when its last Ticket lands, one
 * Implementer-kind Run for each Target Repo whose Run Recipe's Docs section
 * names a `changelog`, which may change only that file, writes that repo's
 * entry on its own branch from the repo's Integration Branch, and the entry
 * lands there before the Verifying round starts, once every repo's Run has
 * ended. Once per Order, not per Ticket, so parallel Tickets never conflict on
 * the file, and a later Verifying round (after fix Tickets) doesn't write
 * another. A Run that fails, or an entry that can't land, never holds the
 * Order or the other repos up: Verifying starts all the same, and the
 * conversation says which entry is missing. The step's state is kept on the
 * Order: `changelog` for a one-repo Order, `changelogs` for a multi-repo one.
 */
export function createChangelog(deps: ChangelogDeps) {
  /** Sets (or, with undefined, drops) `repo`'s entry on the Order. */
  function withEntry(orderId: string, repo: string, entry: ChangelogView | undefined): OrderView {
    const { changelog, changelogs, ...order } = deps.order(orderId);
    if (!manyRepos(order)) return deps.save(entry === undefined ? order : { ...order, changelog: entry });
    const rest = (changelogs ?? []).filter((other) => other.targetRepo !== repo);
    const entries = entry === undefined ? rest : [...rest, { ...entry, targetRepo: repo }];
    return deps.save(entries.length === 0 ? order : { ...order, changelogs: entries });
  }

  /** `repo`'s name in the step's messages: the Order's, for a one-repo Order. */
  function whose(order: OrderView, repo: string): string {
    return manyRepos(order) ? `${repo}'s` : "the Order's";
  }

  /**
   * Every Ticket is done: a changelog Run starts for each repo with Tickets
   * whose Run Recipe names a changelog, if the Order has none yet. True when
   * any started; then the step starts Verifying when the last of them ends.
   * False: Verifying starts now.
   */
  async function start(orderId: string): Promise<boolean> {
    const order = deps.order(orderId);
    if (entriesOf(order).length > 0 || order.integrationBranch === undefined) return false;
    for (const repo of order.targetRepos) {
      if (order.tickets.some((ticket) => ticket.targetRepo === repo)) await startFor(orderId, repo);
    }
    return writing(deps.order(orderId));
  }

  /** Starts `repo`'s changelog Run, if its Run Recipe names a changelog. */
  async function startFor(orderId: string, repo: string): Promise<void> {
    const order = deps.order(orderId);
    let recipe: string | undefined;
    try {
      recipe = await deps.ports.repoHost.readFile(repo, ONBOARDING_FILES.runRecipe);
    } catch (error) {
      const text = manyRepos(order)
        ? `Couldn't read ${repo}'s Run Recipe to find its changelog, so ${repo} has no changelog entry: ${errorText(error)}`
        : `Couldn't read the Run Recipe to find the changelog, so the Order has no changelog entry: ${errorText(error)}`;
      await deps.post(order, { author: "Factory", text });
      return;
    }
    const changelog = docsSection(recipe).docs?.changelog;
    if (changelog === undefined) return;
    const runId = await deps.startRun(order, {
      role: CHANGELOG_ROLE,
      prompt: changelogPrompt(order, changelog, repo),
      baseBranch: order.integrationBranch!,
      editablePaths: [changelog.path],
      // A multi-repo Order's changelog Run works in its repo, and its Cost counts under it.
      ...(manyRepos(order) && { targetRepo: repo }),
    });
    if (runId === undefined) {
      await missing(orderId, repo, changelog.path, "its Run couldn't start");
      return;
    }
    const started = withEntry(orderId, repo, { path: changelog.path, runId, state: "writing" });
    await deps.post(started, { author: "Factory", text: `A changelog Run writes ${whose(started, repo)} entry in ${changelog.path} before Verifying.` });
  }

  /** True while any of the Order's changelog Runs is still writing its entry. */
  function writing(order: OrderView): boolean {
    return entriesOf(order).some((entry) => entry.state === "writing");
  }

  /** The entry the changelog Run `runId` writes, if it is one of the Order's. */
  function entryOf(order: OrderView, runId: string): RepoChangelogView | undefined {
    return entriesOf(order).find((entry) => entry.runId === runId);
  }

  /** True if the Run is one of the Order's changelog Runs. */
  function owns(order: OrderView, runId: string): boolean {
    return entryOf(order, runId) !== undefined;
  }

  async function missing(orderId: string, repo: string, path: string, why: string, runId?: string): Promise<void> {
    const order = withEntry(orderId, repo, { path, ...(runId !== undefined && { runId }), state: "missing", reason: why });
    await deps.post(order, {
      author: "Factory",
      text: `${manyRepos(order) ? repo : "The Order"} has no changelog entry in ${path}: ${why}. Verifying goes on without it; the entry can still be added before the merge.`,
    });
  }

  /** A changelog Run ended: once none of the Order's is still writing, Verifying starts. */
  async function ended(orderId: string): Promise<void> {
    if (!writing(deps.order(orderId))) await deps.verify(orderId);
  }

  /** A changelog Run finished: its commit lands on its repo's Integration Branch, then, once no other is writing, Verifying starts. */
  async function finished(orderId: string, runId: string, branch: string | undefined, commits: readonly string[] | undefined): Promise<void> {
    const order = deps.order(orderId);
    const { path, targetRepo: repo } = entryOf(order, runId)!;
    if (branch === undefined || commits === undefined || commits.length === 0) {
      await missing(orderId, repo, path, "its Run finished without a commit", runId);
    } else {
      let why: string | undefined;
      try {
        const outcome = await deps.ports.repo.merge(repo, {
          from: branch,
          into: order.integrationBranch!,
          message: `Merge the changelog entry for "${order.request}"\n\nFrom ${branch}.`,
        });
        if (!outcome.merged) why = `its branch ${branch} conflicts with the Integration Branch in ${outcome.conflicts.join(", ")}`;
      } catch (error) {
        why = `couldn't merge ${branch} into the Integration Branch: ${errorText(error)}`;
      }
      if (why !== undefined) await missing(orderId, repo, path, why, runId);
      else {
        const written = withEntry(orderId, repo, { path, runId, state: "written" });
        const text = manyRepos(written) ? `${repo}'s changelog entry is on its Integration Branch, in ${path}.` : `The changelog entry is on the Integration Branch, in ${path}.`;
        await deps.post(written, { author: "Factory", text });
      }
    }
    await ended(orderId);
  }

  /** A changelog Run failed or stalled: its repo's entry is missing, and, once no other is writing, Verifying starts. */
  async function failed(orderId: string, runId: string, reason: string): Promise<void> {
    const { path, targetRepo } = entryOf(deps.order(orderId), runId)!;
    await missing(orderId, targetRepo, path, `the changelog Run failed: ${reason.replace(/\.$/, "")}`, runId);
    await ended(orderId);
  }

  /** A changelog Run was cut off through no fault of its own (the plan limit, a restart): its repo's starts again from scratch. */
  async function restart(orderId: string, runId: string): Promise<void> {
    const repo = entryOf(deps.order(orderId), runId)?.targetRepo ?? deps.order(orderId).targetRepo;
    withEntry(orderId, repo, undefined);
    await startFor(orderId, repo);
    await ended(orderId);
  }

  /**
   * After a restart, for an Order in Verifying: true while the changelog step
   * is under way, each Run still at work, or started again if it was lost.
   * False when there is none: Verifying goes on as it would.
   */
  async function recover(orderId: string): Promise<boolean> {
    const under = entriesOf(deps.order(orderId)).filter((entry) => entry.state === "writing");
    if (under.length === 0) return false;
    for (const entry of under) {
      const run = deps.order(orderId).runs.find((candidate) => candidate.id === entry.runId);
      if (run?.status === "Running" || run?.status === "WaitingOnOwner") continue;
      await restart(orderId, entry.runId!);
    }
    return true;
  }

  return { start, owns, finished, failed, restart, recover };
}

export type Changelog = ReturnType<typeof createChangelog>;
