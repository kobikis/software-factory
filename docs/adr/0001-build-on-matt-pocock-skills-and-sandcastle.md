# Build a thin Foreman on Matt Pocock's skills and Sandcastle, with GitHub Issues as task state

The factory is a thin coordinator (the Foreman) on top of existing pieces:
- Matt Pocock's skills define the process: grill-with-docs → to-spec → to-tickets → tdd → code-review.
- Sandcastle runs each agent in an isolated sandbox and worktree.
- GitHub Issues holds live Ticket state and blocking links.

The Foreman is a stateless loop that re-reads GitHub on each pass, in the style of OpenAI's Symphony. It needs no database to recover after a restart. We chose this because the skills already turn an idea into tickets with dependencies and work the ready ones in parallel; any other orchestrator would add a second process that competes with them.

## Considered Options

- **BAND for Developers** as the coordination layer. Rejected: closed source, needs a vendor account, launched in October 2026, and it splits the process between BAND and the skills.
- **Forking open-source orchestrators** (Fusion, Agent Orchestrator, vibe-kanban) plus NanoClaw or OpenClaw for Slack. Rejected: each brings its own pipeline that fights the skills, and we would maintain two forks plus the glue between them.
- **Claude Code agent teams** as the runtime. Rejected: experimental, doesn't spawn teammates in headless `-p` mode, and allows one team per session.
- **Temporal or another durable-execution engine.** Deferred: too much infrastructure for one user. Revisit if this becomes a team product or a cloud fleet.

## Consequences

The Foreman is effectively tied to TypeScript, the language Sandcastle is written in. Changes to Matt's skills or to Sandcastle reach us as upstream changes, so pin their versions.
