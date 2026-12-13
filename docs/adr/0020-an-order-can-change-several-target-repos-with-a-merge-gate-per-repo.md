# An Order can change several Target Repos, with one spec Gate and a merge Gate per repo

Some requests change more than one repo at once. For example, "add an export endpoint and the button that calls it" touches `turncall-builder-api` and `turncall-builder-web`, and the web change can't merge before the api change does. Until now an Order had exactly one Target Repo, so a request like that became two Orders, grilled and specified separately, with nothing to keep them in step.

**An Order now has one or more Target Repos.** Everything about the request happens once per Order:
- grilling, where the PM reads every repo;
- the spec Gate;
- the Holdout Scenarios, and Verifying, with all the repos running together;
- the cost cap, which adds up each repo's estimate;
- the Dossier and the Retro.

Everything about the code happens per repo:
- **Tickets.** Each Ticket belongs to exactly one Target Repo, so one writer per Ticket still holds ([ADR-0002](0002-roles-are-skill-packs-with-one-writer-per-ticket.md)). Work that seems to span two repos is two Tickets, one blocking the other. Blockers can point across repos (`owner/name#n`), and they live in the tracker like any other blocker.
- **The rest of each repo's machinery.** Each repo gets its own Integration Branch, its own Repo image and finish checks, and its own Changelog entry.
- **Merge Gates.** There is one per Target Repo, opened in the order the cross-repo blockers imply. A repo's Gate opens only after the repos it depends on have merged and their post-merge Checks have passed, such as the api's image publish. A cycle is refused when Tickets are cut. The PM must make each repo's change safe on its own in that order, which the spec Gate shows.

An Implementer may read the Order's other repos, read-only, from their Integration Branches. A repo's Run Recipe can name **Companion repos**, the other Target Repos its app needs running. Only the Verifier starts them; finish checks stay one repo.

**Limits.** One Order's Target Repos are all GitHub repos or all Local repos ([ADR-0011](0011-local-repos-get-delivered-branches-the-owner-merges.md)), because a Local repo has no post-merge Checks to wait for. If the owner abandons an Order after some repos merged, those merges stay, and the Dossier records them.

This amends "the two Gates" in [ADR-0019](0019-the-pipeline-stays-in-code-and-is-described-in-the-open-factory-spec.md). The Gates are still decided in code: the spec Gate, and a merge Gate per Target Repo.

## Considered options

- **An Order group: a parent over one ordinary Order per repo, sharing the grilling and the spec.** It would change less of the existing code, since "an Order has exactly one Target Repo" runs through the tracker, the Integration Branch, the merge Gate, the Holdout Suite and the Repo image. It was rejected because it adds a second kind of work to explain on every Surface. It would also split what the owner sees as one request: the cost cap, Verifying and the Dossier would each cover only part of the change.
- **One merge Gate that merges every repo together.** It can't respect a deploy order: the web change must not merge before the api change is merged and published.
- **Placing the same Order on several repos.** That would suit "bump pipecat in every repo", but it is a different need: the same change applied independently to each repo. Placing the Order once per repo already does that.
