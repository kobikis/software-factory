# Roles are skill packs on a single writer per Ticket, not parallel layer agents

PM, backend, frontend, data and devops are Roles: bundles of skills, permissions and a review perspective. They are not separate agents writing code side by side.

- The PM Role runs grilling → spec → Tickets.
- Each Ticket is a vertical slice with exactly one Implementer. That Implementer gets the Role skills matching the Ticket's labels.
- The other Roles join as read-only Reviewers.
- Devops gets the narrowest permissions.

A "backend agent + frontend agent" split would break the vertical slicing `to-tickets` relies on. It would also create parallel writers on one feature, which Cognition (2025, revisited April 2026) and the MAST failure study found to be the failing multi-agent shape. Parallelism comes from working several Tickets of the Frontier at once, not from several writers on one Ticket.

Amendment (spec #84, Lenses): besides its Role Reviewers, a Ticket gets read-only Lens Reviewers (security, privacy, doubt) chosen by the PM's risk and areas and by the files a pass changed. They are still Reviewers, never writers: same permissions, verdicts and shared round limit, so a Ticket keeps exactly one Implementer.

Amendment (spec #84, evidence and honest verdicts): An Implementer ends each pass with an evidence map (each acceptance criterion and the committed file that proves it), which the Foreman checks against the Ticket and the attempt's commits before any Reviewer runs, and hands to the Reviewers. Reviewers mark findings blocking or non-blocking, and a verdict that contradicts its findings gets that Reviewer asked once more, then counts as a failed review (README "Evidence maps").
