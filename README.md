# Software Factory

A personal system that turns a request into merged code. See `GLOSSARY.md` for the domain language and `docs/adr/` for the decisions behind it.

## Quick start

Everything below goes through the `Makefile`. Run `make` to list every target.

### 1. Try it with canned agents (no tokens, no GitHub, no Slack)

You need Node 26 and npm 11.

```sh
make install        # npm install + the Playwright browser
make dev            # the UI at http://127.0.0.1:3000
```

Then, in the UI:

1. Start an Order: New Order on the Orders page (or press **N**). Write a request and a Target Repo such as `you/demo`. The repo doesn't have to exist.
2. Answer the PM's grilling rounds on the Order's page.
3. Open `/inbox` and approve the spec Gate. Tickets appear on the Order's page, with Implementers and Reviewers moving them along live.
4. Answer the agent's Question when it shows up in `/inbox`.
5. Watch Verifying collect evidence, then approve the merge Gate in `/inbox`. The Order goes through Retro to Closed.
6. Look around `/settings` (caps, models per Role, Coding Hours), `/brain` (Dossiers and decisions), `/assistant`, and the Cost totals on the Orders page.

`make demo-onboarding` does the same, but with one fake repo that hasn't been onboarded, so you also see the Onboarding step. Nothing leaves your Mac and nothing is spent. With canned agents on `127.0.0.1` there is no login, unless you set `FACTORY_OWNER_TOKEN` (see "Owner login").

### 2. Run real agents

Real agents spend tokens from your Claude subscription. The $20 Order cap and $300 monthly ceiling apply, and you can lower them in `/settings` first. Start with a throwaway Target Repo, never one that matters.

You need Docker Desktop running, `gh auth login` done, and the `claude` CLI installed.

```sh
claude setup-token                              # prints a subscription token for the agents
make env-file                                   # creates ~/.config/software-factory/env (mode 600, never overwritten)
```

`make env-file` also puts a fresh `FACTORY_OWNER_TOKEN` in the file: the UI asks for it on its login page (see "Owner login"). Edit `~/.config/software-factory/env` and set:

- `CLAUDE_CODE_OAUTH_TOKEN` to the token from `claude setup-token`.
- `FACTORY_BRAIN_PATH` to a folder for the Brain (the template suggests `~/factory-brain`). Without it, the Brain lives in memory.
- Optionally, `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN` and `SLACK_FACTORY_CHANNEL` to use Slack as well as the UI (see "Slack" below for the app setup).

```sh
make image                                      # builds the sandbox image (Claude Code, gh, Matt Pocock's skills, Playwright, npm guards)
gh repo create <you>/sf-playground --private --add-readme
make real                                       # checks the token and the image, then starts the UI
```

Start an Order on `repo:<you>/sf-playground`, or on the path of its clone once `FACTORY_LOCAL_REPOS_ROOT` is set (see "Local repos"). The first Order on a repo goes through Onboarding: approve its PR in `/inbox`. Every outbound step waits for you in `/inbox` (or Slack): the spec Gate, real credentials, Brain changes, and the merge Gate. Only your approval merges to main.

### 3. Keep it running (optional)

```sh
make service-preview    # shows what would be installed; changes nothing
make service-install    # a LaunchAgent: starts at login, restarts if it exits; reads the same env file
make service-status     # is it running, and where does it listen
make logs               # follow the service log
make service-restart    # after editing the env file
make service-uninstall  # stop and remove it (keeps the env file and logs)
```

To reach the UI from your phone, use `tailscale serve --bg 3000` (tailnet only). See "Always-on service" below.

### Owner login

Agents in their sandboxes reach the UI server at `host.docker.internal` for the Brain's MCP server, so every page and every `/api/*` route needs the owner's login, or an agent could approve its own Gates. The login page at `/login` takes `FACTORY_OWNER_TOKEN` from the env file (`make env-file` and the service installer generate one with `openssl rand -hex 32`) and sets an HttpOnly, SameSite=Strict session cookie (Secure over https) that holds an HMAC of the token, never the token itself.

- These routes answer without the owner's session, and nothing else does (`OPEN_PATHS` in `apps/web/src/proxy.ts`):
  - `/api/mcp`, which takes its own bearer token instead: a fresh one at every server start, which the runner hands to Claude Code in each Run's `--mcp-config`. It opens only the read-only MCP server, never commands, events or evidence.
  - `/login` and `/api/login`, to log in.
  - `/api/auth/google/start` and `/api/auth/google/callback`, the Google sign-in (below).
  - `/api/connections/google/callback`, where Google sends the browser back when connecting Google for the Assistant. Google's cross-site redirect doesn't carry the Strict session cookie, so it checks its own attempt instead ("Connections").
  - Test-only, and only while their flags are on (the server refuses to start with either alongside real agents or beyond loopback): `/api/fake-google/authorize` with `FACTORY_FAKE_GOOGLE_LOGIN=1` or `FACTORY_FAKE_GOOGLE_ASSISTANT=1`, and `/api/fake-google/assistant/*` (the fake token refresh and APIs the Assistant's process calls) with `FACTORY_FAKE_GOOGLE_ASSISTANT=1`.
- Without `FACTORY_OWNER_TOKEN`, the server refuses to start with real agents (`FACTORY_AGENT_RUNNER=sandcastle`) or when it listens beyond loopback. `make dev` on `127.0.0.1` with canned agents needs no login.
- The end-to-end tests log in once through the login page and reuse the cookie (Playwright `storageState`).

#### Sign in with Google (optional)

With a Google client and an allow-list in the env file, **Sign in with Google** is the login page's main button, and "Use the owner token instead" below it shows the token form. Everyone on the list is a full owner (the factory has no roles), and both ways set the same session cookie. Google login doesn't replace `FACTORY_OWNER_TOKEN`: the session cookie is derived from it, so the startup rules above still hold.

| Variable | What it is |
| --- | --- |
| `GOOGLE_LOGIN_CLIENT_ID`, `GOOGLE_LOGIN_CLIENT_SECRET` | A *Web application* OAuth client from a Google Cloud project of your own. Separate from the Assistant's Google connection (ADR-0004): another client, and nothing shared. |
| `FACTORY_ALLOWED_EMAILS` | Comma-separated Google addresses that may sign in, matched case-insensitively after trimming. Empty or missing turns Google sign-in off, client or not. |
| `FACTORY_UI_URL` | The address you open the UI at, e.g. your tailnet `https://…ts.net` URL. Google returns to `<FACTORY_UI_URL>/api/auth/google/callback`; without it, to the address the browser used. |

Set up the client once (the env file template from `make env-file` has these lines, commented out):

1. In the [Google Cloud console](https://console.cloud.google.com/), create a project (or pick one of yours).
2. **APIs & Services → OAuth consent screen**: user type *External*. Leaving it in *Testing* is fine: add your addresses as test users, since only they can sign in anyway. The only scopes the factory asks for are `openid` and `email`.
3. **APIs & Services → Credentials → Create credentials → OAuth client ID**, type *Web application*. Under *Authorized redirect URIs*, add `http://localhost:3000/api/auth/google/callback` and `http://127.0.0.1:3000/api/auth/google/callback` for local use, and `<FACTORY_UI_URL>/api/auth/google/callback` if you set it.
4. Put the client id and secret and your addresses in the env file, then `make service-restart`.

How it works:

- `GET /api/auth/google/start` sends the browser to Google with a fresh `state`, a PKCE `code_challenge` (S256) and a `nonce`, asking only for `openid email`. They wait in a signed, HttpOnly, SameSite=Lax cookie for 10 minutes, the length of one attempt.
- `GET /api/auth/google/callback` checks the `state` against that cookie, exchanges the code with the PKCE verifier, and verifies the ID token: its RS256 signature against Google's published keys (cached as long as Google says), `iss`, `aud` (the client id), `exp` and the `nonce`. Google must report the address as verified, and it must be on the list. Then it sets the owner's session and continues to the page you were going to, which must be a path on this server. It continues with a small page rather than a redirect, because a redirect would carry on Google's cross-site navigation and the browser would hold back the SameSite=Strict session.
- Nothing from Google is kept: the access token in Google's reply is dropped, and no refresh token is asked for.
- Any failure returns to `/login` with a neutral error. An account that isn't on the list, or isn't verified, gets "This Google account can't sign in to this factory", which never says who may. The server log names the reason (`state-mismatch`, `token-invalid (wrong-nonce)`, `not-allowed`…), never the address, the code or a token.
- `/api/auth/google/*` is reachable without a session, like `/login` and `/api/login`. `/api/mcp`'s bearer token is unchanged.
- The end-to-end tests use a fake Google (`FACTORY_FAKE_GOOGLE_LOGIN=1`, test-only, like `FACTORY_FAKE_SLACK`): its consent page at `/api/fake-google/authorize` lets a test pick the account and spoil the ID token, and it signs tokens with a key of its own. The server refuses to start with it alongside real agents or beyond loopback.

### Before you rely on it

- **Untested against real services.** The default tests use fakes. Real Docker, Claude Code and GitHub have only opt-in contract tests (listed under "Development" and "Real agent runner"). Expect rough edges on the first real Orders.
- **Tests and the env file.** `make check` runs everything a change must pass. `make e2e E2E_PORT=3300` picks another port if 3100 is taken. `make real` and the service both read `~/.config/software-factory/env`. `make dev` ignores it and uses canned agents (unless your shell exports `FACTORY_AGENT_RUNNER`).

## Development

Requires Node 26 and npm 11. The repo is an npm-workspaces monorepo:

- `packages/foreman`: the Foreman. One command interface (`execute`) and one event stream (`subscribe`), plus the ports it depends on (agent runner, tracker, repo, Brain store, Target Repo docs, clock, event log) and an in-memory fake for each (`@software-factory/foreman/fakes`). A new Order starts a PM Run that grills the owner. The Foreman owns each Order's conversation: rounds of numbered questions with recommended answers, the owner's answers from either Surface, and factory notices. A Run that asks waits for as long as it takes, until an answer resumes it. When grilling ends, a second PM Run writes the spec (to-spec), the Foreman publishes it to the tracker labelled `ready-for-agent`, and the Order stops at the spec Gate. The Gate is an item in the Inbox (`inbox()`, the `ResolveInboxItem` command, and `InboxItemOpened`/`InboxItemResolved` events), a general list that later kinds of item join. Approving starts the Order's Dossier in the Brain (the verbatim grilling transcript and a link to the spec, listed on the Target Repo's Brain page, in one commit) and moves the Order to Ticketing. Rejecting needs a comment: it resumes grilling with a new PM Run, takes `ready-for-agent` off the rejected spec, and the rewritten spec supersedes it. In Ticketing a third PM Run (to-tickets) proposes Tickets as a JSON block, each with one or more Roles (backend, frontend, data, devops) and the earlier Tickets that block it. The Foreman publishes them to the tracker with native blockers and the labels `ready-for-agent`, `order:<order id>` and `role:<role>`, and the Order moves to Building. The reconcile loop then asks the tracker for the Order's Frontier (scoped by the `order:` label) and starts one Implementer Run per Frontier Ticket, oldest Order first, with at most 3 Ticket Runs working at once across all Orders (`createForeman(ports, { maxConcurrentRuns })`). A Run waiting on the owner's answer doesn't count toward that limit, since its session is saved rather than working; an answered Run resumes at once. Every Order gets one Integration Branch, `factory/order-<id>/integration`, created from the default branch when its first Ticket Run starts (`OrderView.integrationBranch`). Each Ticket Run's branch is cut from it. A Ticket has one Implementer at a time (ADR-0002). Its prompt is `/mattpocock-skills:tdd` plus the skill packs of the Ticket's Roles, which `packages/foreman/src/roles.ts` maps in one place (`ROLE_PACKS`), next to each Role's permission profile (`ROLE_PERMISSIONS`): a devops-only Ticket's Implementer may change only infra paths (CI, containers, deployment, infrastructure as code, `scripts/`; `INFRA_PATHS`), passed as `RunRequest.editablePaths`, and the runner fails the Run if its commits change anything else. A Ticket that also carries an app Role may change app source too. Reviewers stay read-only. When the Implementer finishes, the Ticket goes InReview and one read-only Reviewer Run per Role label starts (`/mattpocock-skills:code-review` of the changes since the Integration Branch, from that Role's perspective; `RunView.reviewer`, `RunRequest.readOnly`), on the reviewer model from Settings. Each Reviewer ends with `<verdict>pass</verdict>` or a list of findings and `<verdict>changes</verdict>`, recorded as `RunView.verdict` and commented on the Ticket. Findings from any Reviewer start another Implementer pass on the same branch with the findings in its prompt, which is reviewed again, up to `maxReviewRounds` rounds (default 3). Reviewers and later passes start only while the Order may start Runs, like every Run. When every Reviewer passes, the Foreman merges the Ticket's branch into the Integration Branch, lists the commits that landed on the Ticket (`TicketView.commits`), closes the Ticket, and its dependents join the Frontier. A merge that conflicts fails the Run, naming its branch and the conflicting files, and leaves the Integration Branch as it was. Nothing writes the default branch: that waits for the merge Gate. A failed attempt is retried: a failed or stalled Ticket Run (Implementer or Reviewer, e.g. a Reviewer that commits or ends without a verdict), work whose merge conflicts, and work its Reviewers still reject after the last review round all fail the attempt (the Implementer Run, or the failing Reviewer, carries the reason), stop its other Reviewers, and the Ticket is retried from a fresh Implementer Run, up to 3 attempts in all: the Ticket waits in state Retrying for 1 minute before the second attempt and 2 minutes before the third (`retryAt` on the Ticket), then goes back to Ready for the reconcile loop. A working Run that reports nothing (no activity, Cost or Brain proposal) for 20 minutes is stalled: the Foreman stops it and counts it as a failed attempt. A Run waiting on the owner's answer is never stalled. After 3 failed attempts the Ticket is Failed, swaps `ready-for-agent` for `ready-for-human`, gets a comment listing each attempt's failure, and a `FailedTicket` item opens in the Inbox: approving it (Retry) gives the Ticket a fresh round of 3 attempts, rejecting it (Take over, with an optional note) leaves it to the owner. Timers come from the clock port (`setTimer`); the fake clock runs them as tests advance it. Each Run's view keeps its attempt number (an attempt's Reviewers and later passes share it), its failure reason and its latest 20 activities (`RunProgressed` events). Each Ticket's state (Blocked, Ready, Running, InReview, NeedsInfo, Retrying, Done, Failed, Stopped) is on `OrderView.tickets` and changes with a `TicketStateChanged` event. When every Ticket is done (its work passed review and landed), the Order moves to Verifying. Holdout Scenarios (ADR-0006): the grilling PM is asked to end grilling with 3 to 10 plain-language scenarios in a `<holdout-scenarios>` JSON block. The Foreman takes the block out of what the PM said, so the scenarios never reach the conversation, the spec, the tracker or any Implementer's or Reviewer's prompt, and the Brain's search and MCP server never return them. It commits them to the Brain at `holdout/orders/<date>-<request>-<id>.md` (`OrderView.holdout`). In Verifying a Verifier Run (role `verifier`, on the verifier model, on a branch cut from the Integration Branch) is the only Run whose prompt carries them. It ends with a JSON verdict per scenario, with evidence, which the Foreman records on `OrderView.holdout.rounds`. A scenario it skipped fails. If every scenario passes, the Order moves to the merge Gate (phase MergeGate): the Foreman merges whatever main gained since the Integration Branch was cut into it (`Repo.mergeDefaultBranch`), pushes it and opens the Order's one PR into main through the repo host (`RepoHost.proposeBranch`; an Order that comes back to the Gate reuses its open PR), and reads the PR's Checks (`RepoHost.checks`, from `gh pr view --json statusCheckRollup`) every 30 seconds until none is pending, or for an hour at most (`OrderView.mergeGate`). Then a `MergeGate` item opens in the Inbox with the PR, its Checks, the last Verifying round's pass rate and evidence, and the Order's Cost. Merge (approve) merges the PR through the repo host: the owner is the only one who ever merges to main. The Order then moves to Retro, and every other Order on the same repo waiting at its merge Gate has its item withdrawn, merges the new main in, pushes, and waits for its Checks again before its Gate reopens. If main conflicts with an Integration Branch, a Ticket "Merge main into the Integration Branch" naming the files is filed and the Order goes back to Building. Reject needs a comment and a choice (`ResolveInboxItem.backTo`): back to Building, where a PM Run (to-tickets) cuts the comment into more Tickets, or back to Grilling with the comment, so the spec Gate runs again. Abandoning an Order closes its PR unmerged. A Target Repo has at most 2 open Orders (Settings: `maxOpenOrdersPerRepo`); a further Order waits in Intake (`OrderView.queued`) and starts, oldest first, when one of them merges (reaches Retro) or is abandoned, or when the limit is raised. Each failure becomes a fix Ticket labelled `holdout-fix` (`TicketView.fixesVerifyingRound`), written from the Verifier's description of the failed behaviour with any quote of a scenario (five words in a row) replaced by `[withheld]`. The Order then goes back to Building, and verifies again when the fixes are done. Every third failed round in a row files its fix Tickets but doesn't build them: a `VerifyingEscalation` item opens in the Inbox, where Try again goes back to Building and Stop abandons the Order. The Verifier boots the app from the Target Repo's Run Recipe (`docs/agents/run-recipe.md` on the default branch: its Boot, Seed and Health check sections go into the Verifier's prompt), waits for the health check, then exercises each scenario with throwaway Playwright or API scripts. It keeps evidence files (logs, scripts, screenshots) in `$EVIDENCE_DIR`: `boot/` for the boot, `H1/`, `H2/`, … per scenario. The Foreman reads them through the evidence store port (`EvidenceStore`, for a Run started with `RunRequest.collectsEvidence`) and attaches them to the round (`files`) and to each scenario's result. The verdict opens with a `boot` entry. If the app didn't pass its health check, every scenario fails as not checked and one fix Ticket asks to make the app boot. A Run Recipe without a Boot or Health check section can't be verified: a `VerifierFailed` item opens in the Inbox at once. A Verifier Run that fails or stalls, can't be started, or ends without a usable verdict never leaves the Order stuck in Verifying: the round is tried again after 1 minute, then 2 minutes (`failures` and `retryAt` on the round), and after 3 failed attempts a `VerifierFailed` item opens in the Inbox, where Retry gives the round 3 fresh attempts and Stop abandons the Order. An Implementer that is genuinely stuck asks rather than guesses: its Ticket gets the `needs-info` label, a comment with the question and the NeedsInfo state, and a `Question` item opens in the Inbox. The `AnswerQuestion` command (or an `Answer` to an Order with exactly one open Question) resolves it, takes `needs-info` off, comments the answer on the Ticket and resumes the same Run session. The rest of the Frontier keeps working meanwhile. The Order pauses (phase Paused) only when every remaining Ticket waits on a Question, directly or behind one, and goes back to Building when one is answered. Cost, the per-Run budget, the Order cap (which puts an Order on hold, a different thing from the Paused phase), the monthly ceiling and Settings are described under "Cost, caps and Settings". Agents never write the Brain: a Run proposes changes (`RunProposedBrainChange`) and the Foreman commits them. A section for a Dossier is committed at once. A new decision, a preference change or a lesson becomes a Brain change Inbox item and is committed only when the owner approves it (decisions are numbered `decisions/NNNN-title.md`, lessons go to `lessons/`). Abandoning an Order closes its Dossier. A closed Dossier never changes: the Foreman refuses any write to it, and an agent's edit to one becomes a correction, a new decision that links back to it. `search(query)` is full-text search over the Brain and every known Target Repo's `GLOSSARY.md` and `docs/adr/` (every word must match, a quoted phrase stays together; no embeddings and no index).
- `packages/slack`: the Slack Surface (Bolt, Socket Mode). It turns mentions, "status?" messages and replies in an Order's thread into Foreman calls, and Foreman events into thread messages. Every conversation message is posted in the Order's thread, except the owner's own Slack replies, which are already there. Inbox items are posted there with Approve and Reject buttons (Reject asks for a comment in a modal), Continue and Stop for a cap pause (no comment needed), or, for an agent's Question, an Answer button that opens a modal for the answer, or, for a Ticket that failed every attempt, Retry and Take over buttons (Take over asks for an optional note), or, for a Verifying escalation, Try again and Stop buttons. Each is updated in place when it is resolved on either Surface. `@software-factory/slack/fakes` runs the same Bolt wiring against an in-memory Slack.
- `packages/agent-runner-sandcastle`: the real agent runner. Each Run is Claude Code in a Sandcastle Docker sandbox, on its own named branch of a host clone of the Target Repo. See "Real agent runner" below.
- `packages/assistant`: the Assistant (ADR-0004), in its own process and trust zone. See "Assistant" below.
- `packages/brain-git`: the real Brain store (ADR-0003), a git repo of markdown on this machine. A new Brain starts with an index, `decisions/`, `repos/` (one page per Target Repo), `dossiers/` (one page per Order) and `preferences.md`. Every change is one commit by the Foreman; it never pushes. The Brain contract (`@software-factory/foreman/testing`) runs against it in a real git repo in a temp folder, and against the in-memory fake.
- `packages/repo-git`: the real Repo port. Plain git on the host clone of the Target Repo (the same clone the agent runner uses). Merges are computed with `git merge-tree` and recorded with `commit-tree` and `update-ref`, so nothing checked out is touched and parallel Runs are safe. It never pushes, and it refuses the default branch. The Repo contract (`@software-factory/foreman/testing`) runs against it with real git in temp dirs, and against the in-memory fake.
- `packages/tracker-github`: the real Tracker, on GitHub Issues through the `gh` CLI. Native issue dependencies for blocking, with a `Blocked by: #n` body line as the fallback. The Tracker contract (`@software-factory/foreman/testing`) runs against it with a fake GitHub by default. It also holds `GitHubRepoHost`, the repo host: it pushes a Run's branch from the factory's clone of a Target Repo with host git, and opens, merges and closes its pull request with `gh`. `GitHubRepoDocs` reads a Target Repo's `GLOSSARY.md` and `docs/adr/*.md` through `gh api` for search; the UI server uses it with the real agent runner, and a `GitHubTracker` per Target Repo as the Foreman's tracker. A Foreman test drives Orders on two Target Repos through it on fake GitHubs.
- `packages/brain-mcp`: the Brain as a read-only MCP server for agents (`search_brain` and `read_brain_page`), served by the UI at `POST /api/mcp` (stateless Streamable HTTP, one JSON reply per request). Holdout Scenarios (`holdout/`) are never found or read through it.
- `packages/secret-store-keychain`: the real secret store, reading Run Recipe secrets from the macOS Keychain with the `security` CLI (see "Secrets per Run" below). The SecretStore contract runs against it with a fake `security` by default.
- `packages/service`: runs the factory as an always-on launchd service on the owner's Mac (see "Always-on service" below). It picks the UI's bind address and renders the LaunchAgent; `bin/` holds the scripts the owner runs.
- `apps/web`: the factory UI, a Next.js Surface. It hosts the Foreman in its server process, forwards commands to it over `POST /api/commands`, and streams its events over Server-Sent Events at `/api/events`. At startup it attaches the Slack Surface to the same Foreman. Each Order's page (`/orders/<id>`, see "The Order page") shows its spec, conversation, Tickets, Runs, Cost and Holdout evidence. The merge Gate in the Inbox shows the same evidence. `GET /api/evidence/<runId>/<path>` serves a Verifier Run's files, sandboxed by its Content-Security-Policy so a captured HTML page can't run scripts in the UI's origin. The Inbox (`/inbox`) lists everything waiting on the owner, with Approve and Reject, Continue and Stop for a cap pause, Try again and Stop for a Verifying escalation, Retry and Stop for a Verifier that failed every attempt, an answer box for an agent's Question or for the to-spec PM Run's seam check (questions in the grilling rounds stay in the conversation), Retry and Take over for a Ticket that failed every attempt, Resume now and Keep waiting at a plan limit, with its reset time, Approve and Reject for an Assistant action, or an editable Start Order and Dismiss for an Order the Assistant suggests. Each Order shows its Cost by Role and per Run, live, and the board shows the Cost totals. `/settings` edits the caps, the Run limit, the model per Role and Coding Hours (see "Cost, caps and Settings"). The Assistant chat (`/assistant`) shows the Assistant's digests and urgent news, lists every Assistant Task from either Surface, with its answer, its Cost in dollars and its tokens (Slack shows both under the answer too), and asks new ones. The Brain browser (`/brain`) shows the Brain's index, decisions, Target Repo pages, Dossiers, lessons and preferences, read-only; an Order's page links to its Dossier once it has one. It holds no business logic. By default its agents are canned fakes: the PM asks two grilling rounds and ends with three canned Holdout Scenarios, writes a canned spec and cuts four canned Tickets, and each Ticket Run reports one activity, commits one change to an in-memory repo and finishes after a second (its canned Reviewers pass it half a second later), except that the Implementer of "Saved settings" first asks a Question. The canned Verifier boots, keeps a boot log and a script and a screenshot per scenario, and passes every scenario a second after Verifying starts. `FACTORY_AGENT_RUNNER=sandcastle` switches to the real agent runner. The Settings start from env (see "Cost, caps and Settings").

```sh
npm install
npm run allowed-install-scripts   # the install scripts .npmrc allows (see "Supply-chain guards")
npx playwright install chromium   # once, for the end-to-end tests

npm run check       # typecheck + unit tests (Vitest) + end-to-end tests (Playwright); `npm test` is the same
npm run typecheck   # every workspace
npm run test:unit   # Vitest, through the Foreman's command/event seam
npm run test:e2e    # Playwright: builds and starts the UI on port 3100 against a Foreman wired to fakes
npm run dev         # the UI at http://127.0.0.1:3000 (loopback only), with in-memory fakes behind the Foreman
```

CI (`.github/workflows/ci.yml`) runs the same checks side by side: typecheck and unit tests in one job, and the end-to-end tests in five, each with its own UI server: the `chromium` project split into four shards (`--shard=N/4`), and the tests that restart the Assistant (`--project=assistant-restarts` with `SF_E2E_RESTARTS_ALONE=1`, so they wait only for the login, not for every other test). On CI each shard uses 2 workers and retries a failed test once, reporting it as flaky. Playwright's Chromium and the Next.js compiler cache are cached between runs.

### Supply-chain guards

The repo's `.npmrc` guards every install, `npm ci` in CI included, against freshly published malicious versions and install-time scripts:

- **No version under 3 days old** (`min-release-age=3`, npm's own setting since npm 11.10.0; Node 26 ships npm 11.12 or later). It applies whenever npm picks a version: `npm install <pkg>`, `npm update`, a new range. If no version is old enough, npm stops with `ETARGET … with a date before …`. Versions already in `package-lock.json` install as locked, so `npm ci` never re-checks them: review a lockfile change that adds new versions as you would code.
- **No install scripts** (`ignore-scripts=true`). No dependency's `preinstall`, `install` or `postinstall` runs, and neither do the root's own install hooks. `npm run <script>` still runs the script you name, but not its `pre`/`post` scripts. The exceptions are `allow-scripts[]=<package>` lines in `.npmrc`, each with a comment saying why. `npm run allowed-install-scripts` rebuilds just those packages with their scripts on; `make install` and CI run it after installing. None is allowed today: fsevents is flagged in the lockfile as having an install script, but it ships a prebuilt binary and runs nothing.

`scripts/allowed-install-scripts.test.ts` proves it: in a throwaway project with this `.npmrc`, `npm install` and `npm ci` leave dependencies' install scripts unrun, and only an allowed package's script runs.

**Allowing a package's install script.** Check what the script does (`npm query '#<package>' | jq '.[0].scripts'`), add `allow-scripts[]=<package>   # why it needs it` to `.npmrc`, run `npm run allowed-install-scripts`, and commit `.npmrc`. For a one-off without changing the list: `npm rebuild --ignore-scripts=false <package>`.

**Taking a version urgently** (a security fix published today): `npm install <pkg>@<exact version> --min-release-age=0`. The flag lifts the age limit for that one command, and the lockfile then holds the version, so `npm ci` installs it everywhere. Name the exact version, not a range, so nothing else new comes with it.

**In the sandbox image.** The image gives the agent the same two defaults in its global npm config (`/usr/local/etc/npmrc`, root-owned), and upgrades Node 22's npm 10, which doesn't know `min-release-age`, to npm 11.21.3. The block between `# --- Supply-chain guards` and `# --- End of supply-chain guards` in `packages/agent-runner-sandcastle/sandbox/Dockerfile` (and the Onboarding template, `SANDBOX_DOCKERFILE`) holds both. **Rebuild the image** to get them: `make image`. A Target Repo onboarded earlier has its own `.sandcastle/Dockerfile` without the block: copy it in from the template and rebuild that repo's image. An agent can still override the defaults for one command (`--ignore-scripts=false`); they are defaults, not a wall. Onboarding tells the Run Recipe how to install: `npm rebuild --ignore-scripts=false <package>` for a package that needs its install script, and `pip install --only-binary :all:` (wheels only, so no package's build script runs at install) for Python, with `--no-binary <package>` and a reason for a package that has no wheel.

The GitHub tracker's contract test against real GitHub is off by default. It creates issues, labels, a branch and a pull request, so give it a throwaway repo (never this one):

```sh
gh repo create <you>/sf-tracker-test --private --add-readme
SF_GITHUB_CONTRACT_REPO=<you>/sf-tracker-test npx vitest run packages/tracker-github
gh repo delete <you>/sf-tracker-test --yes   # needs: gh auth refresh -s delete_repo
```

Reading a real repo's glossary and ADRs through `gh` is also off by default. It only reads this repo: `SF_GITHUB_REPO_DOCS=1 npx vitest run packages/tracker-github`.

### The UI shell

Every page but `/login` sits in one app shell (`apps/web/src/components/shell`, drawn by the root layout). A fixed sidebar on the left holds:
- the factory's name, with a live-connection dot: Live, Reconnecting… or Offline. The UI keeps one connection to `/api/events` for every page, and when it drops it reconnects by itself, backing off from 1 to 30 seconds;
- a "Search or jump to… ⌘K" button, for the command menu (see below);
- the places: Inbox (with a live count of open items), Orders, Assistant, Brain and Settings, with the page you're on marked and each one's G shortcut in a tooltip;
- the Target Repos the Orders work on, those with open Orders first;
- a card with the month's Cost (factory and Assistant, UTC month) against the monthly ceiling, how many Runs are working, and whether new Runs may start: paused until you resume, paused at the monthly ceiling, a plan limit until when, or Coding Hours until when.

At phone width the sidebar is a menu button that opens it as a sheet. Toasts say when a new Inbox item opens and when a command sent from the UI worked or failed.

**Resizing and collapsing.** On wider screens, drag the sidebar's right edge to make it 200–360 px wide, and double-click the edge for the default 240 px. Its button at the bottom, **[**, or Enter on the focused edge collapses it to a 56 px icon rail: the places' icons (named in their tooltips), the Inbox count as a dot, ⌘K as an icon and the live dot stay; the Target Repos and the Cost card hide. The Order page's rail (Waiting on, Progress, Abandon) and the Assistant's Digest and urgent news column work the same way from 1024 px wide: drag their left edge (240–480 px), and collapse them with the button in their header or **]**, to a slim strip with an expand button. A collapsed Order rail still shows a badge when the Order waits on you, linking to its Inbox item. Each edge is a focusable separator ("Resize the sidebar", "Resize the side panel"): ←/→ move it in 16 px steps, Home and End go to the limits, Enter collapses or expands. Each panel's width and collapsed state are remembered in the browser (localStorage, per panel), and a script in the page's `<head>` puts them on `<html>` before the first paint, so nothing jumps on load. Narrower screens keep the phone layouts: the sidebar's sheet, and the side panels under the page. The arithmetic and the head script are in `apps/web/src/lib/panels.ts`; the handle, the buttons and `SidePanel` in `apps/web/src/components/resizable-panel.tsx`.

The look comes from Tailwind CSS and shadcn/ui components (`apps/web/src/components/ui`, copied into the repo), with every colour, font size, radius and spacing a token in `apps/web/src/app/theme.css`. It is dark first. The light set follows the system's `prefers-color-scheme`, and Settings → Appearance overrides it (System, Dark or Light), remembered in the browser. Inter and JetBrains Mono are served by the factory itself (`next/font/local`, files in `apps/web/src/app/fonts`), so the UI makes no request to Google. The end-to-end tests run axe on every main page in both themes and fail on any serious or critical violation (`apps/web/e2e/axe.ts`).

### The command menu and keyboard shortcuts

**⌘K** (Ctrl+K), or the sidebar's "Search or jump to…" button, opens the command menu. Typing fuzzy-searches:
- **Actions:** New Order; go to the next Inbox item; approve or answer the Inbox's selected item (or else the most recent one), which only opens it with its decision focused and never decides by itself; pause or resume new Runs; switch the theme.
- **Places:** Inbox, Orders, Assistant, Brain and Settings.
- **Orders**, by request, Target Repo or short id, and **Inbox items**, by title.

Each row shows its shortcut. ↑↓ move, Enter runs the selected row, Esc closes. **Pause new Runs** asks first, then sets the Foreman's pause (`newRunsPaused` in Settings, through `UpdateSettings`): no new Run starts, whatever the Coding Hours, until **Resume new Runs** clears it, and Runs already working finish. Coding Hours are never touched. The sidebar's card and Slack's status reply both say "Paused until you resume" while it holds.

Shortcuts, which do nothing while a dialog is open, nor while you type in a field, except ⌘K (Ctrl+K stays a field's own key):

| Keys | Does |
| --- | --- |
| ⌘K / Ctrl+K | Open the command menu (⌘K works in a field too) |
| ? | List every shortcut, grouped by where it works: Everywhere, Orders, Inbox, An Order, Assistant, In a field |
| N | New Order |
| [ | Collapse or expand the sidebar |
| ] | On an Order's page or the Assistant: collapse or expand the side panel |
| G then I, O, A, B or S | Go to Inbox, Orders, Assistant, Brain or Settings |
| J / K, Enter | On the Orders List: move the selection, open the selected Order |
| J / K, Enter, A, R, E | On the Inbox (see "The Inbox") |
| ⌘↵ / Ctrl+↵ | In a field: send what you typed (an answer, a comment, a new Order) |

They all live in one registry (`apps/web/src/lib/shortcuts.ts`: `SHORTCUTS`, each `{ keys, scope, label }`), which the key handler, the **?** overlay (`allShortcuts`), the menu's rows, the buttons' key hints and the sidebar's tooltips read. Whatever performs a shortcut registers it with its action (`useShortcut` in `apps/web/src/hooks/use-shortcuts.tsx`); keys that clash with another shortcut in the same scope, or with a global one, are refused.

### The Orders page

The Orders page (`/`) lists every Order, live, in three groups: **Needs you** (it has an open Inbox item, or a grilling round waits on your answer), **Working**, and **Done** (merged, or abandoned and marked so). Filter chips (All, Needs you, Working, Done) show their counts. Each row shows a status icon, the request, a one-line "what's happening" (such as "Merge Gate · 3 of 3 Checks passed", "Ticket #4 · backend Implementer, attempt 1" or "Waiting on your answer to round 2"), the phase, the Target Repo as it resolved (the folder path you typed shows on hover), Ticket progress, Cost (the cap on hover) and age, and the whole row opens the Order. The Board view has a column per phase (Grilling, Spec Gate, Building, Verifying, Merge Gate, plus Intake and Onboarding while an Order is in them); Done Orders aren't on it. The List or Board choice is remembered in the browser. In the List, **J** and **K** move a highlighted selection through the rows shown, and **Enter** opens the selected Order. Each group or column draws 100 Orders, then a "Show more" button. The factory's Cost totals are under the list. The grouping and the "what's happening" line come from `summarizeOrder` / `groupOrders` / `boardColumns` in the Foreman package (`order-summary.ts`), so Slack can reuse them.

**New Order** opens a dialog from the page's button or the **N** key (from any page, never while typing in a field): the request, the Target Repo with its live preview ("→ owner/name", "→ local/…", or why it would be refused), and an optional cost cap for the Order (empty keeps the default cap from Settings; it is set with `SetOrderCap` right after `StartOrder`). ⌘↵ (Ctrl+↵) starts it, and the dialog goes to the new Order's page. A refusal shows in the dialog.

### The Order page

An Order's page (`/orders/<id>`) updates live. Its header shows the request, the phase, the Target Repo (with Open on GitHub, or Copy the folder's path for a Local repo), where the Order was started (the UI, Slack or the Assistant: `OrderView.startedFrom`), its Cost against its cap with **Set cap**, and a stepper of its phases: Intake, Onboarding (only when the Order onboarded its repo), Grilling, Spec Gate, Building (Ticketing and a pause for answers count here), Verifying, Merge Gate and Done, or Abandoned with the steps it never reached marked skipped. The current step says what holds the Order: its cap, a plan limit, its queue behind the repo's other Orders, a pause for answers, or what holds every new Run (Coding Hours, the monthly ceiling).

Five tabs, chosen in the URL (`?tab=overview|tickets|runs|cost|evidence`, so a reload keeps it); with none chosen the page follows the phase (Tickets while building, Evidence while verifying, Overview otherwise):

- **Overview**: the spec (its summary, a link to its Issue, the full text), the merge PR or delivered branch with its Checks, and the conversation with the PM, with a reply box when the PM waits on your answers (⌘↵ sends).
- **Tickets**: the Ticket graph, a column per wave of blockers, each Ticket with its Roles, state, attempts, sandbox retries, Cost and blockers, then the commits each landed on the Integration Branch.
- **Runs**: every Run, newest first, beside the selected one's log (`?run=<id>`, else the working one): its activity as it streams, each finish check, the Supervisor's scores and interventions, and how it ended ("Sandbox failed to start, not a failed attempt", "Interrupted, not a failed attempt" at a plan limit or restart, a failure's reason, or a Reviewer's verdict).
- **Cost**: the Order's Cost by Role and by Run.
- **Evidence**: the Holdout pass rate, each Verifying round's verdicts and evidence, whether the app booted, and its evidence files, with screenshots inline.

The rail on the right says what the Order is waiting on (your answer, an Inbox item with Approve inline where one click settles it and a link to it in the Inbox, or nothing from you and what the factory does next), Ticket progress, the Integration Branch, the Dossier once there is one, and **Abandon Order** (after a confirmation). The summaries come from the Foreman package's `order-page.ts` (`orderPhaseSteps`, `orderWaitingOn`, `orderRuns`, `runLog`, `orderCostByRole` and more), so Slack can reuse them.

### Brain

Set `FACTORY_BRAIN_PATH` to the folder that holds the Brain, for example `FACTORY_BRAIN_PATH=$HOME/factory-brain`. On first use the UI server creates it as a git repo with the starting pages. An existing Brain repo is used as it is. A folder that has files but isn't a git repo is refused. Without the variable the Brain lives in memory, saved with the factory's checkpoint (see "Restarts"). The end-to-end tests always use a fresh temp folder of their own, never this one. To keep a copy elsewhere, add a remote to the Brain repo and push it yourself.

The UI's Brain browser (`/brain`) is read-only. On the left are the sections (Index, Decisions, Target Repos, Dossiers, Lessons, Preferences), with the open section's pages listed under it. On the right is the page, rendered as Markdown: a paragraph keeps its line breaks, raw HTML stays text, and links lead to other Brain pages, or open outside pages in a new tab. A folder shows its index page and then every page in it. The search box at the top searches the Brain and every Target Repo's glossary and ADRs, as agents' `search_brain` does (so Holdout Scenarios are never found), and lists the best 20 pages with their matching lines (`/brain?q=…`).

### The Inbox

`/inbox` has two panes. On the left, everything waiting on you, newest first: each row has its kind's icon and colour, the kind, the title, the Order (or who it concerns) and its age. On the right, the selected item, with what it holds and its controls; the selection is in the URL (`/inbox?item=<id>`), so a reload keeps it and you can link to it. With no `?item=`, the first item is shown. At phone width the panes stack: the list, then the item with a Back button.

Every kind has its own view. A merge Gate shows tiles for its Checks, its Holdout pass rate and the size of the change ("+120 −14 · 4 files": GitHub's additions, deletions and changed files, read through the RepoHost when the Gate opens, or a Delivered branch's diff stat; Slack's merge Gate message says the same), then the Check list with any output, the Holdout results with the Verifier's evidence, and the PR; a Delivered branch shows its folder, the `git merge` command with a Copy button, the diff stat and the patch. A Brain change shows the page it changes as a line diff (kept, removed and added lines), read from the Brain when the item opened: a preference against the preferences page as it is, a new decision or lesson as a whole new page of added lines. Slack lists the added and removed lines of an existing page. The wording of every choice comes from the Foreman's `inbox.ts`, as Slack's does. Rejecting asks for a comment only where the Foreman uses it (`rejectionComment`): a spec, Onboarding or merge Gate or a Brain change asks what should change (required); taking over a failed Ticket or denying credentials asks for an optional note. Every other rejection (Stop at a cap, Cancel a new repo, Dismiss a suggestion…) asks one confirmation instead, such as "Stop: Add a dark mode toggle?", where Slack's button acts straight away. A toast confirms each decision, and errors show under the controls. After you decide, the selection moves on to the next item.

Keys (in the shortcut registry under the Inbox's scope, so **?** lists them there), which do nothing while you type in a field or a dialog is open: **J**/**K** move through the list, **Enter** goes to the item, **A** readies its approve-type decision (Approve, Merge, Continue, Retry…): the button is focused and highlighted with "Press A again or Enter to confirm, Esc to cancel", and only A again or Enter takes it. **R** opens its reject comment box or confirmation (it never rejects by itself), and **E** goes to a Question's answer box. A, R and E act on the item the URL selects, even when pressed straight after J or K, before the page has drawn it. ⌘↵ sends an answer or a comment.

When Slack (or another tab, or the factory) resolves the item you have open, it leaves the list, a toast says where and how ("Resolved in Slack: Stopped"), and the selection moves on to the next item. An item opened by its link once resolved shows read-only, saying where it was resolved and how, with a Next item button. "Recently resolved" lists the Foreman's latest 20 resolved items (`resolvedInbox()`), read-only; they live in memory only, so a restart empties the list.

### Restarts

The factory can be killed at any moment and picks up where it left off (ADR-0009). After every step the Foreman saves a checkpoint, `foreman.json` in `FACTORY_DATA_DIR` (default `~/.local/share/software-factory/state`, readable only by you, never inside the Brain or a Target Repo): Orders and their phases and holds, Tickets with their attempts and retry times, Runs and their Cost, open Inbox items (Gates, Questions, failed Tickets, Assistant approvals, …), Verifying rounds, the merge Gate's Checks, Settings changed on `/settings`, spend, a plan-limit pause, Assistant Tasks and notices. Secret values are never saved. A save writes a temp file and renames it over the old one, so a crash mid-save keeps the last checkpoint; a checkpoint that can't be read is set aside as `foreman.json.unreadable-<time>` and the factory starts empty. On start the Foreman loads it and reconciles it with the tracker, the Brain and git, which stay the source of truth: Tickets closed meanwhile are Done, Tickets of an Order the checkpoint doesn't know about are adopted, and the Frontier is re-read. Each Run is re-attached to the agent runner. A Run that was working died with the process, so it is started again, which doesn't count as a failed attempt; a Run waiting on your answer resumes in its saved session with the real runner (which keeps its waiting Runs, without secrets, in `runner.json` beside the checkpoint), and with the canned runner its Question is withdrawn and asked again. Timers are armed again: retries, the stall watchdog, a plan-limit resume, Verifier retries, the merge Gate's Check polling, Coding Hours and the Assistant's heartbeat (a digest missed while the factory was down isn't sent late). An Assistant Task that was working fails and can be asked again. The event log is history only: deleting it changes nothing. It is `events.sqlite` in `FACTORY_DATA_DIR` (`canned-events.sqlite` with canned agents), an append-only SQLite file on Node's built-in `node:sqlite` (ADR-0010): one slim row per Foreman event (time, type, Order, Run and Ticket ids, and the event without its Order view), including each Run's activity as the runner reads it from Claude Code's stream-json. While running, the Foreman reconciles every Order with the tracker once a minute (`createForeman(ports, { reconcileEveryMs })`), so a Ticket closed by hand unblocks its dependents. With real agents (or `FACTORY_TRACKER=github`), each Order's spec and Tickets live in its Target Repo's GitHub Issues (`ForemanPorts.trackerFor`), which are never saved in the checkpoint: a restart reconciles with GitHub itself. `FACTORY_TRACKER=fake` keeps the in-memory tracker even with real agents. With fakes, the in-memory tracker, repo, repo host and Brain are saved with the checkpoint, so `make dev` restarts into the same world. Canned agents use `canned-foreman.json` instead, so a demo never mixes with real Orders; delete it to start the demo over. The end-to-end tests use a temp folder of their own.

| Variable | Default | Meaning |
| --- | --- | --- |
| `FACTORY_DATA_DIR` | `~/.local/share/software-factory/state` | The factory's checkpoint and the real runner's waiting Runs |

### Real agent runner

The default agent runner is a canned PM. Set `FACTORY_AGENT_RUNNER=sandcastle` to run real agents: Claude Code (`claude --print`, stream-json) in a [Sandcastle](https://github.com/mattpocock/sandcastle) Docker sandbox. Sandcastle is pinned at 0.18.0.

- **Skills.** The Foreman starts each phase by sending the skill's plugin slash command as the Run's prompt, for example `/mattpocock-skills:grill-with-docs <request>`. `skillPrompt()` in `@software-factory/foreman` builds it. The runner passes the prompt to Claude Code verbatim.
- **Questions and resume.** Headless Claude can't wait for a reply in the middle of a turn. The runner appends a short protocol to the system prompt: the agent ends its turn with a `<questions>` JSON block, or with `<promise>COMPLETE</promise>` when it is done. A turn that ends in plain words counts as one question. The owner's answer resumes the same captured Claude Code session (`--resume`).
- **Brain.** Every Claude Code invocation gets the Brain's MCP server (`--mcp-config`), so agents can call `search_brain` and `read_brain_page`. The system prompt tells agents they can't write the Brain and how to propose a change: one `<brain-proposal>` JSON block per change in the turn's final message. The runner reports each block to the Foreman, which checks it. Sandboxes reach the MCP server through the credential gateway's `/brain-mcp` route, which forwards to the factory's own `http://127.0.0.1:<FACTORY_PORT>/api/mcp` (see "Sandbox network"). If the UI listens elsewhere (for example `FACTORY_BIND=tailscale`), set `FACTORY_BRAIN_MCP_URL` to where this machine reaches it. With `FACTORY_SANDBOX_EGRESS=open`, sandboxes reach it directly instead, at `host.docker.internal` (Docker Desktop forwards it to the Mac's loopback) or `FACTORY_BRAIN_MCP_URL`.
- **Workspace.** Each Target Repo is cloned once with `gh repo clone` into `FACTORY_REPOS_DIR/<owner>/<name>`. Each Run works on its own branch, `factory/order-<id>/<role>-<run>`. A Ticket's Runs share `factory/order-<id>/ticket-<n>`. A read-only Run (a Reviewer) works on its own throwaway branch `factory/order-<id>/ticket-<n>-review-<role>-<run>`, cut from the Ticket's branch, and is also denied Edit, Write, NotebookEdit and git commands that make or move commits; if it commits anyway, the runner fails the Run. Sandcastle creates the worktree, so your own checkouts are never touched. A Ticket Run's branch starts from the Order's Integration Branch, which the Foreman creates in the same clone and merges each finished Ticket Run into (after fetching the default branch from `origin`). Agents are denied `git push` and `gh pr merge` through Claude Code's `permissions.deny`, so no Run can push to main.
- **Reports.** A Run reports activity (`RunProgressed`), commits and branch (on `RunFinished`), and Cost (`RunCostUpdated`). Cost is the tokens and Claude Code's cost estimate from its final `result` line. A resumed session reports cumulative totals, so the runner records only the difference. A Run's latest Cost appears on its `RunView`. Each turn runs with `--max-budget-usd` set to what is left of the Run's budget (`RunRequest.budgetUsd`), and a turn stopped there fails the Run with "It reached its per-Run budget". The Run's model is `RunRequest.model`. A usage-limit failure (a rejected `rate_limit_event`, or "You've hit your … limit") comes with `planLimit` on `RunFailed`, which includes the reset time when Claude Code gives one. A turn with no output for 20 minutes fails.
- **One worktree setup at a time per clone.** At the start of every `run()`, Sandcastle 0.18.0 prunes stale worktrees (`git worktree prune`, then deletes every folder under `.sandcastle/worktrees/` that isn't a registered worktree) and then adds the Run's own worktree. Runs that share a clone could trip over each other there, for example a Ticket's Reviewers, which start together: one Run's tidy-up could delete another Run's half-made worktree. So the runner holds a lock per clone (by its real path, so a Local repo's clone in `FACTORY_REPOS_DIR/local/…` has one too) from the start of a Run's `run()` until its worktree is registered and the sandbox starts, or until setup fails. Agents still work in parallel once their worktrees exist. The same lock covers the worktree's removal after the sandbox closes. Runs on different clones never wait on each other. The lock lives in the factory's process (`CLONE_LOCKS`), so two factories must not share `FACTORY_REPOS_DIR`.
- **A sandbox that fails to start isn't a failed attempt.** A Run that fails before its agent starts, while its worktree is made or its sandbox starts, reports `RunFailed` with `sandbox: true`. Its reason starts "The sandbox failed to start, before the agent started:" and gives the underlying error, such as git's message. The Foreman shows it as `SandboxFailed` ("Sandbox failed to start" in the Order page's Runs tab), not `Failed`, says "Sandbox failed to start, not a failed attempt" in the conversation, and starts it again after 30 seconds without using up one of the Ticket's attempts. An Implementer Run starts again as the same attempt. A Reviewer Run starts again on its own, for the same review round: the other Reviewers keep working and the Implementer's attempt stands. Sandbox start failures are counted per Run slot: a Ticket's Implementer, each of its Reviewer Roles, and each Role of the Order's own Runs. So Reviewers that fail together (Docker down) never add up. After 3 sandbox start failures in a row in one slot, the Ticket fails and goes to the Inbox as a Failed Ticket, with the sandbox error as the reason. A Run whose agent gets going starts its slot's count again. A Run of no Ticket (PM, Onboarding, Verifier, Retro) whose sandbox fails to start starts its step again the same way after 30 seconds, without using up an attempt or a Verifier round; after 3 in a row it fails as any failed Run of its kind would, with the sandbox error as the reason. The merge Gate's `local tests` Check does the same when its sandbox fails to start: it stays pending, saying "The sandbox failed to start, retrying", and runs again after 30 seconds; after 3 in a row it fails with the sandbox error as the reason.
- **No `.sandcastle/.env`.** Sandcastle 0.18.0 reads `<clone>/.sandcastle/.env` on every `run()`, fills each key listed there with an empty value (`KEY=`) from the host's environment, and passes the result into the sandbox. The host's environment is the factory's own, with `CLAUDE_CODE_OAUTH_TOKEN`, `FACTORY_OWNER_TOKEN`, Slack and GitHub tokens. So before every agent turn (a Run's start, every resumed turn, and Verifier, Onboarding and Reviewer Runs alike), the runner checks the Target Repo's clone. If `.sandcastle/.env` exists, whether it is a file, a symlink or anything else, the Run fails without being retried, and its reason names the file. The runner never reads or logs the file's contents. Remove the file from the clone (and from the repo, if it is committed), then retry. Secrets reach a Run only the factory's way: the Run Recipe's Required secrets from the secret store, plus the credential gateway's placeholder key (or, with `FACTORY_SANDBOX_EGRESS=open`, the OAuth token), in the read-only `/run/factory-env/env` file (see "Secrets per Run" and "Sandbox network"). Don't follow `sandcastle init`'s advice to put a `GH_TOKEN` in `.sandcastle/.env`, and don't create `.sandcastle/.env.example`.
- **What else reaches the sandbox.** Checked in Sandcastle 0.18.0: the container's environment is only `docker run -e K=V` built from that `.env` result, the sandbox provider's `env` and the agent provider's `env`. The runner's sandbox `env` is only the locked network's routing (`ANTHROPIC_BASE_URL`, `HTTPS_PROXY`, `GIT_CONFIG_*` and the like; nothing secret, see "Sandbox network"), or none when the network is open, and the agent `env` holds only `EVIDENCE_DIR` for a Verifier and the finish check's command. Claude Code's `env` defaults to empty, not to the host's. `docker exec` adds no `-e` flags, and every `-e` carries its value, so Docker never copies a variable from the host. Sandcastle's host-side `git` and `docker` commands inherit the factory's environment, but they run on the host, not in the sandbox. Sandcastle's `noSandbox()` provider would pass the whole host environment, so the runner only uses Docker. The check happens just before Sandcastle runs, so a file created between the check and Sandcastle reading it would still be read. That only matters if something on the host writes to the factory's clones while a turn starts.
- **Hardened sandboxes.** Every sandbox drops all capabilities, runs as a non-root user under no_new_privs with process, memory and CPU limits, and never mounts the owner's home, credentials or the Docker socket (see "Sandbox hardening").
- **Locked network.** Every sandbox joins an internal Docker network whose only way out is the factory's credential gateway, which reaches only an allowlist and adds the factory's tokens itself; the sandbox holds placeholders. No sandbox starts while the gateway is down (see "Sandbox network").

Settings (in the env file):

| Variable | Default | Meaning |
| --- | --- | --- |
| `FACTORY_AGENT_RUNNER` | (canned PM) | `sandcastle` for real agents |
| `CLAUDE_CODE_OAUTH_TOKEN` | none | Subscription auth for the agent, from `claude setup-token`. Only the credential gateway holds it; sandboxes get a placeholder (see "Sandbox network") |
| `GH_TOKEN` or `GITHUB_TOKEN` | none | A GitHub token the credential gateway adds to sandboxes' git fetches and GitHub API reads (never writes). Without one they go out anonymously |
| `FACTORY_SANDBOX_EGRESS` | `locked` | `open` lets sandboxes reach any host and hold the Claude token, as before the gateway; logs a warning and shows on Settings |
| `FACTORY_SANDBOX_EGRESS_ALLOW` | see "Sandbox network" | The whole allowlist of hosts sandboxes may reach, comma- or space-separated; `*.example.com` covers subdomains |
| `FACTORY_REPOS_DIR` | `~/.local/share/software-factory/repos` | Where Target Repos are cloned |
| `FACTORY_SANDBOX_IMAGE` | `sandcastle:<repo-dir-name>` | Docker image for every Run |
| `FACTORY_EVIDENCE_DIR` | `~/.local/share/software-factory/evidence` | Where Verifier Runs keep their evidence files, one folder per Run, mounted into the sandbox at `/home/agent/evidence` (`$EVIDENCE_DIR`) |
| `FACTORY_MODEL_<ROLE>` | `claude-opus-5-5` for PM and Verifier, `claude-sonnet-5-5` for other Roles | Fallback model for a Run that names none. The Foreman always names one from Settings (see "Cost, caps and Settings"). |
| `FACTORY_BRAIN_MCP_URL` | `http://127.0.0.1:<FACTORY_PORT or 3000>/api/mcp` (with `FACTORY_SANDBOX_EGRESS=open`: `http://host.docker.internal:…`) | Where the Brain's MCP server is reached: by the credential gateway, or with an open network by the sandboxes themselves |
| `FACTORY_SANDBOX_PIDS_LIMIT` | `2048` | The most processes one sandbox may run (`--pids-limit`); a whole number |
| `FACTORY_SANDBOX_MEMORY` | `6g` | One sandbox's memory, with no swap on top (`--memory`); a number with a unit, `k`, `m` or `g` |
| `FACTORY_SANDBOX_CPUS` | `2` | How many CPUs one sandbox may use (`--cpus`); fractions such as `1.5` allowed |

The image must contain git, gh, Claude Code, Matt Pocock's skills plugin and Playwright with Chromium (for the Verifier; `npm install -g playwright` with `PLAYWRIGHT_BROWSERS_PATH` and `NODE_PATH` set, as in `packages/agent-runner-sandcastle/sandbox/Dockerfile` and the Onboarding Dockerfile, so rebuild an older image); see "Onboarding" below for how it gets the plugin. The runner keeps each Run waiting on the owner (its captured session, never its secrets) in `runner.json` in `FACTORY_DATA_DIR`, so after a restart it resumes in the same session (see "Restarts").

The contract test against real Claude Code is off by default. It spends real tokens (two short Opus turns), so point it at a throwaway repo. The steps are in `packages/agent-runner-sandcastle/src/sandcastle.contract.test.ts`:

```sh
CLAUDE_CODE_OAUTH_TOKEN=… SF_SANDCASTLE_CONTRACT_REPO=<you>/sf-runner-test \
  npx vitest run packages/agent-runner-sandcastle/src/sandcastle.contract.test.ts
```

The real Verifier's end-to-end test is off by default too (`SF_VERIFIER_E2E=1`). It copies a sample Target Repo (`packages/agent-runner-sandcastle/fixtures/sample-target-repo`) into a temp git repo, so no GitHub repo is involved, and has the Verifier boot it from its Run Recipe and judge three scenarios with evidence files. It needs Docker, the sandbox image with Playwright and one Opus turn of tokens; the steps are in `packages/agent-runner-sandcastle/src/verifier.e2e.test.ts`:

```sh
SF_VERIFIER_E2E=1 FACTORY_SANDBOX_IMAGE=sandcastle:factory CLAUDE_CODE_OAUTH_TOKEN=… \
  npx vitest run packages/agent-runner-sandcastle/src/verifier.e2e.test.ts
```

### Local repos

You can type a folder path as the Target Repo instead of `owner/name`: in the UI's New Order dialog, in Slack (`repo:~/PycharmProjects/turncall`), or in the Target Repo field of an Assistant Order suggestion. Set the one folder such paths may point into in the env file (`make env-file` writes a commented example):

```sh
FACTORY_LOCAL_REPOS_ROOT=~/PycharmProjects
```

The Foreman resolves the path when the Order starts, the same way for every Surface:

- `~` means your home folder, and trailing slashes don't matter.
- After `..` and symlinks are resolved, the folder must be inside `FACTORY_LOCAL_REPOS_ROOT` (not the root itself), and it must be the top folder of a git repo. A path that escapes the root through `..` or a symlink is refused.
- The folder's `origin` remote names the repo. `git@github.com:owner/name.git`, `https://github.com/owner/name` and `https://github.com/owner/name.git` all resolve to `owner/name`, and from then on the Order is an ordinary GitHub Order on that repo, with pull requests, CI checks and Issues. The UI's board and Order page and the Order's Slack thread show the path and what it resolved to, e.g. `~/PycharmProjects/turncall → kobikis/turncall`.
- A folder whose `origin` isn't on GitHub, or that has no `origin`, is a **Local repo**, named `local/<path under the root>` (e.g. `local/turncall`, or `local/clients/acme` for a nested folder). You can start later Orders on it by typing either its path or that name.

Each case is refused with its own reason. In the UI, the New Order dialog shows what the Target Repo you type resolves to ("→ kobikis/turncall" or "→ local/turncall"), or why it would be refused, once you pause typing, before you start anything. It asks the Foreman's read-only `previewTargetRepo` query, through `GET /api/target-repo?input=…` (behind the owner's login like every `/api/*` route), which runs the same checks as starting an Order but clones, refreshes and creates nothing. Slack has no step before starting, so there the Order's thread says it. While `FACTORY_LOCAL_REPOS_ROOT` is unset, every path (and every `local/…` name) is refused with a reason that names the setting. The Foreman only reads the folder and never changes it, apart from the Delivered branches below. Every repo-host operation on a Local repo (reading its files, delivering, checking for a merge, deleting a branch) resolves its `local/…` name to the folder afresh, the same way, and refuses once the folder no longer resolves to that same Local repo: it was moved or deleted, swapped for a link to another repo, or given a GitHub `origin`. A known gap: the folder could still be swapped between that check and the git command that follows it (a time-of-check to time-of-use window on the folder's real path), which the factory accepts for now. For a GitHub repo, work happens in the factory's own clone of `owner/name` under `FACTORY_REPOS_DIR`.

A Local repo works offline:

- **Its own clone.** The factory clones the folder (`git clone <folder>`) into `FACTORY_REPOS_DIR/local/<path>`, and fetches the folder's default branch (`main`, else `master`, else the branch checked out there) into it before each Order. **The factory only sees what is committed on that branch.** Uncommitted changes, staged files and other branches in your folder are never seen, so commit what an Order should build on. Your working tree, index and checked-out branch are never touched.
- **Its Tickets.** The spec and Tickets live in the factory's data folder, `FACTORY_DATA_DIR/trackers/local/<path>/issues/` (`canned-trackers/` with canned agents), one Markdown file per Ticket (`01-<title>.md`) in Matt Pocock's local-markdown format: the title, then `Status:`, `Labels:` and `Blocked by:` lines, the body, and a `## Comments` section. Your repo stays clean. They show in the UI and in Slack like GitHub Issues, and the Frontier, retries, Failed Tickets and restart recovery work on them as on GitHub.
- **Its docs.** Search reads `GLOSSARY.md` and `docs/adr/` from the clone's default branch. The repo gets its own Brain page, `repos/local/<path>.md`.
- **Delivered branches instead of pull requests** (ADR-0011). Everything that is a pull request on GitHub is a branch the Foreman brings from its clone into your folder, named `factory/…`:
  - the Onboarding (see "Onboarding") as `factory/onboarding`;
  - the Order's Integration Branch at the merge Gate as `factory/order-<first 8 characters of the Order id>`;
  - each approved repo change from the Retro (a repo lesson, or the Run Recipe's `## Test` section) as `factory/lesson-<id>`.

  It delivers by running `git fetch <clone> <commit>:refs/heads/factory/<name>` in your folder, with your hooks off (`core.hooksPath=/dev/null`), no tags, no submodules and no automatic gc. Git itself refuses to fetch into a branch checked out in your folder or any of its worktrees, whatever `receive.denyCurrentBranch` says, so the check and the update are one step; the Foreman also checks first, to say why it won't. It never overwrites work it didn't deliver: a delivery that isn't a fast-forward is allowed only while `factory/<name>` is still at the commit the factory delivered last. That commit is recorded as `refs/delivered/factory/<name>` in the factory's own clone (never in your folder), and the record is deleted once the branch's Inbox item closes: merged, Done or Reject. A repo lesson's branch has no Inbox item, so its record stays in the clone. If you committed on the branch or moved it, the delivery is refused, saying so; rename or delete the branch to have it delivered again. Reject deletes the branch (`git branch -D`, hooks off) only when it is still at the delivered commit, and otherwise leaves it and says why. A merge Gate whose branch was refused opens a **Delivery refused** item in the Inbox (UI and Slack) with the last reason and when the next try is, and the factory tries again after 1, 2 and 5 minutes, then every 15, updating the item in place each time. So switching your worktree away (or renaming your branch) is enough: the next try delivers it, the item closes and the merge Gate opens. **Try now** tries at once; **Stop** abandons the Order. It never touches your working tree, index or checked-out branch. Agents still can't push.
- **You merge them.** The Onboarding and merge Gate items keep their kinds, but instead of "approve and merge" they show where the branch is, the exact command (`git merge factory/order-1a2b3c4d`, run in your folder on your default branch), its diff stat and the patch (cut short past 20,000 characters), in the UI and in Slack. Merge it yourself. On its timer (every minute, with the reconcile loop) the Foreman notices once the delivered commit is reachable from your default branch, reading refs only, and closes the item as approved. **Done** closes it by hand (say, after a squash merge). Either way the usual after-merge steps follow: the Onboarding is recorded (and the clone fetches your default branch again), waiting Orders go on, and the Retro starts. **Reject** (with a comment) deletes the branch from your folder and acts on the comment as it does on GitHub. A repo lesson's branch has no Inbox item: merge it, or delete it, when you like.
- **`local tests` instead of CI.** A Local repo has no GitHub CI, so its merge Gate has one Check, `local tests`: the Run Recipe's `## Test` command (read from the default branch, the same way the finish check reads it; see "Finish check"), run on the Integration Branch. The agent runner runs it in a sandbox of the same image the agent Runs use: `FACTORY_SANDBOX_IMAGE`, one image for every Run (unset, Sandcastle's `sandcastle:<clone folder name>`). The factory doesn't choose a Target Repo's own image (built from its `.sandcastle/Dockerfile`) per repo yet, so the local tests use the repo's own image only once the factory supports per-repo images. It runs on a throwaway branch `factory/order-<id>/local-tests-<random>` cut from the Integration Branch and removed after, under the Test section's time limit. No agent is started, so there is no Cost, and the sandbox gets no credentials: not the factory's, and no dev or production values from the Run Recipe's Required secrets (ADR-0007). The merge Gate item opens as soon as the branch is delivered, showing `local tests` as pending; when the tests end, the same item (in the UI and in Slack) and the Order's page show passed or failed, with why it failed and the last 4,000 characters of the output, and the conversation says so. **Done waits for the tests to pass**: while they run, after they fail (or run past their time limit), or when the Run Recipe has no Test section (shown as failed, saying so), Done is refused with the reason, as a failed Check keeps a GitHub PR from merging. You can still merge the branch yourself; the factory notices as usual. Every new commit on the Integration Branch (main moved, or the Order came back from Building) runs the tests again, and only the latest run counts. Tests still running when the factory restarts run again. With canned agents, the tests pass half a second after they start.

### Onboarding

An Order on a repo that isn't onboarded yet waits in the Onboarding phase. A repo counts as onboarded when either:

- its Brain page (`repos/<owner>/<name>.md`) has an `## Onboarding` section, which the Foreman writes when an Onboarding is approved, or
- its default branch already has all four Onboarding files (a repo onboarded by hand): `docs/agents/issue-tracker.md` (the skills config), `.sandcastle/Dockerfile` (the sandbox image definition), `docs/agents/agent-map.md` and `docs/agents/run-recipe.md` (the Run Recipe: Boot, Seed, Health check, Required secrets and Test).

Otherwise one `devops` Run starts with `/mattpocock-skills:setup-matt-pocock-skills`, with the answers given up front (GitHub Issues, or local Markdown for a Local repo; default triage labels; single-context docs). It also writes the other three files and commits them. The Foreman pushes the Run's branch from the factory's clone (agents never push) and opens one pull request into the default branch. The pull request waits in the Inbox as an Onboarding item on both Surfaces. Approve merges it, records the Onboarding on the repo's Brain page (with links to the files in the repo, not copies), and sends every Order waiting on that repo on to grilling. If GitHub won't merge the pull request, the item stays open and the reason is shown. Reject (with a comment) closes the pull request and starts a fresh Onboarding Run with the comment. If the Run finds nothing to change, the item asks you to confirm the repo as it is, with no pull request. Other Orders on the same repo wait for the Onboarding already in progress. If its Order is abandoned, the oldest waiting Order takes it over. A failed Onboarding Run is not retried: the next new Order on the repo starts a fresh one.

**The skills plugin in the sandbox.** Every Run's prompt is a `/mattpocock-skills:<skill>` slash command, so Claude Code in the sandbox must load the plugin. The image installs it at build time for the `agent` user (`claude plugin marketplace add mattpocock/skills && claude plugin install mattpocock-skills@mattpocock`). The factory's own image definition is `packages/agent-runner-sandcastle/sandbox/Dockerfile`. It is the same template Onboarding gives each Target Repo as `.sandcastle/Dockerfile`, which a test keeps in step with `SANDBOX_DOCKERFILE`. Before a repo has its own image, build the factory's image and point `FACTORY_SANDBOX_IMAGE` at it:

```sh
make image
```

That runs `docker build` with the same UID/GID build args that `sandcastle docker build-image` passes. The Sandcastle command itself only works from a folder with a `.sandcastle/` directory, and the factory's repo has none. Rebuild after updating the factory: the image strips setuid bits and runs tini as PID 1 (see "Sandbox hardening").

Without `FACTORY_SANDBOX_IMAGE`, Sandcastle uses `sandcastle:<repo-dir-name>`. Build that image from the repo's own `.sandcastle/Dockerfile` in its clone (`npx sandcastle docker build-image` in `FACTORY_REPOS_DIR/<owner>/<name>`). Don't run `sandcastle init` in a clone, and ignore its advice to set `GH_TOKEN` in `.sandcastle/.env`: the runner refuses every Run while that file exists (see "Real agent runner"). If Claude Code's init line shows the plugin missing, a skill Run fails straight away with a reason that says to rebuild the image. The image also carries the npm supply-chain guards; an image built before them doesn't, so rebuild it (see "Supply-chain guards").

The repo host pushes with your host git credentials and uses your `gh` auth. With the canned runner (the default), the repo host is in memory and every repo counts as onboarded. List repos in `FACTORY_FAKE_NEW_REPOS` (comma-separated `owner/name` or `local/…` names) to see Onboarding with fakes. The canned Onboarding Run finishes with one commit, which adds a Run Recipe. A Local repo's Onboarding is a Delivered branch instead of a pull request (see "Local repos"); with fakes it is delivered in memory, nothing is pushed into the folder, and a new Local repo keeps a Run Recipe on main so its Order can be verified after Done.

### Repos that don't exist yet

You can start an Order on a GitHub `owner/name` that doesn't exist yet (typed directly, or resolved from a local path), and the factory creates it. Before anything else happens, the Foreman checks the repo through the repo host (`gh api repos/<owner>/<name>`):

- **It exists:** the Order starts exactly as before.
- **It doesn't:** the factory asks first, because a typo would otherwise make a stray repo. The Order waits in Intake on a `CreateRepo` Inbox item, in the UI and in the Order's Slack thread: "kobikis/demo-factory doesn't exist on GitHub. Create it as a private repo?" No Run starts until you choose.
  - **Create** makes the repo private, with a README (so it has a first commit and a `main` default branch to clone) and the Order's request as its description (`gh repo create <owner>/<name> --private --add-readme --description …`; if your account names new branches otherwise, the first branch is renamed to `main`). The Order then goes on to Onboarding as usual. If GitHub refuses, the item stays open with the reason, so you can try again or cancel.
  - **Cancel** abandons the Order, and its conversation says why.
- **It doesn't, and can't be made:** the Order is refused at the start with a reason, and no item opens, when the name isn't a valid GitHub repo name (owner: letters, digits and single hyphens, up to 39; name: letters, digits, `.`, `_` and `-`, up to 100, not `.` or `..`) or when the owner is an account or organisation your `gh` login can't create repos in. Your login may create repos in its own account, in an organisation it administers, and in one that lets members create private repos.

The check is skipped for Local repos (`local/…`). Only the Foreman creates repos, through the repo host; agents still can't create, push to or merge into repos. An open `CreateRepo` item survives a restart. With fakes, every repo exists unless `FACTORY_FAKE_MISSING_REPOS` lists it (comma-separated `owner/name`, or `owner/prefix*` for every repo starting so); the e2e tests use `kobikis/missing-e2e-*`.

### Finish check

An Implementer can't declare its Ticket done while the Target Repo's tests fail, so fewer broken branches reach the Reviewers. The idea comes from thruwire/foreman's stop-hook completion check (MIT); no code was taken.

**The Test section.** The Run Recipe (`docs/agents/run-recipe.md`) names the command that runs the repo's tests under `## Test`: the section's first code block (or its first inline code, or its first line), plus an optional `Time limit: <n> minutes` line. The default limit is 10 minutes and the most is 15, so the tests finish before the 20-minute stall. Onboarding writes this section for new repos that have tests. For a repo onboarded before, add it yourself, or let the Retro propose it (see "A repo with no tests yet" below):

````md
## Test

```sh
npm ci && npm test
```

Time limit: 12 minutes
````

The Foreman reads the section from the Target Repo's default branch for every Implementer Run (each later pass after review findings too) and passes it as `RunRequest.finishCheck`. A Ticket's own branch can't change or switch off its check. Reviewer, Verifier, PM and Onboarding Runs are never checked. A repo whose Run Recipe has no Test section (or one that says None) skips the check: the Order page's Runs tab and a Ticket comment say so.

**A repo with no tests yet.** Onboarding leaves the Test section out when the repo has no tests. The Foreman reads the Run Recipe on the Onboarding branch itself (or on the default branch, when the Run changed nothing), and if it has no runnable Test section (none, or one that says None), the Onboarding item (and its pull request or Delivered branch) tells you: "No tests yet, so there's no Test section; the factory will propose one once there are tests." The Onboarding Run is asked to end with a `<no-tests/>` mark in that case, but the mark is only a hint, used when the Run Recipe can't be read. Once an Order's work adds a test command, the Retro proposes the section (see "Retro"). When you approve that proposal and merge its pull request, later Implementer Runs on the repo get a real finish check.

**The hook.** The sandbox image (`packages/agent-runner-sandcastle/sandbox/Dockerfile`, and the Onboarding template kept identical to it) installs a Claude Code Stop hook as root: the script at `/opt/factory/finish-check.mjs` and its entry in Claude Code's managed settings, `/etc/claude-code/managed-settings.json`. Hooks in managed settings can't be turned off by a repo's own `.claude/settings.json` (not even with `disableAllHooks`), which user-level settings could be, and the agent user can't edit root's files. The runner passes the test command in Claude Code's environment (`FACTORY_FINISH_CHECK_COMMAND`, `FACTORY_FINISH_CHECK_TIMEOUT_SECONDS`) and runs Claude Code with `--include-hook-events`. When the agent ends its turn with `<promise>COMPLETE</promise>`, the hook runs the tests in the repo:

- Passing tests let the turn end normally.
- Failing tests block the stop and hand the agent the last 4,000 characters of the output, so it keeps working. A test command past its time limit counts as failing, and the agent is told so.
- At most 2 such continuations per turn. The hook counts them, starting again whenever Claude Code's `stop_hook_active` is false, and never blocks a continuation it can't count, so it can't loop. If the tests still fail after that, the turn ends and the runner fails the Run with "Tests still failing after 2 continuations" and the output's tail. That is a failed attempt, retried like any other (3 attempts, then a Failed Ticket in the Inbox).

The hook runs entirely inside the sandbox. It needs no access to the host, the UI server or the network beyond the Run's own, sees only the Run's dev secrets, never commits, and keeps its count in a temp folder outside the repo.

**Recording.** Each check (passed, failed with the output's tail, or skipped) is Run activity (`RunProgressed` with a `finishCheck` activity) and the Run's latest `RunView.finishCheck`, shown in the Order page's Runs tab. The turn's last check is commented on the Ticket and included in its Reviewers' prompt.

**Rebuild the sandbox image** after updating the factory, or Runs have no finish check (the runner then sees no reports and the Run finishes unchecked): rebuild the factory's image as in "Onboarding", and each Target Repo's `.sandcastle/Dockerfile` needs the finish-check lines from `SANDBOX_DOCKERFILE` (they need BuildKit's Dockerfile heredocs, hence `# syntax=docker/dockerfile:1` on its first line). The opt-in contract test runs the hook in a built image, with Docker but no tokens:

```sh
SF_FINISH_CHECK_IMAGE=software-factory-sandbox \
  npx vitest run packages/agent-runner-sandcastle/src/finish-check.contract.test.ts
```

### Retro

After the merge Gate merges an Order, a read-only `retro` Run (`/mattpocock-skills:retro`, on the PM's model) reviews the Order from its record and its Dossier. It proposes lessons in `<brain-proposal>` blocks, which wait in the Inbox as Brain change items on both Surfaces. Its final message is the retro, appended to the Dossier with the Order's Tickets, decisions, Run outcomes, Verifying rounds and Cost. Then the Dossier closes, the Order's passing Holdout Scenarios join its Target Repo's Holdout Suite, and the Order closes. A lesson about the factory goes to the Brain's `lessons/` when you approve it. A lesson about the Target Repo (`"scope": "repo"`) goes to the repo instead: approving it commits it to the repo's `CLAUDE.md` or `AGENTS.md` (or the markdown file it names) on a branch of its own and opens a pull request for you to merge (on a Local repo, a Delivered branch `factory/lesson-<id>`; see "Local repos").

**A Test section for the Run Recipe.** If the Run Recipe on the default branch has no Test section when the Retro starts, the Retro Run's prompt asks it for the test command the merged code now has (a `test` script in `package.json`, `pytest`, a Makefile `test` target, …), in a `<test-command>` block. The agent names the command; the Foreman doesn't guess. If the agent names one and the Run Recipe still has no Test section, a Brain change item proposes the Run Recipe change "Add a Test section to the Run Recipe", which adds `## Test` with the command in a `sh` code block (or replaces a Test section that says None). Nothing is proposed when the Run Recipe already has a Test section, or when the agent names no command. Nothing changes the Run Recipe until you approve. Approving delivers it the way every Retro repo change is delivered: on GitHub, a pull request against `docs/agents/run-recipe.md`; on a Local repo, a Delivered branch that you merge. Once it's merged, the finish check runs the command (see "Finish check"). The block is taken out of the retro kept in the Dossier.

### Supervisor

While a Ticket's Implementer, Reviewer or Verifier Run is working, the Supervisor (packages/foreman/src/supervisor.ts) assesses it at most once every 3 minutes. Waiting, finished, failed and PM Runs are never assessed. Each assessment sends the `supervisor` model (`claude-haiku-5-5` by default) one bounded observation of the Run:

- the Ticket and the Run's Role, attempt and time so far;
- its recent activity, output tail and latest test output;
- its latest finish check;
- its branch's diff and changed files;
- the Target Repo's `CLAUDE.md`/`AGENTS.md`, as evidence only;
- earlier assessments.

A Verifier's observation has only tool names, never output. Holdout Scenario text, the Run's secrets and the Brain's holdout pages are scrubbed out, and the model has no tools.

**Budget.** The observation aims for 16 KB and never exceeds 32 KB. When it is too big, the Foreman trims it deterministically in this order:

1. the oldest history;
2. the middle of long transcripts, keeping their start and end;
3. optional fields.

Everything left out is listed in the observation, and the model is told that missing evidence means "unknown". If the essentials alone don't fit, the assessment is skipped and nothing is sent.

**Scoring and policy.** The model answers five probabilities: `meaningful_progress`, `worker_stuck`, `work_off_track`, `instructions_drift` and `needs_human`. Code alone decides what to do (packages/foreman/src/supervisor-policy.ts), safety first:

1. `needs_human` over its threshold holds the Run and asks the Owner a Question in the Inbox. Answering it resumes the same session.
2. The first time stuck, off-track or drift is over its threshold, the Supervisor steers the Run. It ends the agent's turn and resumes the same Claude Code session with guidance written by code. This is not an attempt.
3. If a check is still over its threshold once the grace period after the steer (5 minutes) has passed, the Supervisor stops the Run. That is a failed attempt, retried like any other.
4. Otherwise the Run continues.

Each Run is steered at most once and asked about at most once. Thresholds default to 0.80. The 20-minute stall rule still applies. A malformed or refused answer is an error; after 3 in a row the Supervisor stops assessing that Run and says so, and leaves the Run alone.

**Visibility.** Each assessment (`SupervisorAssessed`) and each steer, stop or Question (`SupervisorIntervened`) goes in the event log. The Order page's Runs tab shows the latest scores and each intervention with its reason. Steers and stops are posted in the Order's conversation, so Slack threads get them too. The Supervisor's Cost counts under the `supervisor` Role (`OrderView.cost.byRole`), toward the Order cap and the monthly ceiling, but not toward a Ticket's or a Run's budget. Supervisor state is saved in the checkpoint and its timers start again after a restart.

**Model.** With real agents (`FACTORY_AGENT_RUNNER=sandcastle`), the model runs through the Claude Agent SDK (packages/supervisor-agent-sdk) on the factory's subscription token, `CLAUDE_CODE_OAUTH_TOKEN`, the same token the runner uses. It runs one turn, with no tools, no MCP servers, no settings or CLAUDE.md files, no saved session, and its own empty folder under `FACTORY_DATA_DIR/supervisor`. The SDK was chosen over `claude -p` because it is already the factory's pinned way to run Claude outside a sandbox, needs no `claude` CLI on the host, and reports each call's tokens and Cost. With canned agents, a canned Supervisor scores the first Implementer Run of each Order as off track once, so the demo shows one steer. No default test calls a model. The opt-in contract test spends a few cents:

```sh
SF_SUPERVISOR_CONTRACT=1 CLAUDE_CODE_OAUTH_TOKEN=… \
  npx vitest run packages/supervisor-agent-sdk/src/agent-sdk-supervisor.contract.test.ts
```

**Settings.** On `/settings`, under Supervisor: on/off, each threshold, and the grace period. The `supervisor` model is listed with the other models.

| Variable | Default | Meaning |
| --- | --- | --- |
| `FACTORY_SUPERVISOR` | `on` | `off` starts the factory with the Supervisor off |
| `FACTORY_MODEL_SUPERVISOR` | `claude-haiku-5-5` | The Supervisor's model |
| `FACTORY_SUPERVISOR_EVERY_SECONDS` | `180` (`0.4` with canned agents) | The shortest time between two assessments of one Run; `0` never assesses |

### Cost, caps and Settings

Every Run reports its Cost (tokens and Claude Code's API-equivalent dollar estimate). The Foreman rolls it up onto the Run, its Ticket (all of the Ticket's Runs), its Order (`OrderView.cost`: total and by Role, covering PM, Implementer, Reviewer and Verifier Runs), and the factory's totals for today, this month and all time, split between the factory and the Assistant (`foreman.costs()`; days and months are UTC). Each report emits `CostUpdated`, so the UI updates live. An Assistant Task's Cost counts in the Assistant's column only, and toward the monthly ceiling. Three limits act on the estimate:

- **Per-Run budget** (default $5). Every Run gets it as `RunRequest.budgetUsd`. When a Run's reported Cost reaches it, the Foreman stops the Run and fails it; for a Ticket Run that counts as a failed attempt, and the retry gets a fresh budget but waits like any new Run while the Order is on hold or new Runs are paused.
- **Order cap** (default $20, set per Order with `SetOrderCap` or on the Order page). When an Order's Cost reaches its cap, the Order goes on hold (`OrderView.hold`, `OrderHeld`) and an `OrderCap` Inbox item asks whether to go on. Continue raises the cap by another default cap and releases it (`OrderReleased`). Stop abandons the Order. Raising the cap above the spend also releases it. A hold is not the Paused phase: the Order keeps its phase, its working Runs finish, and the new Runs it would start are held until it is released.
- **Monthly ceiling** (default $300). When the month's Cost reaches it, no new Run starts anywhere (`costs().newRunsPaused`), and a `MonthlyCeiling` Inbox item asks whether to continue for the rest of the month. Stay paused keeps new Runs held until the month ends or the ceiling is raised. Runs already working finish.

Three more pauses act on time or on your word rather than spend (packages/foreman/src/pauses.ts):

- **Your pause** (`Settings.newRunsPaused`, set by the command menu's Pause new Runs through `UpdateSettings`). No new Run starts, whatever the Coding Hours, until you resume; Runs already working finish, and the Orders are told why. Resuming starts what waited. It is saved with your Settings, so it outlives a restart.

- **Plan limit.** When a Run fails with `planLimit` (Claude's plan hit its usage limit), every open Order goes on hold with `hold.reason` `PlanLimit` and `hold.until` the reset time, and a `PlanLimit` Inbox item (no Order of its own; in Slack it goes to the factory channel) shows the reset time and the agent's message. At the reset the holds lift, the item is withdrawn, and the Orders resume on their own. If the agent didn't say when the limit resets, the factory tries again after an hour. Resume now (approve) lifts the pause at once; Keep waiting (reject) only closes the item. The Run that hit the limit isn't a failed attempt: its Ticket goes back to Ready, and an interrupted PM or Onboarding step starts afresh after the reset (a cut-off grilling carries on from its transcript). An Order on hold at its cap stays held after the reset, since only the owner can lift that.
- **Coding Hours** (default weekdays 09:00–19:00 in the host's time zone). No new Run starts during them; Runs already working finish, and an answered Question still resumes its Run. What waited starts when they end. They are `Settings.codingHours` (days, start, end, time zone), edited on `/settings`. The Foreman on its own keeps none (`NO_CODING_HOURS`); the UI server starts with the default unless `FACTORY_CODING_HOURS` says otherwise.

The Settings screen (`/settings`, the `UpdateSettings` command, `SettingsChanged` event) edits the three limits, the Run limit, the open-Order limit per Target Repo, the model for each kind of Run, and Coding Hours. It is in sections (Limits and Cost, Models per Role, Coding Hours, Supervisor, and Appearance for the theme, which this browser keeps). It saves only the fields you changed, and a toast confirms each save. The defaults are `claude-opus-5-5` for PM and Verifier, `claude-sonnet-5-5` for Implementer and Reviewer, and `claude-haiku-5-5` for the Supervisor (see "Supervisor"). Every Ticket Role's Implementer Run uses the Implementer model, and so does the Onboarding Run. Onboarding Runs, like every other Run, wait while their Order is on hold or new Runs are paused. Settings you change are saved with the checkpoint and outlive a restart (see "Restarts"); the env file gives the values you haven't changed:

| Variable | Default | Meaning |
| --- | --- | --- |
| `FACTORY_RUN_BUDGET_USD` | `5` | Per-Run budget, in estimated dollars |
| `FACTORY_ORDER_CAP_USD` | `20` | The cap each new Order starts with |
| `FACTORY_MONTHLY_CEILING_USD` | `300` | Monthly ceiling |
| `FACTORY_MAX_CONCURRENT_RUNS` | `3` | Run limit: Ticket Runs working at once |
| `FACTORY_MAX_OPEN_ORDERS_PER_REPO` | `2` | Open Orders one Target Repo may have; a further Order waits in Intake until one merges |
| `FACTORY_MODEL_PM`, `_IMPLEMENTER`, `_REVIEWER`, `_VERIFIER`, `_SUPERVISOR` | see above | Model per Role |
| `FACTORY_CODING_HOURS` | `mon-fri 09:00-19:00` | Coding Hours in the host's time zone, e.g. `mon,wed,fri 10:00-16:00`, or `off`. The end-to-end tests set `off`. |

### Secrets per Run

Production credentials never enter a sandbox by default (ADR-0007). A Target Repo's Run Recipe (`docs/agents/run-recipe.md`) lists the environment variables its app needs under `## Required secrets`, one per bullet or table row, starting with the variable's name. The values live in the host's secret store, never in the repo or an image:

- **Dev and test values.** Every Implementer Run (each later pass after review findings too) and the Verifier Run get the dev value of each Required secret in its agent's environment, read fresh from the store for that Run. If the store has none for a variable, the Run starts without it and the Order's conversation says which. PM, Onboarding and read-only Reviewer Runs get none.
- **Real credentials.** Only a devops Run may ask for production values, by ending a turn with a `<credentials>` block naming them. Each request opens a "Real credentials" item in the Inbox. Approving reads the production values and gives them to the Run's next turn only; it must ask again for any later turn. Denying (Deny, with an optional reason the Run is told, in the UI and in Slack) stops and fails the Run. A request from any other Role or from a Reviewer, or for a variable the Run Recipe doesn't declare, fails the Run without asking, and its Ticket goes to the owner without a retry. Approvals are never remembered.

Only secret names appear in events, the Inbox, the conversation, the tracker and the Brain. The Sandcastle runner never puts a value on a command line, where `ps` or `docker inspect` would show it: for each turn it writes the values (and the credential gateway's placeholder key, or with `FACTORY_SANDBOX_EGRESS=open` the real `CLAUDE_CODE_OAUTH_TOKEN`) to a mode-600 file in a new private temp folder, mounts that folder read-only into the sandbox, and the agent's command sources it before starting Claude Code. The folder is deleted when the turn ends, failed or not, so no production credential stays on disk after its turn.

Set `FACTORY_SECRET_STORE=keychain` to read them from the macOS Keychain. Without it the store is empty, so Runs get no secrets. Each secret is a generic password whose service is `software-factory:<tier>:<owner>/<name>` (tier `dev` or `production`) and whose account is the variable's name. Add one with (`-w` last, so `security` prompts for the value instead of taking it on the command line):

```sh
security add-generic-password -s 'software-factory:dev:octo/app' -a DATABASE_URL -w
security add-generic-password -s 'software-factory:production:octo/app' -a STRIPE_API_KEY -w
```

An item added another way (e.g. in Keychain Access) may make macOS ask whether `security` may read it, and the factory waits for that answer. The default tests use a fake `security`. To run the store's contract against the real CLI (it creates and deletes a throwaway keychain file and never reads yours): `SF_KEYCHAIN_CONTRACT=1 npx vitest run packages/secret-store-keychain`.

### Sandbox hardening

Assume a prompt injection succeeds: the sandbox is what bounds a manipulated agent. So every container the Sandcastle runner starts (Implementer, Reviewer, Verifier, PM, Onboarding and Retro Runs, and the merge Gate's `local tests`) runs with least privilege. The code is `packages/agent-runner-sandcastle/src/sandbox-hardening.ts`.

- **No capabilities.** `--cap-drop ALL`, with none added back. The agent runs as a non-root user, which has no capabilities anyway, and nothing a Run starts needs one (Playwright starts Chromium without its setuid sandbox). Sandcastle 0.18.0 has no `--cap-add`, so adding one back would need an upstream change, plus a comment saying which Run needs it and why.
- **No new privileges.** Sandcastle 0.18.0's Docker provider takes no extra `docker run` flags, so it can't pass `--security-opt no-new-privileges`. Instead the runner starts every command it runs in a sandbox (the agent's `claude`, and the `local tests` command) under util-linux's `setpriv --no-new-privs`. That sets the kernel's no_new_privs flag for the process and everything it starts, so no setuid binary or file capability can raise its privileges. Unlike the Docker flag, it doesn't cover the container's PID 1 or Sandcastle's own setup commands (git setup, copying a session in), which run fixed commands, not the agent's. A `securityOpt` option for Sandcastle's `docker()` would let the runner pass the flag itself; that is an upstream change, not made here.
- **An init.** Sandcastle can't pass `--init` either, so the image runs tini as PID 1 (`ENTRYPOINT ["/usr/bin/tini", "--", "sleep", "infinity"]`). Like `--init`, it reaps the agent's orphaned processes.
- **Limits.** `--pids-limit`, `--memory` (with `--memory-swap` set to the same, so there's no swap on top) and `--cpus`, from `FACTORY_SANDBOX_PIDS_LIMIT`, `FACTORY_SANDBOX_MEMORY` and `FACTORY_SANDBOX_CPUS` (see "Real agent runner"). An invalid value stops the real runner from starting, so no sandbox runs without its limit. Docker refuses `--cpus` above what the machine (Docker Desktop's VM) has. A Run that goes over its memory is killed, which fails the Run.
- **Non-root.** The agent runs as the factory's own uid:gid (`--user`), which `make image` bakes into the image's `agent` user. If the factory runs as root, every sandbox is refused.
- **No setuid binaries.** The image strips every setuid and setgid bit after its last root install (`find / -xdev -perm /6000 -type f -exec chmod a-s {} +`), and the build fails if any is left. No Run needs one: agents never use su, sudo or newgrp.
- **Mounts.** A sandbox mounts only its worktree and its clone's git folder (Sandcastle's), a Verifier's evidence folder, and a turn's read-only secrets folder. Before a sandbox starts, the runner checks each of these host paths, as given and with symlinks resolved. It refuses the Run, without a retry, if one is the owner's home folder or a folder above it, or is, holds or sits inside any of these: `~/.ssh`, `~/.aws`, `~/.config/gcloud`, `~/.azure`, `~/.kube`, `~/.docker`, `~/.gnupg`, `~/.config/gh`, `~/.netrc`, `~/.git-credentials`, `~/.npmrc`, `~/.config/software-factory`, `~/.claude`, `~/.claude.json`, `~/Library/Keychains`, and the Docker socket (`/var/run/docker.sock`, `/run/docker.sock`). Other folders inside the home folder are fine, since `FACTORY_REPOS_DIR` and `FACTORY_EVIDENCE_DIR` are there by default.

**Rebuild the image** with `make image` after updating the factory. Each Target Repo's `.sandcastle/Dockerfile` needs the "Sandbox hardening" block from `SANDBOX_DOCKERFILE` and its new `ENTRYPOINT` line. An older image still runs, since `setpriv` comes with util-linux in every Debian image, but it keeps its setuid binaries and has no init.

**Check that a real Run still works.** The default tests check the flags and mounts the runner passes, without Docker. To check the hardening against real Docker and Claude Code, rebuild the image and run the opt-in Sandcastle contract test (see "Real agent runner"). It spends two short Opus turns and needs a throwaway repo:

```sh
make image
CLAUDE_CODE_OAUTH_TOKEN=… SF_SANDCASTLE_CONTRACT_REPO=<you>/sf-runner-test FACTORY_SANDBOX_IMAGE=software-factory-sandbox \
  npx vitest run packages/agent-runner-sandcastle/src/sandcastle.contract.test.ts
```

The real Verifier's end-to-end test (`SF_VERIFIER_E2E=1`, see "Real agent runner") also checks that Chromium works under the limits.

### Sandbox network

A sandbox can reach only what a Run needs, and never holds the factory's tokens (ADR-0012, amending ADR-0007). The code is `packages/agent-runner-sandcastle/src/credential-gateway.ts` and `sandbox-network.ts`.

- **Network.** Every sandbox (agent turns and the merge Gate's `local tests`) joins the Docker network `sf-sandbox`, made with `--internal`, so it has no route out. Its only way out is the credential gateway, which runs inside the factory's process on `127.0.0.1`. Docker Desktop can't route from an internal network to the Mac, so a small relay container, `sf-sandbox-gateway`, sits on `sf-sandbox` (as `sf-gateway`) and on its own network `sf-sandbox-egress`, and passes TCP to the gateway. It runs `node -e` in the sandbox image (or `node:22-bookworm` without `FACTORY_SANDBOX_IMAGE`), with no capabilities, no_new_privs, a read-only root and small limits, and holds nothing secret. The factory makes the networks and starts the relay itself before the first sandbox of each run of the factory; don't remove them while it runs. A network called `sf-sandbox` that isn't internal is refused: remove it (`docker network rm sf-sandbox`) and the factory makes it again.
- **Credentials.** The factory's Claude token (`CLAUDE_CODE_OAUTH_TOKEN`) and GitHub token (`GH_TOKEN`, else `GITHUB_TOKEN`, if the env file has one) go to the gateway only. A sandbox gets placeholders instead: a random key made at each start of the factory, as Claude Code's `CLAUDE_CODE_OAUTH_TOKEN`, as `FACTORY_GATEWAY_TOKEN`, and in git's `http.extraHeader` for the gateway. The gateway checks the key, drops whatever credentials the sandbox sent, and adds the real one. The key reaches only an agent's secrets file (see "Secrets per Run"), never `docker run` or a command line.
- **Base-URL redirection, not TLS interception.** Each tool is pointed at a route on the gateway, in plain HTTP inside the internal network, and the gateway goes on over HTTPS:

  | Tool | Pointed at the gateway by | Route | Goes to | What's allowed |
  | --- | --- | --- | --- | --- |
  | Claude Code | `ANTHROPIC_BASE_URL=http://sf-gateway:8080/anthropic` | `/anthropic` | `api.anthropic.com` | Anything, with the Claude token added; refused without the key |
  | git | `url.http://sf-gateway:8080/github/.insteadOf` for `https://github.com/`, `git@github.com:` and `ssh://git@github.com/` (through `GIT_CONFIG_*`) | `/github` | `github.com` | Fetches and reads only, never a push; with the GitHub token when the request carries the key, else anonymous |
  | GitHub's API | `$FACTORY_GITHUB_API_URL` (e.g. `curl -H "Authorization: Bearer $FACTORY_GATEWAY_TOKEN" "$FACTORY_GITHUB_API_URL/repos/o/r"`) | `/github-api` | `api.github.com` | GETs and GraphQL queries, never a write or mutation; token as for git |
  | npm, pnpm, Yarn | `npm_config_registry` and `YARN_NPM_REGISTRY_SERVER` (`/npm/`); npm swaps `registry.npmjs.org` in lockfiles and tarball URLs for it | `/npm` | `registry.npmjs.org` | Reads only, never a publish; no credential |
  | The Brain's MCP server | `--mcp-config` | `/brain-mcp` | the factory's own `/api/mcp` (`FACTORY_BRAIN_MCP_URL`, default `http://127.0.0.1:<FACTORY_PORT>/api/mcp`) | That one endpoint, with the sandbox's MCP token |
  | Anything else (pip, curl, Playwright, …) | `HTTPS_PROXY`, `HTTP_PROXY` (and lower case), with `NO_PROXY=sf-gateway,localhost,127.0.0.1,::1` | CONNECT tunnel | an allowlisted host, port 443 | Only hosts on the allowlist that have no route; nothing added |

  Claude Code also gets `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` (no auto-updates, telemetry or error reports, whose hosts aren't allowed). **`gh` doesn't work in a sandbox**: it can't be pointed at a plain-HTTP address (`GH_HOST` means an HTTPS GitHub Enterprise host), so it would need TLS interception. It had no credentials in a sandbox before either; use git and `$FACTORY_GITHUB_API_URL`.
- **Allowlist.** `FACTORY_SANDBOX_EGRESS_ALLOW` replaces the default list: `api.anthropic.com`, `github.com`, `api.github.com`, `codeload.github.com`, `objects.githubusercontent.com`, `registry.npmjs.org`, `registry.yarnpkg.com`, `pypi.org`, `files.pythonhosted.org`. Entries are host names or `*.` wildcards (`*.example.com` covers its subdomains, not `example.com`), separated by commas or spaces. Taking a routed host off the list turns its route off (without `api.anthropic.com`, no agent can run). **To add a host** a Run Recipe needs (another registry, a CDN its install downloads from), set the whole list with it added, e.g. `FACTORY_SANDBOX_EGRESS_ALLOW=api.anthropic.com github.com api.github.com codeload.github.com objects.githubusercontent.com registry.npmjs.org registry.yarnpkg.com pypi.org files.pythonhosted.org crates.io static.crates.io`, and restart the factory. A Run can send data to any host on the list, so add only hosts it reads from, not ones it could upload to. Tunnelled hosts get only port 443.
- **Refusals.** Everything else is refused: a host off the list, a push or other write through a route, plain-HTTP proxying, a route without the key that needs it. The refusal is logged as `[sandbox gateway] refused <host>: <reason>`, by host name only, never by URL path, header or body.
- **Run Recipe secrets.** A Run Recipe's Required secrets are for the Target Repo's own app and services (a database URL, a dev API key), not for hosts the gateway knows, so they still reach the agent in its secrets file, as before (ADR-0007). A Run is refused, without a retry, if a secret's name is one the factory sets for the routing (`ANTHROPIC_BASE_URL`, `CLAUDE_CODE_OAUTH_TOKEN`, `HTTPS_PROXY`, `GIT_CONFIG_*`, `npm_config_registry`, …) or a secret's value is one of the factory's own tokens. A secret for a host off the allowlist reaches the agent but is no use until that host is added.
- **Fails closed.** Before every sandbox starts, the runner checks that the gateway listens and the networks and relay are there, starting them if not. If it can't (Docker down, the port taken, an `sf-sandbox` that isn't internal), nothing starts: the Run reports `RunFailed` with `gatewayDown`, shows as "Sandbox failed to start" without using up an attempt, and a "Sandbox gateway down" Inbox item says why. Fix it, then **Retry** starts the Run again (the same attempt, or the Reviewer alone, or the Order's step); **Stop** fails it as a failed attempt would, so a Ticket goes to the owner as a Failed Ticket. Nothing retries by itself. The merge Gate's `local tests` Check fails with the same reason.
- **Escape hatch.** `FACTORY_SANDBOX_EGRESS=open` keeps the old behaviour: Docker's default network, the real Claude token in the agent's secrets file and the Brain at `host.docker.internal`. The factory logs a warning at start, and Settings → Sandboxes says "Sandbox network: open". Any other value than `locked` (the default) or `open`, or an allowlist entry that isn't a host name, stops the real runner from starting.

The default tests check the gateway against fake upstreams and the flags, env and mounts the runner passes (with planted tokens that must never appear), without Docker. The opt-in contract test, which needs Docker and the sandbox image and spends one Haiku turn, shows a real sandbox reaching Anthropic and GitHub through the gateway, and not `example.com`:

```sh
make image
SF_SANDBOX_NETWORK_CONTRACT=1 FACTORY_SANDBOX_IMAGE=software-factory-sandbox CLAUDE_CODE_OAUTH_TOKEN=… \
  npx vitest run packages/agent-runner-sandcastle/src/sandbox-network.contract.test.ts
```

### Connections

**Settings → Connections** (`/settings/connections`, linked from the Settings page) shows one card per connection the factory has, with its state, live: **Slack**, **Google for the Assistant** (its read-only Gmail, Calendar and Drive) and **the Assistant's model** (canned, or Claude on the Agent SDK with credentials of its own). Each card says its state in words: Connected, Not connected, Needs attention (with what's wrong), or Set in the env file. It also lists non-secret details: the Slack workspace, bot and channel; the Google account and its permissions; the Assistant's runtime, on Claude its model and Task budget ("Model: Sonnet 5.5 · up to $1 a Task"), which kind of credentials it has and when its token was last checked. Slack connects from its card (see "Slack"), and Google for the Assistant and the Assistant's model from theirs (below).

- **Where values come from.** The env file wins. If it sets any of a connection's variables (the three `SLACK_*` values; `ASSISTANT_GOOGLE_CLIENT_ID`, `_CLIENT_SECRET`, `_REFRESH_TOKEN` or `ASSISTANT_CONNECTORS`; `ASSISTANT_RUNTIME`, `ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN` or `ASSISTANT_ANTHROPIC_API_KEY`), the whole connection comes from there. Its card says "Set in the env file", names the variables (never their values), and its controls are off: disabled, and they look it (muted, with the not-allowed cursor; the shared disabled style of `Button`, `Input` and `SegmentedControl`). The Assistant's model and Task budget (`ASSISTANT_MODEL`, `ASSISTANT_TASK_BUDGET_USD`) go field by field instead: see the model card below. If only some of the values a connection needs are set, the card says which are missing. Otherwise the connection's values come from the Keychain. The fake Slack (`FACTORY_FAKE_SLACK=1`) and the demo connectors (`ASSISTANT_CONNECTORS=demo`) count as set in the env file.
- **Connection secrets** are generic passwords in the login Keychain, under the service `software-factory:connection:<name>` and the account `software-factory`. The names are `slack-bot`, `slack-app`, `slack-channel`, `google-assistant-client-id`, `google-assistant-client-secret`, `google-assistant-refresh`, `google-assistant-grant` (not secret: the grant's account, scopes and time, as one line of JSON), `google-assistant-testing`, `assistant-runtime`, `assistant-claude-token`, `assistant-model-id` and `assistant-task-budget` (the last two not secret) (packages/secret-store-keychain, `KeychainConnectionSecrets`). The Assistant's Console API key (`ASSISTANT_ANTHROPIC_API_KEY`) is the env file's alone: the page never stores one. A value is one line of printable text. Writes never put it on a command line, where `ps` would show it: the factory runs `security -i` and sends it the command on stdin, with the value as hex, then reads it back to check the Keychain kept it. `FACTORY_CONNECTION_SECRETS` chooses the store: `keychain` (the default on macOS) or `memory` (forgotten at restart; the default elsewhere, and the end-to-end tests use it). On macOS any other value refuses to start, rather than lose what you save at the next restart. While secrets are in memory, the Connections page says the values saved there won't survive a restart.
- **At start** (`startFactory` in `apps/web/src/server/start-connections.ts`) the server works out each connection's values first and hands them on, and only then builds the Foreman, whose Assistant process starts at once: so the Assistant's first process already has its Keychain values (they join the `ASSISTANT_*` variables it gets; nothing else does). It waits for the Assistant to say what it reads and which runtime it runs, attaches the Slack Surface with Slack's values, and tells the Foreman each connection's state through `foreman.setConnectionState`, which carries no secret. That is a server-only Foreman method, not a command, so no Surface can set a connection's state (`/api/commands` answers "Unknown command."). The Foreman keeps it (`foreman.connections()`, in the `/api/events` snapshot) and refuses details it doesn't know and anything shaped like a token. Connection state isn't in the checkpoint: the server works it out again at each start.
- **The cards never claim more than the Assistant has.** The Google card follows what the running Assistant says: a grant kept in the Keychain while the Assistant says it isn't connected is **Needs attention** ("Reconnect to give it the grant again"), as is a token Google refused. The model card shows the runtime the running Assistant says it runs, and on Claude its model and Task budget (its process says so when it starts); if that isn't what is saved, the card needs attention.
- **History.** Every change is a `ConnectionChanged` event with a `reason`: `start` (worked out again as the factory started), `connected`, `disconnected`, `changed` (a new token or runtime, a saved client, or the factory finding the card changed), `checked` (a token check) or `refused` (the service refused it). Every connect, disconnect, token save, token removal and check from the page is recorded, even when the card looks the same; what the factory notices by itself (the Assistant's word on Google) is recorded only when it changes the card. The reason is a fixed word: no event holds a secret.
- **An outdated Slack app.** At start the server asks Slack whether the bot may list channels, whether its values come from the env file or the Keychain. An app installed before the factory's manifest gained `channels:read` and `groups:read` still runs, and its card says which scopes it lacks, with a **Reinstall the app** link; Slack's `settings` reply says so too.
- **The Assistant's model** card switches the Assistant's runtime between **Canned** (made-up answers, no cost) and **Claude** (the Agent SDK), and takes the Assistant's own Claude token: run `claude setup-token` and paste what it prints (a Console API key is refused here; set `ASSISTANT_ANTHROPIC_API_KEY` in the env file for one). Saving stores them as the `assistant-runtime` and `assistant-claude-token` connection secrets and restarts the Assistant's process, which starts again with them in its own env; Tasks in flight fail, as on any restart, and saving with nothing changed restarts nothing. Claude without a token is refused. **Check token** sends Claude one minimal request (the cheapest model, one token back: a fraction of a cent) with the pasted token, or the saved one, and says whether Claude took it; it never runs by itself, and checking restarts nothing. The card shows the runtime the running Assistant says it runs, whether a token is set, and when the token in use was last checked and with what result. That check is kept in `assistant-token-check.json` in `FACTORY_DATA_DIR` (when, and whether it worked: nothing of the token), so it outlives a restart; saving a new token or removing it forgets it, and a check of a pasted token counts once that token is saved. A token Claude refused makes the card Needs attention. **Remove token** deletes the token and the runtime, and the Assistant restarts canned. **With Claude selected**, the card also offers the Assistant's Claude **model** (**Sonnet 5.5**, the default; **Opus 5.5**, most capable but slower and the most expensive; **Haiku 5.5**, fastest and cheapest) and its **Task budget** in dollars (default 1, from 0.05 to 20, in whole cents; anything else is refused in the card and again at the route, which also refuses an unlisted model). They are saved as the `assistant-model-id` and `assistant-task-budget` connection secrets, the same way as the runtime, and reach the Assistant only as `ASSISTANT_MODEL` and `ASSISTANT_TASK_BUDGET_USD` in its env; a change restarts it, saving them as they are restarts nothing, and the details show what the restarted process says it runs, e.g. "Opus 5.5 · up to $2.50 a Task". The Assistant takes only a listed model and a budget in range from its env; anything else falls back to the default, and it logs which variable was wrong (never the value). Check token keeps using the cheapest model whatever is picked. The env file wins field by field: while it sets `ASSISTANT_MODEL` or `ASSISTANT_TASK_BUDGET_USD`, that field is read-only and names the variable, the route refuses it (409), and the rest of the card works as usual; an unknown model or a budget out of range there shows as the default with what's wrong. While the env file sets the rest of the card (below), the model and budget come from the env file or their defaults, never the Keychain, and the whole card is read-only. A Console API key set in the env file shows as the card's credentials ("Its own Console API key"); the page can't set or remove one. The token goes to the server in the request that saves or checks it (`PUT`/`DELETE /api/connections/assistant-model`, `POST /api/connections/assistant-model/check`), then only into the Keychain, the check's request to Claude and the Assistant's process env: never back to a browser, into an event, a log line, the checkpoint, the factory's own env or any other process. While the env file sets any of `ASSISTANT_RUNTIME`, `ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN` or `ASSISTANT_ANTHROPIC_API_KEY`, the card is read-only. The end-to-end tests set `FACTORY_FAKE_CLAUDE_CHECK=1`, so Check asks a fake Claude that refuses tokens with `refused` in them, and answers only a check on the cheapest model; no test reaches Claude. The tests that restart the Assistant run alone, after every other test (the `assistant-restarts` Playwright project).
- **Google for the Assistant** connects the Assistant to your Gmail, Calendar and Drive, read-only, with a Google client of your own, so the factory never handles a refresh token by hand. Its card walks you through the one-time setup, with links: create a Google Cloud project, enable the Gmail, Calendar and Drive APIs, set up the consent screen (External, with yourself as a test user) and create a **Desktop app** client. Paste its client ID and secret once (they become the `google-assistant-client-id` and `-client-secret` connection secrets; the secret is never shown again), and tick **My consent screen is in Testing** if it is, since Google ends a Testing app's grants after 7 days. **Connect Google** then sends you to Google's consent screen: an authorization-code flow with PKCE (S256), a fresh state and nonce, `access_type=offline` and `prompt=consent`, asking only for `gmail.readonly calendar.readonly drive.readonly openid email`, and coming back to the loopback callback `/api/connections/google/callback` (Desktop clients may use any loopback port, so connect from a browser on the factory's machine). The attempt (state, PKCE verifier, nonce) stays in the server's memory for 10 minutes; your browser holds only its id, in a Lax cookie scoped to `/api/connections/google`, and the callback spends it whatever happens. The callback is open without your login, because Google's cross-site redirect doesn't carry the Strict session cookie: it checks the attempt, the state (in constant time), redeems the code with the attempt's verifier, verifies the ID token (Google's signature, audience, issuer, expiry, nonce, a verified address), and checks the granted scopes. Anything beyond the three read-only scopes (with `openid` and `email`), or a missing one, is refused, says why on the card, and the grant is revoked with Google. Otherwise the factory keeps only the refresh token and the account address, hands the token to the Assistant's process alone and restarts it (ADR-0004); the access and ID tokens are dropped. This client shares nothing with the factory's own Google sign-in (see "Owner login"). Connected, the card shows the account, the read-only permissions and, in Testing, when Google ends the grant, with a warning. When Google refuses the Assistant's token (revoked at myaccount.google.com, expired after 7 days in Testing, or a deleted client), the Assistant notices at its next lookup or heartbeat and tells the factory in one word, `refused`; the card then says **Needs attention** with **Reconnect**, and the Assistant page says Google refused access. **Disconnect** revokes the grant at Google's revoke endpoint (the token in the request body, never a URL), deletes the stored token and the grant's facts (the client stays saved, so connecting again is one click), and restarts the Assistant without it. While the env file sets any of the Assistant's Google variables or `ASSISTANT_CONNECTORS`, the card is read-only and its routes answer 409. Routes: `PUT`/`DELETE /api/connections/google/client`, `POST /api/connections/google/start` (JSON only), `GET /api/connections/google/callback`, `DELETE /api/connections/google`. After any restart of the Assistant from the page, the factory asks it again what it reads, so the card and the Assistant page follow.
- **The fake Google** for the end-to-end tests (`FACTORY_FAKE_GOOGLE_ASSISTANT=1`, test-only; the server refuses to start with it alongside real agents or beyond loopback) extends the sign-in's fake: one Desktop app client of the owner's (`FAKE_ASSISTANT_CLIENT` in `apps/web/src/server/fake-google.ts`), a consent page at `/api/fake-google/authorize` on the other loopback name where a test picks the account, unticks scopes, adds a broader scope granted before, or cancels, the token endpoint, the revoke endpoint, and the read-only Gmail, Calendar and Drive APIs with an urgent mail and a meeting soon, under `/api/fake-google/assistant/…`. The Assistant's process reaches those on loopback through `ASSISTANT_GOOGLE_API_BASE`, which the factory passes to it only while the fake is on, and which the Assistant accepts only as plain http on 127.0.0.1, localhost or [::1]. `/api/fake-google/grants` (behind the owner's login) lists the grants without tokens and can revoke or expire them all. The tests run a factory of their own on it (`startOwnFactory`); no test reaches Google.
- **No secret leaks.** Tests plant secrets in the env and the Keychain, and a token saved and checked from the Assistant's model card, and check the events, the event log, the checkpoint, the Brain, the server's log lines, its replies and its own env hold none. Another connects, fails and disconnects Slack with planted tokens and checks the same, plus every answer the page gets back. A third saves a Google client, connects, is refused, reconnects and disconnects Google, and checks that no client secret, refresh, access or ID token the fake Google issued reaches the events, the event log, the checkpoint, a log line, an answer or the card; the refresh token reaches only the env the Assistant's process starts with.

Slack's `settings` reply lists each connection's state too (ADR-0005); connecting and disconnecting are UI-only. The connection secrets' contract runs against a throwaway keychain with `SF_KEYCHAIN_CONTRACT=1 npx vitest run packages/secret-store-keychain/src/keychain-connection-secrets.contract.test.ts`.

### Slack

The UI server connects to Slack over Socket Mode (no public URL) with a bot token, an app token and a factory channel. Connect it from **Settings → Connections**, live, with no restart:

1. **Create the Slack app.** *Create the Slack app* opens Slack's new-app page with the factory's manifest filled in (`https://api.slack.com/apps?new_app=1&manifest_json=…`); *Copy manifest* copies it for Slack's "From a manifest" box instead. Install the app to your workspace, then under Basic Information → App-Level Tokens make a token with `connections:write`.
2. **Paste its tokens**, the Bot User OAuth Token (`xoxb-…`) and the app token (`xapp-…`), and press *Check tokens*. The factory asks Slack before it saves anything: `auth.test` for the bot token and `apps.connections.open` for the app token (which hands out a Socket Mode address without connecting). The card says whose tokens they are (workspace and bot), or what's wrong with each in plain words: a token Slack doesn't recognise, one revoked or expired, an uninstalled app, a token in the wrong box, or Slack out of reach.
3. **Choose the factory channel** from the public and private channels the bot is in (`conversations.list`, archived ones left out). If the list is empty, type `/invite @<bot>` in the channel and check again. If Slack refuses the list because the app lacks `channels:read` and `groups:read` (an app installed before the manifest gained them), the card says so and links to the app's install page to reinstall it.
4. **Connect Slack** checks everything again, starts the Slack Surface, then stores the two tokens and the channel id as connection secrets. **Disconnect** (after a confirmation) stops the Surface and deletes them. The card shows the workspace, the bot and the channel; after a restart the server asks Slack for them again, and says "Needs attention" if Slack refuses the stored tokens.

Tokens reach the server only through the Connections page's own routes (`/api/connections/slack/check`, `/api/connections/slack`), never through `/api/commands`, an event, a URL or a log line, and an answer never repeats one. The connector is `apps/web/src/server/slack-connector.ts`; the checks are `packages/slack/src/slack-connection.ts`.

**The env file wins.** When it sets `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN` or `SLACK_FACTORY_CHANNEL`, the card is read-only and the routes refuse to change Slack (409). Set all three for a headless setup:

- `SLACK_BOT_TOKEN`: the bot token (`xoxb-…`).
- `SLACK_APP_TOKEN`: an app-level token (`xapp-…`) with `connections:write`.
- `SLACK_FACTORY_CHANNEL`: the channel id where Orders started in the UI get their thread. Invite the bot to it.

**The manifest** (`SLACK_APP_MANIFEST` in packages/foreman/src/slack-app.ts; the page's *Copy manifest* gives it as JSON):

```yaml
display_information:
  name: Software Factory
  description: Start Orders, answer the factory and decide Inbox items from Slack.
features:
  bot_user:
    display_name: factory
    always_online: true
oauth_config:
  scopes:
    bot: [app_mentions:read, chat:write, channels:history, groups:history, im:history, channels:read, groups:read]
settings:
  event_subscriptions:
    bot_events: [app_mention, message.channels, message.groups, message.im]
  interactivity:
    is_enabled: true
  org_deploy_enabled: false
  socket_mode_enabled: true
  token_rotation_enabled: false
```

`channels:read` and `groups:read` are new: they let the card list the channels. An app made before them still runs the Surface; add the two scopes (or update its manifest) and reinstall it to pick a channel from the list.

The app subscribes to the `app_mention`, `message.channels`, `message.groups` and `message.im` bot events, with Interactivity on (Socket Mode delivers button clicks and modal submissions, so no request URL is needed). Then mention the bot with a request and `repo:owner/name` (or a folder path such as `repo:~/PycharmProjects/turncall`, see "Local repos") to start an Order, or say `status?` (it also says when new Runs are held, as the sidebar does: "*New Runs:* Paused until you resume"). In an Order's thread, reply without mentioning the bot to answer a grilling round, mention it with `cap $40` to set the Order's cap, or with `abandon` to abandon the Order. Mention the bot with `settings` to see the current Settings, each connection's state (see "Connections") and links to change them in the UI (`FACTORY_UI_URL`, e.g. `http://localhost:3000`, makes them links). Editing Settings, connecting and disconnecting, and the Brain browser are UI-only (ADR-0005). Approve or Reject the spec Gate with the buttons on its message. Mention the bot with `ask` and a question to give the Assistant a Task; it answers in that thread. Tasks asked in the UI stay out of Slack.

Which Slack message shows each open Inbox item is kept in `slack.json` beside the checkpoint in `FACTORY_DATA_DIR` (`canned-slack.json` with canned agents), so after a restart an item resolved on either Surface still updates its Slack message in place.

The end-to-end tests set `FACTORY_FAKE_SLACK=1` instead, which runs the same Slack Surface on a fake Slack reachable at `/api/fake-slack` (and counts as set in the env file). The tests that connect Slack from the page run a server of their own with `FACTORY_FAKE_SLACK_WORKSPACE=1`: Slack's Web API is then a fake workspace, "Acme", that knows a few fake tokens (`FAKE_SLACK_TOKENS` in packages/slack/src/fakes.ts, including one installed without the channel scopes and one in no channel), and connecting starts the fake Slack on the chosen channel. `/api/fake-slack/stored` then says which of Slack's values are stored (never a value).

### Assistant

The Assistant is the owner's personal agent, in a trust zone of its own (ADR-0004). Give it a Task from the Assistant chat (`/assistant`, where ⌘↵ or Ctrl+↵ in the box asks, and the digests and urgent news sit beside the chat) or by mentioning the bot in Slack with `ask …`. It does read-only research, on the web and in your Gmail, Calendar and Drive, and answers on the Surface you asked on. Its Cost shows apart from the factory's in the Cost totals. At 08:00 on weekdays it sends a digest to both Surfaces; otherwise it stays silent unless something is urgent.

- **Its own process.** The UI server starts it with `fork` when the Foreman starts (to ask whether its Google connectors are connected), and again for the next Task or heartbeat if it stops. A change to its model or its Google access on the Connections page restarts it with its new env. The only messages that cross are a Task (the owner's words) or the owner's decision on an action going in, and an answer, a failure, the Task's Cost, a proposal, what came of an approved action, or whether Gmail, Calendar and Drive are connected (one word, never a credential: at start, and again if Google refuses its token) coming out (`packages/assistant/src/protocol.ts`). The Foreman keeps the Task (`foreman.assistantTasks()`, the `StartAssistantTask` command, and the `AssistantTaskStarted`, `AssistantTaskFinished`, `AssistantTaskFailed` and `AssistantApprovalChanged` events). Nothing the Assistant says starts an Order.
- **Its own environment.** The process gets `PATH`, `LANG`, `TZ` and the `ASSISTANT_*` variables (from the env file, or its connection values from the Keychain, read each time the process starts; see "Connections"), and nothing else: no factory tokens, no GitHub or Slack credentials, no Brain path and no repos folder. A test checks that its code (`packages/assistant/src/zone`) imports nothing from the factory.
- **Read-only research.** On the Agent SDK it has `WebSearch`, plus its own in-process tools (`web_fetch`, `gmail_search`, `calendar_events`, `drive_search`, `drive_read` and `memory_recall`), and no other tool. That means no shell, no files and no MCP server but its own, so it can't reach the Brain. It loads none of your Claude settings, hooks or plugins. The SDK's own `WebFetch` is withheld, because it checks only a URL's name (`127.0.0.1.nip.io` would reach this machine). `web_fetch` resolves the name first and refuses it if any address is loopback, private, link-local (cloud metadata), carrier-grade NAT (the tailnet), unique local or Docker-internal; it then connects to the address it checked, so a second lookup can't swap it, checks every redirect the same way, and reads at most 1 MB. Its working folder is an empty folder of its own.
- **Read-only connectors.** Gmail, Calendar and Drive come through Google's own REST APIs with the Assistant's own OAuth client and refresh token, never yours or the factory's (`packages/assistant/src/zone/google-connectors.ts`). They are read-only three ways: the connector interface has no method that writes (not even marking mail read); the token must carry only the `gmail.readonly`, `calendar.readonly` and `drive.readonly` scopes (with `openid` and `email`), or every lookup fails; and their fetch refuses anything but a GET to those three APIs and the token refresh. No third-party Google MCP server holds the token.
- **Connecting Google, or not.** To connect Gmail, Calendar and Drive, use the Google for the Assistant card on the Connections page (see "Connections"); for a headless setup, the three `ASSISTANT_GOOGLE_*` variables below in the env file still work, and win over the card. Without them the Assistant says so rather than guessing: each Google lookup answers that Gmail, Calendar or Drive isn't connected (not "no results"), its system prompt tells the model which connectors are connected so it answers at once instead of looking, and the digest says "not connected" for each missing source (the urgent checks stay silent). The Assistant's process says which it is when it starts: connected, demo (`ASSISTANT_CONNECTORS=demo`, made-up data) or not connected; and `refused` (a `ConnectorsReported` message) when Google refuses its token while it runs, after which its lookups say Google refused access and where to reconnect. The Foreman keeps that word (`foreman.assistantConnectors()`, the `AssistantConnectorsReported` event, asked again with `foreman.refreshAssistantConnectors()` after a restart), and the Assistant page's side card shows "Gmail, Calendar, Drive: read-only", "demo data", "not connected" or "Google refused access", with a hint pointing to the Connections page.
- **Its own memory.** Each Task is remembered in `memory/tasks.jsonl` under its data folder, and each heartbeat (its digest and what it flagged as urgent, so it flags each thing once) in `memory/heartbeats.jsonl`, along with its Claude config and transcripts. The files are readable by your user only. It recalls earlier Tasks with its `memory_recall` lookup. Nothing in the factory reads this folder: not the Brain, search, the Brain MCP server or any Run's sandbox. The UI server refuses a data folder that overlaps the Brain (`FACTORY_BRAIN_PATH`) or the Target Repo clones (`FACTORY_REPOS_DIR`).
- **Its own credentials.** It never uses the factory's credentials or your Claude login. Without credentials of its own, a real Task fails and says so.
- **Heartbeat and digest.** The Foreman's clock sends the Assistant a heartbeat every 30 minutes (`FACTORY_ASSISTANT_HEARTBEAT_MINUTES`), and at 08:00 on weekdays in the server's time zone a digest heartbeat. The Assistant checks its connectors without calling the model: the digest lists today's calendar, unread mail since the last digest and Drive files changed since yesterday, and any heartbeat flags a meeting starting within 30 minutes or unread mail that says it is urgent (urgent, asap, emergency, immediately, outage). The Foreman posts the digest and urgent news as `AssistantNoticePosted` events (`foreman.assistantNotices()`): Slack posts them in the factory channel, and the Assistant page shows them. A heartbeat with nothing urgent posts nothing. If the digest can't be put together, the owner hears why.
- **Approvals, never actions.** Anything it would send, create or change outside itself comes back as a proposal (an `<outbound-action>` block in its answer) and opens an `AssistantAction` Inbox item. The Assistant holds the action, and carries it out only if you approve (once; reject drops it). What came of it shows on the Task in the chat and in its Slack thread. Its connectors are read-only, so for now a real Assistant reports an approved action as not carried out; the canned one pretends.
- **Order suggestions only.** It can suggest an Order (an `<order-suggestion>` block), for example from a bug report it read, and that opens an `OrderSuggestion` Inbox item. Nothing becomes an Order until you choose Start Order, as it is or after rewriting the request and Target Repo (`ResolveInboxItem` with `request` and `targetRepo`; Rewrite… in Slack). Dismiss drops it. Only the approved request and Target Repo reach the factory, never the Assistant's reason. Each Task opens at most five items. Proposals post in the Slack thread the Task was asked in, or the factory channel.

By default the Assistant is canned: it looks nothing up, and each Task costs $0.01. To try the approvals, ask it `suggest an Order: <request> repo:owner/name` or `send <who>: <text>`. Settings (in the env file):

| Variable | Default | Meaning |
| --- | --- | --- |
| `ASSISTANT_RUNTIME` | (canned) | `agent-sdk` for Claude on the Agent SDK |
| `ASSISTANT_ANTHROPIC_API_KEY` | none | The Assistant's own Console API key |
| `ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN` | none | Or a subscription token of its own, from `claude setup-token` |
| `ASSISTANT_MODEL` | `claude-sonnet-5-5` | The Assistant's Claude model: `claude-sonnet-5-5`, `claude-opus-5-5` or `claude-haiku-5-5` (any other falls back to the default, and the Assistant logs why). Or pick it on the Connections page; set here, it is read-only there |
| `ASSISTANT_TASK_BUDGET_USD` | `1` | Each Task stops at this estimated Cost, in dollars and whole cents, from 0.05 to 20 (anything else falls back to 1, and the Assistant logs why). Or set it on the Connections page; set here, it is read-only there |
| `ASSISTANT_DATA_DIR` | `~/.local/share/software-factory/assistant` | Its private folder |
| `ASSISTANT_GOOGLE_CLIENT_ID`, `ASSISTANT_GOOGLE_CLIENT_SECRET` | none | The Assistant's own Google OAuth client (a Desktop app client in a Google Cloud project of its own, with the Gmail, Calendar and Drive APIs enabled) |
| `ASSISTANT_GOOGLE_REFRESH_TOKEN` | none | A refresh token for that client, granted only the `gmail.readonly`, `calendar.readonly` and `drive.readonly` scopes. Easier: connect from the Connections page, which gets one for you |
| `ASSISTANT_CONNECTORS` | (Google, if set up) | `demo` for made-up mail, calendar and Drive, to try it out (the end-to-end tests use it) |
| `FACTORY_ASSISTANT_HEARTBEAT_MINUTES` | `30` | How often the Assistant checks in; `0` for no heartbeat and no digest |

The contract test against the real Agent SDK is off by default, because it spends real tokens:

```sh
SF_ASSISTANT_CONTRACT=1 ASSISTANT_ANTHROPIC_API_KEY=… npx vitest run packages/assistant/src/zone/agent-sdk.contract.test.ts
```

So is the one against a real Google account, which reads it with the read-only token:

```sh
SF_GOOGLE_CONNECTORS_CONTRACT=1 ASSISTANT_GOOGLE_CLIENT_ID=… ASSISTANT_GOOGLE_CLIENT_SECRET=… ASSISTANT_GOOGLE_REFRESH_TOKEN=… \
  npx vitest run packages/assistant/src/zone/google.contract.test.ts
```

## Always-on service

On the owner's Mac the factory (the UI server, the Foreman inside it and the Slack Surface) runs as a per-user launchd service, a LaunchAgent. It starts at login, launchd restarts it whenever it exits (at most once every 10 seconds), and it is reachable only from this Mac and over Tailscale. Nothing in the repo installs it. The owner runs these steps by hand.

### What it does

- `packages/service/bin/install.sh` builds the UI, then writes `~/Library/LaunchAgents/local.software-factory.plist` (`RunAtLoad`, `KeepAlive`) and loads it with `launchctl bootstrap gui/$UID`. The plist runs `packages/service/bin/run.sh` from this checkout, with `NODE_ENV=production` and a PATH that includes the directories where your shell finds `node`, `npm`, `git`, `gh`, `claude` and `docker`. If you run it again, it reinstalls.
- `run.sh` reads `~/.config/software-factory/env`, chooses the bind address, and runs `exec next start -H <address> -p <port>`. Logs go to `~/Library/Logs/software-factory/service.log`.
- Secrets such as Slack tokens go only in the env file. The installer creates it once with mode 600 and never overwrites it. They are never written to the plist.
- The installer adds a fresh `FACTORY_OWNER_TOKEN` to the env file if it has none, and leaves everything else as it is. Paste it on the UI's login page (see "Owner login"). `run.sh` tells the server where it listens (`FACTORY_LISTEN_HOST`), and the server refuses to start beyond loopback without the token.
- `uninstall.sh` stops the service and removes the plist. It keeps the env file and the logs.

### Where the UI listens

`FACTORY_BIND` in the env file decides, and the UI never listens on all interfaces. `run.sh` refuses `0.0.0.0`, `::`, LAN and public addresses and hostnames, and exits with the reason in the log. `npm run dev` and `npm run start` also bind to `127.0.0.1`.

| `FACTORY_BIND` | Listens on | Reach it from the tailnet |
| --- | --- | --- |
| `localhost` (default) | `127.0.0.1` | `tailscale serve` (recommended, below) |
| `tailscale` | this Mac's Tailscale IPv4 (`100.64.0.0/10`) | `http://<mac-name>:3000` directly. Not reachable on `localhost` from the Mac itself |
| an IP | a loopback address, or a Tailscale address on this Mac | as above |

`FACTORY_PORT` sets the port (default `3000`). With `tailscale`, if Tailscale isn't up yet at login, `run.sh` exits and launchd retries every 10 seconds until it is.

### Install (manual steps)

1. Prerequisites: Node 26 on your PATH (the service keeps using the one in that directory, so reinstall after switching Node versions), `npm install` in this checkout, and Tailscale installed and signed in on the Mac and on every device you want to use the UI from. Keep the checkout outside `~/Documents`, `~/Desktop` and `~/Downloads`, because macOS privacy controls block launchd jobs from those folders.
2. Preview, then install:
   ```sh
   npm run service:install -- --dry-run   # shows the plist and every step; changes nothing
   npm run service:install                # add `-- --no-build` if the UI is already built
   ```
3. Add the Slack tokens and settings to `~/.config/software-factory/env` (shell `KEY=value` lines: `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`, `SLACK_FACTORY_CHANNEL`, `FACTORY_BIND`, `FACTORY_PORT`, `FACTORY_BRAIN_PATH`, and optionally `FACTORY_MAX_CONCURRENT_RUNS` and `FACTORY_SECRET_STORE`), then restart:
   ```sh
   launchctl kickstart -k gui/$(id -u)/local.software-factory
   ```
4. Expose the UI to your tailnet only. With the default `FACTORY_BIND=localhost`:
   ```sh
   tailscale serve --bg 3000     # https://<mac-name>.<tailnet>.ts.net, tailnet members only
   tailscale serve status
   ```
   The App Store build's CLI is `/Applications/Tailscale.app/Contents/MacOS/Tailscale`. Never use `tailscale funnel`, which publishes to the public internet. To skip `serve`, set `FACTORY_BIND=tailscale` instead and open `http://<mac-name>:3000` from the tailnet. macOS may ask once whether `node` may accept incoming connections.

### Check it

```sh
launchctl print gui/$(id -u)/local.software-factory | grep -E 'state|pid'
lsof -nP -iTCP:3000 -sTCP:LISTEN                          # 127.0.0.1:3000 or 100.x.y.z:3000, never *:3000
tail -f ~/Library/Logs/software-factory/service.log
launchctl kill SIGKILL gui/$(id -u)/local.software-factory # crash it: a new pid appears within ~10 s
```

Slack keeps working with no public URL. The Slack Surface uses Socket Mode, an outbound WebSocket from the Mac to Slack, so it needs no open port, no `serve` and no Funnel. To test it, mention the bot with `status?` in the factory channel.

The service runs while you're logged in and the Mac is awake. To keep it available with the display off, turn on "Prevent automatic sleeping when the display is off" in System Settings, under Battery or Energy.

### Update and remove

```sh
git pull && npm install && npm run service:install   # rebuilds and reloads
npm run service:uninstall                            # stops it and removes the LaunchAgent; keeps env file and logs
tailscale serve --https=443 off                      # if you set up serve
```
