# Holdout Scenarios live in the Brain, outside the Target Repo, and accumulate into a Holdout Suite

Holdout Scenarios are written during grilling and stored in the Brain under their Order, never in the Target Repo. Implementers only see the Target Repo's worktree, so they can't read them. The Verifier gets them read-only. After an Order merges, its scenarios join that repo's Holdout Suite, which the Verifier re-checks on every later Order.

The obvious path would be to commit acceptance tests into the repo. We don't, because an agent that can see the grading criteria tends to optimise for them: StrongDM saw agents write code that just returned `true` to pass tests. Keeping the scenarios hidden, as a holdout set, is what makes the Verifier's verdict mean something. The cost is that the suite lives apart from the code and has to be kept in step through the Brain.

## Consequences

When Verifying fails, the Foreman files fix Tickets and returns the Order to Building, up to 3 times before escalating to the Inbox. Fix Tickets describe the failed behaviour without quoting the scenario text, so the scenarios stay hidden.

Amendment (outdated scenarios): the suite only grew, so once a feature was removed on purpose, its scenarios failed on every later Order and each failure became a fix Ticket for something that wasn't broken. The Verifier may now call a suite scenario outdated, naming what removed it. It never decides alone: the merge Gate shows the owner each one with its reason, and only merging retires it. It can't excuse the Order's own scenarios this way, and an unexplained or doubtful one still fails. The risk left is a behaviour the Order broke by accident and the Verifier took for a removal: it reaches the merge Gate named there, instead of being fixed on its own.

Amendment (spec conflicts, #354): the scenarios are written before the spec, so one can disagree with what the owner then agreed, and the fix Ticket it caused once undid an agreed point without anybody asking. The Verifier now reads the approved spec too, and names the point a scenario of this Order contradicts. As with an outdated scenario it never decides alone: the owner keeps the spec or changes it before anything is filed. The Verifier knowing the spec makes it a little less independent of the work it judges; the alternative, code that spots a contradiction, isn't possible in plain language.
