/**
 * The order a multi-repo Order's repos reach main in (spec #200): a repo
 * whose Ticket is blocked by a Ticket in another repo merges after that repo.
 * The spec names the order and promises each repo's change is safe on its
 * own in it (its `## Merge order` section); the Tickets' cross-repo blockers
 * must keep to it, and must never make two repos wait on each other.
 */

/** The spec section that names the merge order, as the spec Gate shows it. */
export const MERGE_ORDER_HEADING = "Merge order";

/** For each repo, the repos it merges after, from its Tickets' blockers in other repos. Repos with none are left out. */
export function repoDependencies(
  tickets: readonly { readonly key: string; readonly repo: string; readonly blockedBy: readonly string[] }[],
): Map<string, Set<string>> {
  const repoOf = new Map(tickets.map((ticket) => [ticket.key, ticket.repo]));
  const after = new Map<string, Set<string>>();
  for (const ticket of tickets) {
    for (const blocker of ticket.blockedBy) {
      const blockerRepo = repoOf.get(blocker);
      if (blockerRepo === undefined || blockerRepo === ticket.repo) continue;
      if (!after.has(ticket.repo)) after.set(ticket.repo, new Set());
      after.get(ticket.repo)!.add(blockerRepo);
    }
  }
  return after;
}

/** A cycle among the repos (`a → b → a`, each merging after the next), or undefined when there is none. */
export function repoCycle(after: ReadonlyMap<string, ReadonlySet<string>>): string[] | undefined {
  const done = new Set<string>();
  const visit = (repo: string, path: readonly string[]): string[] | undefined => {
    const seen = path.indexOf(repo);
    if (seen !== -1) return [...path.slice(seen), repo];
    if (done.has(repo)) return undefined;
    for (const next of after.get(repo) ?? []) {
      const cycle = visit(next, [...path, repo]);
      if (cycle) return cycle;
    }
    done.add(repo);
    return undefined;
  };
  for (const repo of after.keys()) {
    const cycle = visit(repo, []);
    if (cycle) return cycle;
  }
  return undefined;
}

/** One line per repo that waits for others, e.g. "kobikis/web merges after kobikis/api.", in `repos` order. */
export function mergeOrderLines(after: ReadonlyMap<string, ReadonlySet<string>>, repos: readonly string[]): string[] {
  return repos
    .filter((repo) => (after.get(repo)?.size ?? 0) > 0)
    .map((repo) => `${repo} merges after ${[...after.get(repo)!].sort((a, b) => repos.indexOf(a) - repos.indexOf(b)).join(" and ")}.`);
}

/**
 * The spec's `## Merge order` section: its text, and the Order's repos in the
 * order it first names them. Undefined when the spec has no such section.
 */
export function specMergeOrder(spec: string, repos: readonly string[]): { readonly text: string; readonly repos: readonly string[] } | undefined {
  const lines = spec.split(/\r?\n/);
  const start = lines.findIndex((line) => new RegExp(`^#{2,6}\\s+${MERGE_ORDER_HEADING}\\s*$`, "i").test(line.trim()));
  if (start === -1) return undefined;
  const level = /^#+/.exec(lines[start]!.trim())![0].length;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => {
    const heading = /^(#+)\s/.exec(line.trim());
    return heading !== null && heading[1]!.length <= level;
  });
  const text = (end === -1 ? rest : rest.slice(0, end)).join("\n").trim();
  if (text === "") return undefined;
  const named = repos
    .map((repo) => ({ repo, at: text.toLowerCase().indexOf(repo.toLowerCase()) }))
    .filter(({ at }) => at !== -1)
    .sort((a, b) => a.at - b.at)
    .map(({ repo }) => repo);
  return { text, repos: named };
}

/**
 * Why the Tickets' cross-repo blockers go against the spec's merge order
 * (a repo blocked by one the spec merges after it), or undefined when they keep to it.
 */
export function againstSpecOrder(after: ReadonlyMap<string, ReadonlySet<string>>, specOrder: readonly string[]): string | undefined {
  for (const [repo, blockers] of after) {
    for (const blocker of blockers) {
      const mine = specOrder.indexOf(repo);
      const theirs = specOrder.indexOf(blocker);
      if (mine !== -1 && theirs !== -1 && mine < theirs) {
        return `a Ticket in ${repo} is blocked by a Ticket in ${blocker}, but the approved spec merges ${repo} first.`;
      }
    }
  }
  return undefined;
}
