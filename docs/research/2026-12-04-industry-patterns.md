# Software factory: industry patterns research (2026-12-04)

Status: research notes gathered during the initial grilling session.

## Systems studied

| System | Shape | Key facts | Source |
|---|---|---|---|
| OpenAI Symphony (Apr 2026) | Spec-only orchestrator, Linear as control plane | Poll/reconcile tick; claim states Unclaimed/Claimed/Running/RetryQueued/Released; one workspace dir per issue; blockers form a DAG; restart recovery "without requiring a persistent database"; orchestrator never writes the tracker, agents move tickets to a handoff state (Human Review); dashboard "must not be required for correctness"; backoff min(10s·2^(n-1), 5m), 5m stall kill. Lesson: "treating agents as rigid nodes in a state machine doesn't work well" → objectives. Self-reported +500% landed PRs. | https://openai.com/index/open-source-codex-orchestration-symphony/ |
| StrongDM Software Factory (Feb 2026) | Non-interactive: spec + scenarios → agents converge with no human review | Scenarios kept outside the codebase as a holdout set; "satisfaction" = share of trajectories that likely satisfy the user; Digital Twin Universe = behavioural clones of Okta/Jira/Slack/Google; ≥$1,000/day tokens per engineer; Attractor = "graph of phases", NL edge conditions, resumable from checkpoints. Critique: AI-as-judge is circular; agents once wrote `return true` to pass tests. | https://simonwillison.net/2026/Feb/7/software-factory/ · https://factory.strongdm.ai/ · https://law.stanford.edu/2026/02/08/built-by-agents-tested-by-agents-trusted-by-whom/ |
| OpenAI harness engineering (Feb 2026) | Agent-first repo | Team's job = design environments, specify intent, build feedback loops; ~100-line AGENTS.md as a map into a structured `docs/` system of record; a single big AGENTS.md failed. | https://openai.com/index/harness-engineering/ |
| Gas Town + Beads (Yegge, v1.0 Apr 2026) | 20–30 parallel agents | Mayor (coordinator) creates convoys of beads and slings them to Polecat workers; Refinery merges; Witness watches; state is git-backed, survives restarts. Criticised as poorly designed and expert-only. | https://github.com/gastownhall/gastown · https://maggieappleton.com/gastown |
| Cognition "Don't build multi-agents" (2025) → "What's actually working" (Apr 2026) | Position paper | Parallel-writer swarms still fail; what works is agents contributing intelligence while **writes stay single-threaded**; read-only subagents are fine. | https://cognition.ai/blog/dont-build-multi-agents · https://cognition.ai/blog/multi-agents-working |
| Anthropic multi-agent research system | Orchestrator–worker | +90% vs single agent on breadth-first research; ~15× tokens vs chat; subagents need objective, output format, tool guidance, boundaries; bad fit when agents share lots of context. | https://www.anthropic.com/engineering/multi-agent-research-system |
| MAST (Berkeley, NeurIPS 2025) | Failure taxonomy of MetaGPT, ChatDev, etc. | 14 failure modes in 3 groups: system design, inter-agent misalignment, task verification; ChatDev 33% correct on ProgramDev. | https://arxiv.org/abs/2503.13657 |
| BMAD / Spec Kit / Kiro | Spec-driven development | BMAD: Analyst → PM (PRD) → Architect → Scrum Master → Dev → QA. Spec Kit: specify → plan → tasks → implement. Kiro: SDD inside an IDE. | https://dev.to/willtorber/spec-kit-vs-bmad-vs-openspec-choosing-an-sdd-framework-in-2026-d3j |
| Linear agents / GitHub Agent HQ / Factory Droids | Tracker- and chat-native delegation | Assign an issue to an agent like a person; Mission Control shows sessions, dispatches and steers; agents only commit to designated branches; Factory triggers from Slack/Jira/schedule but gets no thread history. | https://linear.app/docs/agents-in-linear · https://github.blog/news-insights/product-news/welcome-home-agents/ · https://docs.factory.ai/web/automations.md |
| BAND for Developers (Oct 2026) | Closed agent-comms layer + desktop app | Agents keep their own models and tools; BAND carries handoffs and shows ownership, questions, blockers, progress. | https://siliconangle.com/2026/10/16/band-launches-desktop-app-for-developer-collaboration-and-control-of-multiple-ai-coding-agents/ |
| Vibe Kanban / Conductor / Claude Squad | Parallel-worktree UIs | Card = worktree = agent; diff review is the main UX. | https://www.augmentcode.com/tools/open-source-agent-orchestrators |
| Matt Pocock Sandcastle | TS library: `run()` an agent in a sandbox, branch strategy, merge back | Agents: claudeCode/codex/cursor/copilot/opencode/pi. Sandboxes: Seatbelt (macOS) / Bubblewrap native, Docker/Podman, Daytona/E2B/Modal/Sprites/Vercel. Branch strategies: head / merge-to-head / named branch in a worktree. Host+sandbox hooks, structured output, session resume/fork, `maxBudgetUsd` per invocation, stream events. Open proposal: agent posts question as an issue comment + `needs-info` label, host polls for the answer. | https://github.com/mattpocock/sandcastle · https://github.com/mattpocock/sandcastle/issues/505 |
| Claude Code agent teams | Experimental: lead + teammates, shared task list, mailbox | Disabled by default; not spawned in `-p` mode; one team per session; lead fixed; hooks TaskCreated/TaskCompleted/TeammateIdle can block. Interactive tool, not a server runtime. | https://code.claude.com/docs/en/agent-teams |
| Claude Managed Agents | Hosted harness, sessions API (beta) | Stateful long-running sessions; Anthropic cloud or self-hosted sandbox (Cloudflare, Daytona, Modal, Vercel). | https://platform.claude.com/docs/en/managed-agents/overview |
| Claude Tag (Jun 2026) | Anthropic's agent in Slack | Team/Enterprise only; one shared agent identity per channel; spend limits per org/channel; audit trail. | https://www.anthropic.com/news/introducing-claude-tag |
| Slack agent APIs | Bolt (JS 4.7 / Py 1.28) | Assistant threads, `setStatus`, `chat.startStream`, thinking steps, feedback buttons, `slack create agent`; Agent SDK supported. | https://docs.slack.dev/ai/developing-agents |
| Hook-based observability | Claude Code hooks → server → WebSocket UI | disler multi-agent observability (Bun + SQLite + Vue, 12 hook events); OTel metrics/logs, traces in beta. | https://github.com/disler/claude-code-hooks-multi-agent-observability · https://code.claude.com/docs/en/agent-sdk/observability |
| Durable execution | Temporal / Inngest / Restate | Replit reportedly runs coding agents on Temporal; "you don't need Temporal yet" camp says a reconcile loop + checkpoints is enough at small scale. | https://martinfowler.com/articles/durable-execution-agents.html |
| OpenClaw / NanoClaw | Personal assistants | Single gateway process (hub and spoke over channels); MEMORY.md + daily notes; SKILL.md skills; heartbeat every ~30 min, silent by default; cron. Security: textbook lethal trifecta (private data + untrusted content + outbound channel), persistence enables delayed injection, CVE-2026-25253, memory/skills treated as trusted instructions. | https://www.paloaltonetworks.com/blog/ai-security/why-moltbot-may-signal-ai-crisis/ · https://www.trendmicro.com/en_gb/research/26/c/cisos-in-a-pinch-a-security-analysis-openclaw.html |

## Patterns worth adopting

1. **The tracker holds the state; the orchestrator is a stateless reconciler.** (Symphony, Gas Town, Linear, Agent HQ)
2. **Deterministic outer layer, agentic inside.** A coarse state machine per Order lives in code; agents work freely inside each phase. (Symphony lesson + Attractor's checkpointed phase graph)
3. **One writer per Ticket; specialists only read.** (Cognition 2026, MAST)
4. **Vertical slices over layer-based teams.** Matt's `to-tickets` rules conflict with separate backend and frontend writers.
5. **An isolated workspace per Run:** a worktree plus a sandbox. (Sandcastle, Symphony, vibe-kanban)
6. **Holdout acceptance scenarios**, kept out of the implementer's sight, checked by a separate Verifier. A human still merges. (StrongDM + its critics)
7. **Invest in the agent's environment** after every Order: AGENTS.md as a map, a `docs/` system of record, `/retro`. (OpenAI, Matt)
8. **Status comes from events, not from asking agents.** Hooks and stream events feed an event log; the UI is never needed for correctness. (disler, Symphony)
9. **Agent questions become blockers:** `needs-info` label plus a Slack ping; the reply resumes the Run. (Sandcastle #505, BAND)
10. **Separate trust zones for the assistant and the factory** (lethal trifecta).
11. **Hard budgets** per Run and per Order. (Sandcastle `maxBudgetUsd`, Claude Tag spend limits, 15× token multiplier)
12. **A proactive assistant through heartbeat and cron, silent by default.** (OpenClaw)

## Deferred or rejected for v1
- Agent teams: experimental, and no headless (`-p`) mode.
- Temporal: too much infrastructure for one user. Revisit for a team or cloud fleet.
- Gas Town/Beads: complex, and it replaces Matt's tracker model.
- BMAD: heavier role chain than Matt's pipeline.
- Claude Tag as front door: needs a Team/Enterprise plan, and we don't control its pipeline.
- Managed Agents: the likely cloud runtime later, for when the laptop is asleep.
