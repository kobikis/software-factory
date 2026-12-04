# Holdout Scenarios live in the Brain, outside the Target Repo, and accumulate into a Holdout Suite

Holdout Scenarios are written during grilling and stored in the Brain under their Order, never in the Target Repo. Implementers only see the Target Repo's worktree, so they can't read them. The Verifier gets them read-only. After an Order merges, its scenarios join that repo's Holdout Suite, which the Verifier re-checks on every later Order.

The obvious path would be to commit acceptance tests into the repo. We don't, because an agent that can see the grading criteria tends to optimise for them: StrongDM saw agents write code that just returned `true` to pass tests. Keeping the scenarios hidden, as a holdout set, is what makes the Verifier's verdict mean something. The cost is that the suite lives apart from the code and has to be kept in step through the Brain.

## Consequences

When Verifying fails, the Foreman files fix Tickets and returns the Order to Building, up to 3 times before escalating to the Inbox. Fix Tickets describe the failed behaviour without quoting the scenario text, so the scenarios stay hidden.
