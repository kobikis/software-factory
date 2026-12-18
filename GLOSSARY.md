# Software Factory

A personal system that turns a request into merged code. A request gets grilled into a spec and split into tickets, and agents work the tickets. It also runs a personal assistant. Both are reachable from Slack and from the factory UI.

## Work

**Order**:
One request to change one or more Target Repos, followed from intake through grilling, spec, tickets and building to merged code. It is grilled, specified, capped and verified once, however many Target Repos it changes. Its status is what the UI shows.
_Avoid_: Build, job, project, request

**Order status**:
An open Order at a glance, as its page shows it under the phase stepper and the Assistant's `order_status` reads it: Now (the Runs at work), Waiting on you (the Order's open Inbox items and an unanswered grilling round) and Next (the Tickets still to start, each with what it waits for, and a Ticket whose conflict pass is due). Read-only; not the Order's phase, which is one step of it.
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
An automated verification result on code, such as CI. A Local repo has no CI, so its merge Gate's one Check is `local tests`: the Run Recipe's Test command, run by the factory in a sandbox on the Integration Branch.
_Avoid_: Build, pipeline

**Gate**:
A point where an Order stops until a human approves: the spec Gate, once per Order, and a merge Gate for each of its Target Repos. A repo's merge Gate opens only after the merge Gates of the repos it depends on (through its Tickets' blockers) have merged and those merges' Checks have passed. Not a Checkpoint, which is the Foreman's state file.
_Avoid_: Approval step

**Holdout Scenario**:
An acceptance scenario written during grilling and kept from implementers, used to judge whether an Order's result satisfies the request. It names the Target Repos it needs running.
_Avoid_: Test, acceptance test

**Holdout Suite**:
All Holdout Scenarios from merged Orders that need a given Target Repo. A scenario needing several repos is kept once and belongs to each of their suites, so a later Order changing any of them re-checks it, with the other repos running from their default branch. It is never stored in a Target Repo.
_Avoid_: Regression suite, test suite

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

**Companion repo**:
A Target Repo whose app another Target Repo's app needs running to be verified, named in that repo's Run Recipe with how to reach it. The Verifier starts it alongside, from the Order's Integration Branch when the Order changes it, otherwise from its default branch.
_Avoid_: Dependency repo, sibling repo, upstream

**Run Recipe**:
A Target Repo's approved instructions for booting, seeding and health-checking its app so the Verifier can exercise it, and for running its tests (its Test section, with an optional Test (failed first)). It is produced during Onboarding. Its optional Diff check section tunes the Diff check (limits, forbidden patterns, path classes, fail or warn) and the Lenses' area paths, its optional Warm and Warm inputs sections build the repo's dependencies into its Repo image, and its optional Docs section says where the repo's changelog and user docs are, which paths are its user-visible surface, and which commands check its generated docs, and its optional Companions section names its Companion repos. Like the Test section, every section is read from the default branch, so a Ticket can't loosen its own checks.
_Avoid_: Start script, dev setup

**Finish check**:
The Target Repo's tests (then its Run Recipe's generated-doc checks, if it names any), run inside the sandbox when an Implementer says its Ticket is done, after the Diff check and the evidence map check, which the hook makes first so a finding is fixed in the same turn. While a check finds something or the tests fail, the agent keeps working, up to twice per turn; then the attempt fails if the tests still fail.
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

**Sandbox gateway**:
The factory's one way out of an agent sandbox's network: it forwards only to the egress allowlist, and adds the factory's own tokens to requests, so a sandbox holds placeholders, never the tokens (ADR-0012). Not the Assistant gateway, which holds the Assistant's own credentials, apart (ADR-0004).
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
A read-only agent that judges an Implementer's work on a Ticket before it lands: from one Role's perspective (a Role Reviewer, one per Role on the Ticket), or through a Lens. Any Reviewer can send the work back, within one shared round limit. It sees only work that passed its Diff check. It marks each finding blocking or non-blocking, and its verdict must agree: requesting changes needs a blocking finding, and passing allows none. A verdict that contradicts its findings is asked again once, then counts as a failed review.
_Avoid_: QA agent

**Lens**:
A Reviewer chosen by a Ticket's risk and by what it touches rather than by its Roles: security (what an attacker could now do), privacy (collection, logs, third parties, retention and deletion), doubt (tries to prove each of the Implementer's claims false) or docs (every user-visible change is explained in the repo's user docs; only in a repo whose Run Recipe names them). The PM's risk and areas pick them, and the files a pass actually changed can add one the PM didn't predict.
_Avoid_: Specialist reviewer, audit agent

**Changelog entry**:
The one entry an Order adds to a Target Repo's changelog, describing that repo's side of the change, written by a changelog Run on that repo's Integration Branch after its last Ticket lands and before Verifying, when its Run Recipe's Docs section names a changelog. Once per Order and Target Repo, never per Ticket; a failed one leaves the entry missing without holding the Order up.

**Verifier**:
A read-only agent that runs an Order's Holdout Scenarios against its result, with all of the Order's Target Repos running together.
_Avoid_: Tester, judge

**Assistant**:
The personal-assistant agent that handles Assistant Tasks. It sits in a separate trust zone from the factory.
_Avoid_: Bot, Claude, personal agent

**Assistant Task**:
A request to the Assistant that changes no code, such as research, summarising, or scheduling.
_Avoid_: Order, chore, errand

**Schedule**:
An Assistant Task the owner set to run once or on a repeating rule. Each run is an ordinary Assistant Task. Only the owner makes one; one asked for in chat waits for approval in the Inbox.
_Avoid_: Cron job, reminder, routine

**To-do**:
Something the owner has to do, on the owner's to-do list, which the factory keeps. The owner adds one with `todo …` on any Surface or on the Assistant page's To-dos tab; the Assistant adds the action items it finds by writing `<todo>` lines in an answer, which the factory reads strictly and counts in a factory line. Only the owner marks one Done, snoozes it or deletes it. Open ones are in the morning digest.
_Avoid_: Task (an Assistant Task is a request to the Assistant), action item, reminder

**Assistant gateway**:
The Assistant's own process, beside it, that holds the Assistant's credentials (for GitHub, its MCP connections and Claude) and forwards only the reads, model calls and public web pages the Assistant is allowed, so the Assistant's process, which reads untrusted content, never holds a token (ADR-0004). It stays on the Mac when the Assistant runs in its container, as the container's only way out. Its one write is a GitHub comment or issue the owner approved, which the factory hands it, never the Assistant (ADR-0015). Not the Sandbox gateway, which serves agent sandboxes.
_Avoid_: Credential gateway, proxy

**Assistant activity**:
What the Assistant looked up: one entry per lookup (when, what for, which tool, the query, how many results), never what it read; kept 30 days in its own trust zone. The UI calls it "What the Assistant read", on the Assistant page's Activity tab; Slack's `assistant activity` shows the latest entries.
_Avoid_: Access log (the file that holds it), lookups, audit log

**Assistant memory**:
What the Assistant remembers of its past Tasks and digests, in its own trust zone, and recalls in later Tasks. The owner can review it, forget entries and pause it; the factory keeps none of it. Not the Brain.
_Avoid_: Brain, history, context

**MCP connection**:
A remote MCP server the owner links to the Assistant from Assistant settings; a kind of Connection. Each of its tools is Off, Ask or On, and starts at Ask: an On tool the Assistant may call as it works; a call to an Ask tool is a proposal the owner approves in the Inbox before it is made, and the Assistant never makes it itself; an Off tool reaches nothing. A tool counts as the owner saw it when they last set it, and one the server has since changed, or added, isn't used until the owner reviews it. Unless the owner says the connection may receive what the Assistant has read, its On tools close for the rest of a Task once that Task has read anything private. The Assistant reaches Google's Gmail, Calendar and Drive only through MCP connections to Google's own servers, never a Google connection of its own. Only the Assistant has MCP connections; factory Runs never do. Not the Brain's MCP server, which only factory agents reach.
_Avoid_: Plugin, integration, tool server, connector (the Assistant's built-in GitHub readers), MCP server

**Assistant fact**:
A short fact or standing instruction the owner writes ("my manager is Dana", "answer in Hebrew"), sent with every Assistant Task at the end of its system prompt, after the factory's rules. At most 50, 300 characters each, in the owner's order. Only the owner adds one; the Assistant may propose one under an answer, kept only if the owner taps Remember. It isn't a private read: it is the owner's instruction, and it can end up in web searches and MCP calls, so secrets belong in an Assistant note instead. Forget everything forgets them.
_Avoid_: Memory, preference, profile

**Assistant note**:
Something the owner saves for the Assistant to recall in any later Task: a title, text with links, and any Attachments. It counts as the owner's own words, though a page fetched from one of its links is still external. It lives in the Assistant's trust zone, apart from Assistant memory. Only the owner adds one.
_Avoid_: Memory, knowledge base, document

**Assistant list**:
An Assistant note with a name and items instead of text (spec #273): groceries, packing, phone numbers; to-dos stay the place for dated actions. An item is plain text the owner ticks and unticks, or a `key: value` entry (a key once per list, whatever its case; the value exactly as typed). At most 50 lists, 200 items each. The owner makes and changes them; the Assistant reads them as notes and may only add to them, and a value it would change waits for the owner's Yes. An item the Assistant added may come from untrusted content, so a Task that recalls it reads external content.
_Avoid_: Checklist, to-do list (that's the To-dos), table

**Attachment**:
An image, audio or video file that the owner adds to an Assistant note or to a message to the Assistant. The Assistant sees an image itself. Of audio or video it sees only the file's name and the owner's caption. An Attachment on a message lasts only for that Task: afterwards the Assistant remembers its name and nothing else.
_Avoid_: Upload, media, file

**Conversation**:
The Assistant Tasks that follow on from each other: a Slack thread, a Telegram exchange (replies, or messages within 30 minutes of the last answer, until `/new`), or one web chat. Each Task of one gets the earlier turns (the owner's words and the Assistant's answers, capped) as context, and a message written while one of its Tasks is at work is queued until it is answered. A scheduled run is a conversation of its own.
_Avoid_: Thread (Slack's), session, chat history

**Cost**:
The tokens a Run consumed, together with their API-equivalent dollar estimate. On the factory's Anthropic API key it is close to what the Run is billed.
_Avoid_: Spend, bill, price

## Knowledge

**Brain**:
The versioned body of curated knowledge that persists across Orders: cross-repo decisions, Dossiers, per-repo summaries, working preferences and retro lessons. Each fact lives in exactly one place, and everything else links to it. Each lesson is aimed: its page's front matter says who it's for (its audience: the PM, Implementers, Reviewers, the Verifier, a Role, a Lens, or everyone) and which areas of code it applies to (auth, data, api, infra, deps, ui, or all), and each Run's prompt carries only the lessons aimed at it. A lesson from before tags is for everyone, in all areas. A lesson also counts its recurrences: each time a Retro says an Order repeated its mistake and the owner approves, the count goes up. At `promoteAfter` recurrences (a Setting, 3 by default) the Retro proposes a Diff check rule for the Target Repo's Run Recipe instead, and once the owner approves it the lesson is enforced on that repo.
_Avoid_: Memory, knowledge base, wiki, context store

**Dossier**:
The fixed record of one closed Order: its grilling transcript, spec, Tickets, decisions, Run outcomes, cost and retro.
_Avoid_: Order log, history, report

**Skill**:
A folder of instructions (a `SKILL.md`, with any reference files and scripts) that an agent loads when its description fits the work at hand. A Skill is read, never run as a service, and comes at a fixed version.
_Avoid_: Plugin, tool, prompt, recipe

**Skill Library**:
The Skills the owner has approved, each at a fixed version and enabled or not, in two libraries that share nothing: **Factory skills** and **Assistant skills**. A Skill is in exactly one of them and stays there; the same Skill can be added to both, and each copy then has its own version, switch and updates. A name is unique within its library. A disabled Skill keeps its version (and a Factory skill who it is for), and reaches nothing until it is enabled again. Only the owner adds, updates, disables or removes one; no agent writes to it.
_Avoid_: Skill store, marketplace, catalog

**Factory skills**:
The library of Skills for factory Runs. Each is turned on for factory agents by audience (everyone, PM, Implementers, Reviewers, Verifier, a Role or a Lens), and reaches only the Runs it is aimed at. The Built-in skills are listed here, and no Factory skill may take a Built-in skill's name.
_Avoid_: Agent skills, Run skills

**Assistant skills**:
The library of Skills for the Assistant. They have no audience: the Enable switch alone decides whether Assistant Tasks get one. A Skill that runs code can't be one, because the Assistant has no shell.
_Avoid_: Assistant plugins

**Built-in skills**:
The Skills that ship with the factory (Matt Pocock's pack), shown among the Factory skills but never removed and changed only with the sandbox image. Its process skills (grill-with-docs, to-spec, to-tickets, tdd, code-review, retro, setup-matt-pocock-skills), which the Foreman starts Runs with, are always enabled; disabling one of its Role-pack skills (codebase-design, domain-modeling, prototype, diagnosing-bugs) takes it out of the Implementers' Role packs only, since process skills still call on them.
_Avoid_: Default skills, core skills, system skills

## Interaction

**Surface**:
A place where the human talks to the factory (Slack or the factory UI). Every action in Slack is available in the UI; a few stay UI-only: editing Settings, the Brain browser and search, aiming a lesson (editing its audience and areas before approving it; Slack approves it as proposed), Forget, Forget everything, Pause memory, Clear log, editing and deleting an Assistant note, and Telegram pairing. Telegram is an Assistant-only Surface: it reaches the Assistant and never decides an Order's items or Gates; it only sends a notice, with a link to the item, when a Question, a cap hold or a Failed Ticket has stopped an Order for a minute (ADR-0005).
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
Restart when idle: the factory starts no new Run or Assistant Task, waits for the work in flight (Runs, Assistant Tasks, local tests, image builds and approved Assistant actions), then exits for launchd to start it again. Asked for from the web UI or `npm run restart:drain` on the Mac; cancelled the same ways until it restarts.
_Avoid_: Graceful shutdown, maintenance mode, Restart now (which doesn't wait)

**Inbox**:
Everything currently waiting on the human: open Gates, agent questions, and Assistant actions awaiting approval.
_Avoid_: Notifications, queue

**Connection**:
An outside service the owner links to the factory from a connection card on the Settings pages (Claude for the factory on Factory settings, Slack and Telegram on General settings, the Assistant's on Assistant settings): Claude for the factory (its Anthropic API key), Slack, Telegram, GitHub for the Assistant, the Assistant's model, or an MCP connection (the only way the Assistant reaches Google). Each is connected, not connected, needs attention, or set in the env file, which wins. An MCP connection is never set in the env file; instead it can be off, when the owner turned it off and it reaches nothing. Its secrets live in the Keychain, never in an event, a log or the Brain.
_Avoid_: Integration, credential (a credential is one of its secrets)
