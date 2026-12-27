# A small Order is planned in one Run, and code decides what counts as small

Builds on ADR-0001, ADR-0006 and ADR-0019 (spec #301). Every Order got three PM Runs before any code was written: grilling, the spec, the Tickets. For a change that one agent finishes in one sitting, that planning can cost more than the work.

**What it skips.** When the grilling PM judges that one Implementer can finish the request as one Ticket, its last message carries a short spec and that Ticket, in a tagged block beside the Holdout Scenarios. No to-spec Run and no Ticketing Run follow. Skipping them loses little: both work from the grilling's transcript, which its PM already has in its context. The seam check goes too, since the owner reads in the spec where the tests go.

**What it doesn't skip.** No Gate and no proof:

- The owner is still grilled about anything unclear.
- The Order still stops at the spec Gate, which holds the spec and its one Ticket. Approving both is what starts Building.
- Holdout Scenarios, the finish check, the Diff check, the Verifier and the merge Gate are the same as for any Order.
- The Ticket is published by the same code as a Ticketing Run's Tickets.

**Code has the last word.** The PM proposes; rules in the Foreman decide. The plan is used only when:

- the Order has one Target Repo, and the PM isn't waiting for an answer about another;
- it is the Order's first plan: no spec of it was rejected, or approved, before;
- it holds a spec and exactly one Ticket, which passes the checks a Ticketing Run's Tickets pass;
- that Ticket isn't high risk;
- neither the spec nor the Ticket repeats a Holdout Scenario, and the scenarios are known, so that this can be checked.

Any other plan is dropped and the Order is planned in full, with one line in its conversation saying why. The PM isn't asked again: the full path always works, and costs only what it always did.

**Holdout Scenarios stay hidden.** One Run now writes the scenarios and the text its Implementers read, so ADR-0006 needs more care here. The scenarios are taken out of the whole message first, and only then is the plan read, so a scenario block inside the plan goes too. A block that lost its beginning or its end takes with it everything it could have held. The last rule above catches a scenario the PM copied into its plan, also with other punctuation, casing or markdown.

**How this fits ADR-0019.** The pipeline stays in code. That ADR rejected a file that could "skip Grilling, add a gate", because each switch is a guarantee to prove again, and left room for single changes with a spec of their own. This is one. No repo, file or Setting turns it on, no prompt can widen it, and the phases are the same: a small Order passes through Ticketing without a Run.

## Considered Options

- **Let the owner mark an Order as small:** the owner would size their own requests, before the grilling has shown what they involve. Rejecting the spec already sends an Order to full planning.
- **Ask the PM to fix a plan that can't be used:** one more turn, for an answer the full path gives anyway.
- **Allow a few Tickets:** how to split the work, and in what order, is what a Ticketing Run is for.
- **A cheaper model for the full path:** it saves less, and it would plan large Orders worse as well.

## Consequences

- An Order keeps how it was planned (`OrderView.planning`), so small and full Orders can be compared later.
- A wrongly small Order isn't stuck: the owner can reject its spec, and feedback at the merge Gate and the Verifier's fix Tickets add Tickets as before.
- Orders from before this are planned in full.

Amendment (no Role Reviewer for the planned Ticket): at first a small Order's Ticket got its Role Reviewers like any other. They cost a good part of so small an Order, and seldom sent its work back. Now the Ticket the Order was planned with gets none. What still judges its work is the finish check, the Diff check, the evidence map, the Verifier with the Holdout Scenarios, and the owner at the merge Gate. Its Lenses stay: changed sign-in files, or changed files that can't be read, bring the security Lens, and the docs Lens runs where a repo asks for it. A small Order's later Tickets, from a failed Holdout Scenario or merge Gate feedback, get their Role Reviewers, because the first Ticket's work wasn't enough. The price is that no agent reads the planned Ticket's code for quality: a flaw that no test or scenario shows is left for the owner to see. The spec Gate says so before the owner approves.
