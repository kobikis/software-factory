# Software Factory

A personal system that turns a request into merged code. A request gets grilled into a spec and split into tickets, and agents work the tickets. It is reachable from Slack and from the factory UI. Its personal assistant moved to kobikis/qbot.

## Work

**Order**:
One request to change one or more Target Repos, followed from intake through grilling, spec, tickets and building to merged code. It is grilled, specified, capped and verified once, however many Target Repos it changes. Its status is what the UI shows.
_Avoid_: Build, job, project, request

**Small Order**:
An Order whose grilling PM also planned it: its last message held a short spec and the Order's one Ticket, and code accepted them. The Owner approves both at the spec Gate, and Building starts with no further PM Run. Only an Order with one Target Repo, on its first plan, whose Ticket isn't high risk can be one; any other is planned in full. The Ticket gets no Role Reviewer, only the Lenses its changes call for. It skips Runs, never a Gate, and the Verifier still proves the work.
_Avoid_: Quick Order, fast path, trivial Order

**Order status**:
An open Order at a glance, as its page shows it under the phase stepper: Now (the Runs at work), Waiting on you (the Order's open Inbox items and an unanswered grilling round) and Next (the Tickets still to start, each with what it waits for, and a Ticket whose conflict pass is due). Read-only; not the Order's phase, which is one step of it.
_Avoid_: Dashboard, progress, Order summary

**Ticket**:
A vertical slice of an Order, small enough for one agent context, that belongs to exactly one of the Order's Target Repos and declares which other Tickets block it, in any of them. Work that seems to span two repos is two Tickets, one blocking the other.
_Avoid_: Task, story, subtask

**Touches**:
The repo paths or globs a Ticket expects to change, named by the to-tickets PM. Two Tickets whose touches overlap are built one after another, never side by side: the later one is blocked on the earlier, with the shared path as the reason. Shared files (CLAUDE.md, a docs or ADR index) overlap only when both Tickets list the same file.
_Avoid_: Footprint, file list, scope

**Frontier**:
The Tickets of an Order whose blockers are all done, so they can be worked now.
_Avoid_: Ready queue, backlog

**Run**:
One agent working one Ticket (or one Order phase) in its own isolated workspace, start to finish.
_Avoid_: Job, session, execution, build

**Failure signature**:
What a failed attempt failed on, reduced so the same failure reads the same twice: the failing test ids, the conflicted paths, the Diff check findings (rule and path) or the reason. Two attempts in a row with the same signature stop the Ticket at once, its remaining attempts unused, since a Retry wouldn't help; a stall never counts as a repeat.
_Avoid_: Error fingerprint, failure hash

**Check**:
An automated verification result on code, such as CI. A Local repo has no CI, so its merge Gate's one Check is `local tests`: the Run Recipe's Test command, run by the factory in a sandbox on the Integration Branch. When the Run Recipe has a Lint command, the `local tests` Check runs it first, and a Lint failure fails the Check without running the tests.
_Avoid_: Build, pipeline

**Gate**:
A point where an Order stops until a human approves: the spec Gate, once per Order, and a merge Gate for each of its Target Repos. A repo's merge Gate opens only after the merge Gates of the repos it depends on (through its Tickets' blockers) have merged and those merges' Checks have passed. Not a Checkpoint, which is the Foreman's state file.
_Avoid_: Approval step

**Holdout Scenario**:
An acceptance scenario written during grilling and kept from implementers, used to judge whether an Order's result satisfies the request. It names the Target Repos it needs running. One that contradicts the approved spec is a spec conflict: the Owner keeps the spec, which sets the scenario aside, or changes it.
_Avoid_: Test, acceptance test

**Holdout Suite**:
All Holdout Scenarios from merged Orders that need a given Target Repo. A scenario needing several repos is kept once and belongs to each of their suites, so a later Order changing any of them re-checks it, with the other repos running from their default branch. A scenario whose behaviour was removed on purpose is outdated: the Verifier says so, it gets no fix Ticket, and the Owner retires it by merging. It is never stored in a Target Repo.
_Avoid_: Regression suite, test suite

**Benchmark**:
The same tasks, each a past change to a Target Repo started from the commit before it, worked by every side (the Baseline, the factory, and the factory without Reviewers) and scored by hidden tests that no side sees. It has one stop on its spending, however many commands it takes. Started only by the Owner. Not a Holdout Suite, which judges an Order's result.
_Avoid_: Eval, scorer, experiment

**Benchmark run**:
One side's work on one task of a Benchmark, from a fresh copy to its score. It has one cap and one row in the report. On the Baseline's side it is one Run; on the factory's it is a whole Order, with all of its Runs.
_Avoid_: Run (that is one agent), attempt, trial

**Baseline**:
The side of a Benchmark that is one plain coding agent session given only the request, with none of the factory's steps or skills.
_Avoid_: Control, vanilla run

**Target Repo**:
A codebase an Order changes. An Order has one or more, chosen by the Owner when it is placed; during grilling the PM may propose another, added only if the Owner agrees. Each is either a GitHub repo (`owner/name`), where work arrives as pull requests, or a Local repo, where it arrives as Delivered branches; one Order's Target Repos are all of one kind. Each is onboarded before the Order's grilling starts.
_Avoid_: Project, workspace

**Local repo**:
A Target Repo that lives only in a folder on the owner's Mac, under `FACTORY_LOCAL_REPOS_ROOT`, with no GitHub remote. It is named `local/<path under the root>`, its Tickets live in the factory's data folder, and its work is delivered as Delivered branches.
_Avoid_: Offline repo, folder repo

**Delivered branch**:
The branch the Foreman pushes into a Local repo's folder in place of a pull request, named `factory/<name>` (`factory/onboarding`, `factory/order-<id>`, `factory/lesson-<id>`). It is never a branch checked out there. The owner merges it themselves; the Foreman notices the merge, or the owner presses Done. Rejecting deletes it.
_Avoid_: Local PR, pushed branch

**Onboarding**:
The one-time preparation that makes a repo a Target Repo. It is approved by the human before the repo's first Order.
_Avoid_: Setup, init, bootstrap

**Readiness check**:
Proof that a Target Repo still works before an Order builds on it: its Run Recipe is readable, its image is available, its tests pass and its app boots healthy on the default branch. Run by code, with no agent, for every Order; Onboarding prepares a repo once, this shows it is still true. What passed on the same commit and image before isn't run again.
_Avoid_: Preflight, audit, health check (the Run Recipe's section)

**Companion repo**:
A Target Repo whose app another Target Repo's app needs running to be verified, named in that repo's Run Recipe with how to reach it. The Verifier starts it alongside, from the Order's Integration Branch when the Order changes it, otherwise from its default branch.
_Avoid_: Dependency repo, sibling repo, upstream

**Run Recipe**:
A Target Repo's approved instructions for booting, seeding and health-checking its app so the Verifier can exercise it, and for running its tests (its Test section, with an optional Test (failed first)). Its optional Lint section names one command that only checks the code, never fixing it, with its own time limit, which the Finish check runs before the tests. It is produced during Onboarding. Its optional Diff check section tunes the Diff check (limits, forbidden patterns, path classes, fail or warn) and the Lenses' area paths, its optional Warm and Warm inputs sections build the repo's dependencies into its Repo image, and its optional Docs section says where the repo's changelog and user docs are, which paths are its user-visible surface, and which commands check its generated docs, and its optional Companions section names its Companion repos. Like the Test section, every section is read from the default branch, so a Ticket can't loosen its own checks.
_Avoid_: Start script, dev setup

**Finish check**:
The Target Repo's tests (then its Run Recipe's generated-doc checks, if it names any), run inside the sandbox when an Implementer says its Ticket is done, after the Diff check and the evidence map check, which the hook makes first so a finding is fixed in the same turn, and after the Run Recipe's Lint, if it has one, which runs at every stop: while Lint fails, the tests don't run. While a check finds something, Lint fails or the tests fail, the agent keeps working, up to twice per turn; then the attempt fails if Lint or the tests still fail.
_Avoid_: Completion gate, pre-commit check

**Test (failed first)**:
An optional Run Recipe section naming a command that reruns only the tests that failed last time. After a failing finish check, the hook runs it first and the full Test command only once it passes, within the Test section's one time limit.
_Avoid_: Quick test, retest, smoke test

**Diff check**:
A deterministic scan of each Implementer pass's changes against the Integration Branch it started from, run by code before any Reviewer: new suppressions, skipped or focused tests, deleted test files, anything shaped like a credential, and oversized files and changes. A failing pass goes back to the Implementer with each finding's file and line (ADR-0014). A Target Repo tunes it in its Run Recipe's Diff check section; nothing turns off the credential rule.
_Avoid_: Lint gate, diff lint, static review

**Evidence map**:
The fenced block an Implementer ends its pass with, giving each of its Ticket's acceptance criteria (by number) the committed test or file that proves it, with the commit. The Foreman checks it before review: a criterion without proof, or a file or commit the attempt's work didn't make, sends the work back once; a second bad map fails the attempt. Reviewers get the map, and the owner sees it on the Ticket page and in its landing comment. Not the Verifier's evidence (screenshots and logs of Holdout Scenarios).
_Avoid_: Proof list, test matrix, traceability matrix

**Look here first**:
The short list that opens an Order's pull request and its merge Gate: what the factory knows deserves the Owner's attention, such as findings the Reviewers left and choices the Ticket didn't settle. Built by code from what was recorded; it never blocks the merge.
_Avoid_: Summary, risk report

**Issue request**:
The new issues a Ticket's Implementer wants filed in its Target Repo, handed to the factory because no sandbox can write to GitHub. The Owner sees each one whole in the Inbox, and approving has the factory file them and give the Run their numbers.
_Avoid_: Issue proposal (the Retro's, for the factory's own repo), ticket request

**Cited test check**:
The run of each test file an Evidence map cites against the code from before its Ticket, by the factory, before review. A test that failed there shows that the change works; one that already passed doesn't. It only warns.
_Avoid_: Mutation test, red check

**Sandbox gateway**:
The factory's one way out of an agent sandbox's network: it forwards only to the egress allowlist, and adds the factory's own tokens to requests, so a sandbox holds placeholders, never the tokens (ADR-0012).
_Avoid_: Credential gateway, proxy, egress proxy

**Base image**:
The sandbox image the factory builds itself from its own definition, holding all its machinery (the finish-check hook, Claude Code and its managed settings, the hardening), tagged `software-factory-sandbox:<hash>` of that definition. Built at start when no image has its hash; Runs wait until it exists, and a failed build waits in the Inbox with Retry only (ADR-0018).
_Avoid_: Default image, sandbox image (alone), `make image`

**Repo image**:
A Target Repo's own sandbox image: the Base image plus only the toolchain its `.sandcastle/Dockerfile` (read from the default branch) adds, then its Warm step if its Run Recipe has one, with the factory's own last stage on top. Every Run of that repo, its finish check and its `local tests` Check run in it; a repo without the file runs on the Base image (ADR-0018).
_Avoid_: Custom image, project image

**Warm**:
A Run Recipe's optional script that builds a repo's dependencies and template data (installed packages, a migrated template database) into its Repo image, once per image build instead of in every finish check. It runs after the repo's toolchain and before the factory's last stage, and only from its listed Warm inputs, whose contents are part of the image's tag, so changing a lockfile or a migration builds the image again.
_Avoid_: Prebuild, cache step, bootstrap

**Sync**:
A Run Recipe's optional command that brings a warm sandbox's packages in line with the Run's branch, before the agent starts, when one of its Warm inputs differs from the one the image was built from. It runs inside the sandbox, and one that fails doesn't stop the Run.
_Avoid_: Re-warm, install step

**Integration Branch**:
The single branch in each of an Order's Target Repos where that repo's Ticket Runs land. Its merge Gate approves it into main as one change.
_Avoid_: Feature branch, Order branch

**Conflict pass**:
An Implementer pass that resolves a merge conflict between a Ticket's branch and the Integration Branch, started on the same branch with the merge already in progress. A conflict is never a failed attempt and a conflict pass never counts toward one; a pass that leaves the same conflict, or the third in a row on the same paths, stops the Ticket for the owner to decide.
_Avoid_: Rebase, merge fix, conflict retry

## Actors

**Owner**:
The one human the factory works for. The Owner starts Orders, answers questions, decides at Gates and in the Inbox, and is the only one who ever merges to main.
_Avoid_: User, admin, operator

**Foreman**:
The coordinator that moves Orders through their phases, dispatches Runs across the Frontier and stops at Gates. It decides when work happens, not how.
_Avoid_: Orchestrator, manager, Mayor (and not the Supervisor, which watches Runs)

**Supervisor**:
The Foreman's watcher of working Runs: every few minutes a cheap model scores one bounded observation of a Run, and plain code decides whether to let it continue, steer it once, stop it, or ask the Owner. It sees only evidence, never Holdout Scenarios or secrets, and has no tools. Unlike the Foreman, it never moves Orders or Tickets; it only acts on the Run it watches.
_Avoid_: Monitor, overseer, judge, manager

**Checkpoint**:
The Foreman's state file: everything it knows that the tracker can't hold (conversations, Runs, Inbox items, Settings), saved after every step so a restart picks up where it left off (ADR-0009). Not a Gate.
_Avoid_: Snapshot, save file, database

**Role**:
A named bundle of skills, permissions and review perspective (PM, backend, frontend, data, devops) applied to an agent for a Run. A Role is not a separate long-lived agent.
_Avoid_: Agent type, persona, team member

**Implementer**:
The single agent allowed to write code for a Ticket during a Run.
_Avoid_: Developer agent, coder

**Reviewer**:
A read-only agent that judges an Implementer's work on a Ticket before it lands: from one Role's perspective (a Role Reviewer, one per Role on the Ticket, but none for the Ticket a small Order was planned with), through a Lens, or as the Second-vendor Reviewer. Any Reviewer can send the work back, within one shared round limit. It sees only work that passed its Diff check. It marks each finding blocking or non-blocking, and its verdict must agree: requesting changes needs a blocking finding, and passing allows none. A verdict that contradicts its findings is asked again once, then counts as a failed review.
_Avoid_: QA agent

**Lens**:
A Reviewer chosen by a Ticket's risk and by what it touches rather than by its Roles: security (what an attacker could now do), privacy (collection, logs, third parties, retention and deletion), doubt (tries to prove each of the Implementer's claims false) or docs (every user-visible change is explained in the repo's user docs; only in a repo whose Run Recipe names them). High risk brings security and doubt, and privacy too when the Ticket touches data. The files a pass actually changed can add one: auth files (sign-in, sessions, permissions, secrets) bring security whatever the risk, and so do changed files that can't be read. A Ticket that isn't high risk otherwise goes without a security, privacy or doubt Lens.
_Avoid_: Specialist reviewer, audit agent

**Second-vendor Reviewer**:
A Reviewer that runs on a model from a different company than the Implementer's, reading a Ticket's whole change rather than one Role's side of it. Only for Target Repos the Owner has allowed, since it sends their code to that company.
_Avoid_: Codex Reviewer, external reviewer

**Changelog entry**:
The one entry an Order adds to a Target Repo's changelog, describing that repo's side of the change, written by a changelog Run on that repo's Integration Branch after its last Ticket lands and before Verifying, when its Run Recipe's Docs section names a changelog. Once per Order and Target Repo, never per Ticket; a failed one leaves the entry missing without holding the Order up.

**Verifier**:
A read-only agent that runs an Order's Holdout Scenarios against its result, with all of the Order's Target Repos running together.
_Avoid_: Tester, judge

**Conversation**:
An Order's exchange with the owner, which the Foreman keeps: the PM's grilling rounds of numbered questions with recommended answers, the owner's answers from either Surface, and the factory's notices about the Order. The Order's page shows it, and so does its Slack thread.
_Avoid_: Thread (Slack's), chat history

**Cost**:
The tokens a Run consumed, together with their API-equivalent dollar estimate. On the factory's Anthropic API key it is close to what the Run is billed.
_Avoid_: Spend, bill, price

## Knowledge

**Brain**:
The versioned body of curated knowledge that persists across Orders: cross-repo decisions, Dossiers, per-repo summaries, working preferences and retro lessons. Each fact lives in exactly one place, and everything else links to it. Each lesson is aimed: its page's front matter says who it's for (its audience: the PM, Implementers, Reviewers, the Verifier, a Role, a Lens, or everyone) and which areas of code it applies to (auth, data, api, infra, deps, ui, or all), and each Run's prompt carries only the lessons aimed at it. A lesson from before tags is for everyone, in all areas. A lesson also counts its recurrences: each time a Retro says an Order repeated its mistake and the owner approves, the count goes up. At `promoteAfter` recurrences (a Setting, 3 by default) the Retro proposes a Diff check rule for the Target Repo's Run Recipe instead, and once the owner approves it the lesson is enforced on that repo. A lesson that is fixed, repeated by another or contradicted is retired: the Retro proposes it, and once the owner approves, its page and its line in the lessons index are deleted (git keeps the history).
_Avoid_: Memory, knowledge base, wiki, context store

**Dossier**:
The fixed record of one closed Order: its grilling transcript, spec, Tickets, decisions, Run outcomes, cost and retro.
_Avoid_: Order log, history, report

**Factory issue**:
An issue the Retro proposes for the factory's own repo (the GitHub `origin` of the checkout the factory runs from) when the fix is a change to the factory's own code or prompts, which no lesson can make. It waits in the Inbox with the exact text that will be posted; the owner's approval opens it, labelled `needs-triage`, and it starts no work. A lesson it names is marked with it, and is then no longer due a Diff check rule.
_Avoid_: Bug report, feedback, self-improvement Ticket

**Skill**:
A folder of instructions (a `SKILL.md`, with any reference files and scripts) that an agent loads when its description fits the work at hand. A Skill is read, never run as a service, and comes at a fixed version.
_Avoid_: Plugin, tool, prompt, recipe

**Skill Library**:
The Skills the owner has approved for the factory, each at a fixed version and enabled or not: the **Factory skills**, listed with the Built-in skills. A name is unique in it. A disabled Skill keeps its version and who it is for, and reaches nothing until it is enabled again. Only the owner adds, updates, disables or removes one; no agent writes to it.
_Avoid_: Skill store, marketplace, catalog

**Factory skills**:
The library of Skills for factory Runs. Each is turned on for factory agents by audience (everyone, PM, Implementers, Reviewers, Verifier, a Role or a Lens), and reaches only the Runs it is aimed at. The Built-in skills are listed here, and no Factory skill may take a Built-in skill's name.
_Avoid_: Agent skills, Run skills

**Built-in skills**:
The Skills that ship with the factory (Matt Pocock's pack), shown among the Factory skills but never removed and changed only with the sandbox image. Its process skills (grill-with-docs, to-spec, to-tickets, tdd, code-review, retro, setup-matt-pocock-skills), which the Foreman starts Runs with, are always enabled; disabling one of its Role-pack skills (codebase-design, domain-modeling, prototype, diagnosing-bugs) takes it out of the Implementers' Role packs only, since process skills still call on them.
_Avoid_: Default skills, core skills, system skills

## Interaction

**Surface**:
A place where the human talks to the factory (Slack or the factory UI). Every action in Slack is available in the UI; a few stay UI-only: editing Settings, the Brain browser and search, and aiming a lesson (editing its audience and areas before approving it; Slack approves it as proposed) (ADR-0005).
_Avoid_: Channel, client, frontend

**Coding Hours**:
The human's protected time for their own interactive work. During Coding Hours the factory starts no new Runs.
_Avoid_: Quiet hours, office hours

**Claude account hold**:
What the factory does when Claude's account refuses a Run's work: the API key's credit ran out, or Claude refused the factory's credential (a 401, an invalid or revoked key, an expired subscription token). Every open Order goes on hold, one Claude account item in the Inbox says why and where to fix it, and the refused Run isn't a failed attempt. Nothing resumes on its own: Resume first checks the factory's Claude credential with one cheap call, and only if Claude takes it does the hold lift and every cut-off step start again (otherwise the item shows the new reason); Stop abandons the held Orders. Not the plan limit, which lifts on its own at its reset.
_Avoid_: Billing pause, credit hold, auth failure

**Agent mode**:
Whether the factory runs pretend agents (canned, free, nothing leaves the Mac) or real agents (Claude Code in Docker, which spend real money). A Setting, read when the factory starts; the env file's FACTORY_AGENT_RUNNER wins, and dev runs are always pretend.
_Avoid_: Runner mode, demo mode

**Drain**:
Restart when idle: the factory starts no new Run, waits for the work in flight (Runs, local tests and image builds), then exits for launchd to start it again. Asked for from the web UI or `npm run restart:drain` on the Mac; cancelled the same ways until it restarts.
_Avoid_: Graceful shutdown, maintenance mode, Restart now (which doesn't wait)

**Inbox**:
Everything currently waiting on the human: open Gates, agent questions, holds and other decisions only the owner makes.
_Avoid_: Notifications, queue

**Connection**:
An outside service the owner links to the factory from a connection card on the Settings pages: Claude for the factory (its Anthropic API key), Codex (the Second-vendor Reviewer's OpenAI API key) and MCP connections on Factory settings, and Slack on General settings. Each is connected, not connected, needs attention, or set in the env file, which wins. Its secrets live in the Keychain, never in an event, a log or the Brain.
_Avoid_: Integration, credential (a credential is one of its secrets)

**MCP connection**:
A remote MCP server the owner links to the factory from Factory settings; a kind of Connection. It lists the agent roles that may use it (PM, Onboarding, each Implementer, Reviewer and Lens, by the name its Runs carry) and the Target Repos it serves, both empty at first. Each tool is Off, Ask or On per agent role and starts Off: an On tool a Run calls as it works; an Ask call waits for the owner's approval in the Inbox, then the factory makes it and resumes the Run; an Off tool reaches nothing. A tool counts as the owner last reviewed it, and one the server changes or adds isn't used until reviewed. Runs reach it only through the sandbox gateway, which holds its credential. The Verifier never gets one, and the grilling PM's every call works as Ask, since both hold Holdout Scenarios. Not the Brain's MCP server, which every Run gets.
_Avoid_: Plugin, integration, tool server, connector, MCP server
