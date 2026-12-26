---
status: proposed
---

# A second vendor reviews high-risk Tickets, only in Target Repos the owner allows

Builds on ADR-0002, ADR-0007 and ADR-0012. Proposed: it is built only if the Benchmark shows the factory solves more tasks than the Baseline.

Every agent in the factory runs on Claude, so a Reviewer can share the blind spots of the Implementer it judges. A **Second-vendor Reviewer** adds a review by a model from another company, OpenAI's Codex first.

**What it does.** A high-risk Ticket gets one Second-vendor Reviewer, which reads the whole change rather than one Role's side of it. It is added to the Role Reviewers and Lenses and replaces none of them. It follows their rules: read-only, findings marked blocking or not, and the shared round limit. Only high risk, because a Ticket without a rating counts as medium, so "medium and up" would mean nearly every Ticket.

**Who sees the code.** The Reviewer's company receives the repo's code, and that can't be undone. So it is off for every Target Repo until the owner allows that repo.

**Credentials.** The OpenAI API key is kept in the Keychain and added by the sandbox gateway, on a route of its own, as Claude's is. A sandbox never holds it, and gets that route only for a Second-vendor Reviewer's Run.

**Cost.** Codex reports tokens, not dollars. The factory works out the Cost from a price list in Settings, and it counts toward the same Run, Order and monthly limits. The owner picks the model when connecting the key; there is no default.

**When it can't review** (OpenAI is down, the key is refused, or its answer has no usable verdict), it is tried once more. After that the Ticket goes on with its other Reviewers, and the Ticket and the merge Gate both say that the second vendor didn't review it.

## Considered Options

- **Replace a Claude Reviewer:** costs less, but loses a review we know if the new one turns out weak.
- **Review every Ticket:** the most coverage, but adds a review to every round before we know it helps. The Benchmark can switch it on for every Ticket to measure that.
- **Block the Ticket until the second vendor answers:** a second company's outage would then stop Orders that the factory could otherwise finish.
- **Sign in with a ChatGPT plan:** no per-token bill, but it puts a personal sign-in where the factory uses an API key.
