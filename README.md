<div align="center">

  <h1>Software Factory</h1>

  <h3>A team of AI agents that turns a request into a reviewed pull request</h3>

  <p>
    Tell it what you want changed in your repo. It asks you questions, writes a spec,<br>
    builds and reviews the work in small pieces, tests it, and opens a PR.<br>
    It runs on your Mac, and nothing reaches main until you approve it.
  </p>

  <p>
    <a href="https://github.com/kobikis/software-factory/actions/workflows/ci.yml"><img src="https://github.com/kobikis/software-factory/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green?style=flat" alt="MIT"></a>
    <a href="#"><img src="https://img.shields.io/badge/macOS-only-lightgrey?style=flat&logo=apple&logoColor=white" alt="macOS only"></a>
    <a href="#"><img src="https://img.shields.io/badge/node-26+-339933?style=flat&logo=node.js&logoColor=white" alt="Node 26+"></a>
    <a href="https://github.com/kobikis/software-factory/stargazers"><img src="https://img.shields.io/github/stars/kobikis/software-factory?style=flat&color=yellow" alt="Stars"></a>
  </p>

  <p>
    <a href="#see-it">See it</a> ·
    <a href="#how-it-works">How it works</a> ·
    <a href="#features">Features</a> ·
    <a href="#quick-start">Quick start</a> ·
    <a href="#is-it-safe">Safety</a> ·
    <a href="docs/reference.md">Reference</a> ·
    <a href="CONTRIBUTING.md">Contributing</a> ·
    <a href="#license">License</a>
  </p>

</div>

---

> **Status:** a personal project, shared as open source. It runs on **macOS only** (it uses the Keychain and a LaunchAgent), and real agents need Docker Desktop. Expect rough edges. Issues and pull requests are welcome.

## See it

You write one request, the way you would to a colleague:

> *Add CSV export to the reports page.* (repo: `you/my-app`)

Then the factory takes over:

1. **A PM agent asks you questions** until it understands, each with a suggested answer you can accept.
2. **It writes a spec.** You approve it. ✋
3. **It splits the spec into small Tickets.** Each one is built test-first by an Implementer, checked automatically, then read by Reviewers who can send it back.
4. **A Verifier runs your app** against secret test scenarios the builders never saw.
5. **It opens one pull request** with the evidence and the cost. You approve the merge. ✋

You watch all of it from a web page (or Slack), and everything that needs you waits in one **Inbox**.

![The factory's web page: the Orders list with one merged Order, and what the factory has cost today, this month and in all](docs/images/orders.png)

<table>
<tr>
<th width="50%">Asking a coding agent directly</th>
<th width="50%">Software Factory</th>
</tr>
<tr>
<td>

- You write the plan and break up the work
- One long session that drifts as it grows
- The agent judges its own work
- It runs on your machine with your credentials
- You find out what it cost afterwards

</td>
<td>

- It asks you questions, then writes the spec and the Tickets
- One fresh agent per step, each with a small job
- Separate Reviewers and a Verifier with hidden tests
- Locked-down containers that never see your real keys
- Spending caps per Run, per Order and per month

</td>
</tr>
</table>

## How it works

You start an **Order**: a request plus the repo it's for (the **Target Repo**). One Order can also span several repos, say an API and the web app that calls it.

```text
 Your request
     │
     ▼
 1. Grilling    A PM agent asks you questions, each with a suggested answer.
 2. Spec        The PM writes a spec.                           ✋ you approve
 3. Tickets     The spec is cut into small Tickets, in order.
 4. Building    For each Ticket: an Implementer writes code and tests (it can't
                stop until the tests pass), automatic checks look at the change,
                Reviewers read it, and it joins the Order's branch.
 5. Verifying   A Verifier runs the app against hidden test scenarios.
 6. Merge       One pull request, with evidence and cost.       ✋ you approve
 7. Retro       The factory notes what it learned, for next time.
     │
     ▼
 Merged PR
```

Each **Order's page** shows what is happening **now**, what is **waiting on you**, and what comes **next**. If something holds an Order up for more than a minute, the Slack bot tells you in a DM.

When a request is small enough for one Ticket, the PM writes a short spec and that Ticket at the end of the grilling, and you approve both at once. Everything after that is the same.

For Orders on several repos, each repo gets its own branch and its own pull request, and a repo that depends on another merges only after that one does. The details are in [docs/reference.md](docs/reference.md).

### Words you'll see

| Word | What it means |
| --- | --- |
| **Order** | One request you gave the factory, from first question to merged PR. |
| **Target Repo** | A repo an Order changes: `owner/name` on GitHub, or a folder on your Mac. |
| **Ticket** | One small piece of the work, built and reviewed on its own. |
| **Run** | One agent doing one step, in its own sandbox. |
| **PM, Implementer, Reviewer, Verifier** | The agents' jobs: plan, build, review, test. |
| **Lens** | An extra Reviewer for security, privacy or doubt, added when a Ticket is risky. |
| **Gate** | A step that waits for your approval: the spec, and the merge. |
| **Inbox** | Everything waiting on you, in one list. |
| **Brain** | The factory's long-term memory: decisions, lessons and one page per Order, in a git folder. |
| **Run Recipe** | A file in your repo that tells agents how to boot, test and check it. |

The full list is in [GLOSSARY.md](GLOSSARY.md). The reasons behind the big decisions are in [docs/adr/](docs/adr/).

## Features

- **Questions before code.** A PM agent grills you until the request is clear, and may suggest another repo the change needs.
- **A working repo first.** While you answer, code (no agent, no tokens) runs the repo's tests and starts its app on the default branch. Building waits until both work, or until you say to go on anyway.
- **Spec and Tickets.** The work is written down, then cut into small Tickets. Tickets that touch the same files are built one after another.
- **Test-first building.** Implementers can't finish while the repo's tests fail. Automatic checks (the **Diff check**) run before any Reviewer reads the change.
- **Real review.** Separate Reviewers, plus security, privacy and doubt **Lenses** on risky Tickets.
- **Hidden tests.** The Verifier runs your app against scenarios the builders never saw.
- **Several repos in one Order.** Each repo has its own branch, pull request and Gate, merged in the right order.
- **One Inbox.** Approvals, agents' questions and anything that went wrong, answered from the web page or Slack.
- **Cost control.** Every Run reports its cost. Caps per Run, per Order and per month, and working hours when agents stay quiet.
- **Skills.** Give the coding agents extra know-how from a GitHub link, a folder or a zip. Nothing updates without your approval.
- **A memory.** The Brain keeps decisions and lessons, and the Retro adds to it after each Order.
- **Crash-safe.** After a crash or restart, the factory picks up where it left off.
- **Local repos.** Point it at a folder on your Mac, even one that isn't on GitHub.

## Quick start

Everything goes through the `Makefile` (run `make` to list it). You need **Node 26** and **npm 11**.

### 1. Try it with pretend agents (free, nothing leaves your Mac)

```sh
make install        # install everything
make dev            # open the factory at http://127.0.0.1:3000
```

In the browser:

1. Press **N** (or **New Order**). Write any request and a repo such as `you/demo`. It doesn't need to exist.
2. Answer the PM's questions on the Order's page.
3. Open the **Inbox** and approve the spec. Tickets appear and move along on their own.
4. An agent will ask you a question. Answer it in the Inbox.
5. When testing is done, approve the merge. The Order finishes.

The pretend agents give made-up answers and cost nothing. `make dev` always uses them, whatever is saved.

### 2. Run real agents

Real agents use an **Anthropic API key**, billed to your Claude Console account. By default an Order stops at **$20**, and no new work starts after **$300 a month**. **Start with a throwaway repo.**

You need Docker Desktop running, the GitHub CLI signed in (`gh auth login`), and an API key from the [Claude Console](https://platform.claude.com/settings/keys).

```sh
make env-file                                         # creates ~/.config/software-factory/env
gh repo create <you>/sf-playground --private --add-readme
make service-install                                  # always-on service: starts at login, restarts if it crashes
```

The settings file holds `FACTORY_OWNER_TOKEN` (your password for the web page) and `FACTORY_BRAIN_PATH` (the Brain's folder). Everything else is set on the page, at http://127.0.0.1:3000:

1. **Factory settings → Claude for the factory:** paste the API key. It's checked, kept in the macOS Keychain, and used from the next Run on.
2. **Factory settings → Agents:** open **For testing**, choose **Real agents**, then **Restart now**. The first time, the factory builds the agents' container, which takes a few minutes.
3. Start an Order on `<you>/sf-playground`. The first Order on a repo sets it up first (**Onboarding**), with a small PR for you to approve.

Prefer the terminal? `make real` starts the factory with real agents in the foreground. See [docs/reference.md](docs/reference.md) for every setting.

### 3. Manage the service

```sh
make service-status     # is it running, and where
make logs               # follow its log
make build && make service-restart   # after updating the factory
npm run restart:drain   # restart once the agents at work have finished
make service-uninstall  # remove it (keeps your settings and logs)
```

To use it from your phone, install [Tailscale](https://tailscale.com) on both and run `tailscale serve --bg 3000`. Only your own devices can reach it.

## Using it

**The web page.** The sidebar has the **Inbox** at the top, then your **Orders**, the **Brain**, **Factory settings** (agents, spending limits, models, working hours, sandboxes, Skills) and **General settings** (Slack, Appearance). Press **⌘K** for the command menu and **?** for keyboard shortcuts.

**Slack.** Connect it under **General settings → Slack**; the page walks you through it. Then:

- Mention the bot with a request and `repo:owner/name` to start an Order. Each Order gets its own thread.
- Answer questions and approve Gates in the thread, with buttons.
- `status?` shows what's going on.
- Only you can change anything. Use **Claim from Slack** on the Slack card to make yourself the owner.

## Setting up a repo

During Onboarding, each repo gets a **Run Recipe** at `docs/agents/run-recipe.md`. You can edit it. It tells the agents:

| Section | What it says |
| --- | --- |
| `## Boot`, `## Seed`, `## Health check` | How to start the app, fill it with test data, and know it's up. |
| `## Test` | The command that runs the tests. An Implementer can't finish while they fail. |
| `## Lint` (optional) | One command that checks, and never fixes, the code style. It runs before the tests, within its own time limit (2 minutes by default, 3 at most), and while it fails the tests don't run and the Implementer can't finish. It also runs first in a Local repo's `local tests` Check at the merge Gate, where a failing Lint fails the Check and the tests don't run. Onboarding writes it only from a lint or typecheck command the repo already has and that passes on its code; without one, the Onboarding PR says so, and the Retro proposes a Lint section once the repo has tests and a lint command. |
| `## Diff check` | Limits and forbidden patterns, checked before review. |
| `## Required secrets` | Settings the app needs. Agents get test values, and a real value only when you approve it. |

There are a few optional sections too (faster test reruns, pre-installed dependencies, companion apps). They're all in [docs/reference.md](docs/reference.md). The factory always reads the recipe from your main branch, so a Ticket can't loosen its own checks.

If your repo needs extra tools in the sandbox (a database, a language version), add them in `.sandcastle/Dockerfile`, on top of the factory's image:

```dockerfile
ARG FACTORY_BASE_IMAGE
FROM ${FACTORY_BASE_IMAGE}
USER root
RUN apt-get update && apt-get install -y --no-install-recommends postgresql
USER agent
```

## Costs and limits

| Limit | Default | What happens |
| --- | --- | --- |
| Per Run | $5 | The Run is stopped. |
| Per Order | $20, or worked out from this repo's recent cost per Ticket | The Order pauses and asks whether to continue. |
| Per month | $300 | No new work starts until you say so. |
| Working hours | No new Runs weekdays 09:00–19:00 | Agents don't compete with you for your machine. |

You can change all of these in **Factory settings**, and **Pause new Runs** in the command menu stops new work until you resume.

## Is it safe?

- **You approve every step that leaves the factory:** the spec, the merge, any real credentials, and new entries in the Brain.
- **Agents never merge to main.** Only you can.
- **What was checked is what merges.** A Ticket's work lands only from the commit its Reviewers saw, and a pull request merges only at the commit you approved. If it changed since, the factory shows you what it is now and asks again.
- **Agents work in locked-down containers:** no root, limited memory, and no network except through the factory's gateway, which allows only a short list of places.
- **Agents never see your real keys.** The gateway adds the real Claude and GitHub tokens on the way out. Your keys stay in the macOS Keychain (or your settings file), never in repos, containers or logs.
- **Agents' folders are handled with care.** When the factory runs git on an agent's work, it ignores the settings of any repo the agent left inside it, and git gets none of the factory's secrets except, to reach GitHub, the GitHub token.
- **The web page needs your login,** even on your own Mac, because agents could otherwise reach it from their containers. It also refuses changes sent by any other web page.
- **Pinned tools.** Claude Code and the skills plugin in the agents' containers are fixed versions, so a rebuild never brings in a new one unnoticed.

**Before you rely on it:** the automatic tests use fakes for Docker, GitHub, Slack and Claude. Expect rough edges on your first real Orders, and start with a repo that doesn't matter.

## When something looks wrong

| You see | What to do |
| --- | --- |
| An Order is on hold | It reached its cost cap or Claude's usage limit. Answer the item in the Inbox. |
| "The factory has no Claude credential" | Paste a key on **Factory settings → Claude for the factory**, then retry. |
| The factory came back with pretend agents | Choose **Real agents** on **Factory settings → Agents**, then **Restart now**. |
| A Ticket failed 3 times, or "stopped early" | Read the reason in the Inbox, then **Retry** or **Take over**. |
| `sandbox gateway refused this request` | An agent tried to reach a site it isn't allowed to. Usually fine; see [Sandbox network](docs/reference.md#sandbox-network) if your build needs it. |
| A sandbox image build failed | The Inbox item has the build log. Fix `.sandcastle/Dockerfile` on main and press **Retry**. |
| `make real` says Docker isn't running | Start Docker Desktop. |

## Architecture

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/architecture-dark.svg">
    <img src="docs/images/architecture-light.svg" alt="Software Factory architecture: you talk to the factory through its web page or Slack. The Foreman runs every Order, with the Brain, checkpoint, Supervisor and Keychain beside it, and starts one agent Run per step in locked-down Docker sandboxes on an internal network. Sandboxes reach the internet only through the sandbox gateway, which swaps placeholder keys for real tokens and allows only Anthropic, GitHub reads and package registries. The Foreman itself pushes branches and opens pull requests on GitHub, and you approve every merge." width="100%">
  </picture>
</p>

- **The Foreman runs everything.** The web page and Slack show its state and pass your answers on to it.
- **Agents don't hold the factory's keys.** Each sandbox gets placeholder keys. The gateway checks them and swaps in the real Claude or GitHub token on the way out.
- **Sandboxes can't push.** They fetch and read GitHub through the gateway. The factory itself, outside the sandboxes, pushes branches and opens pull requests, and only you merge.

### From a request to a merged pull request

The green path is the one your change takes. Agents only commit to a branch in a clone on your Mac; the factory pushes it, opens the pull request and merges it once you approve. The dashed red path is a sandbox's only way out.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/request-to-merge-dark.svg">
    <img src="docs/images/request-to-merge-light.svg" alt="How a request becomes a merged pull request: the owner sends a request, answers and approvals through the web UI or Slack to the Foreman, which starts a Run through the agent runner. Claude Code works in a Docker sandbox and commits to the Run's branch in a clone on the Mac. The factory pushes the Order's branch to GitHub, opens the pull request and merges it once the owner approves. The sandbox's only way out is a relay container to the sandbox gateway, which swaps in the real Claude key, allows only reads from GitHub and refuses writes." width="100%">
  </picture>
</p>

The code is an npm workspaces monorepo:

| Folder | What's in it |
| --- | --- |
| `packages/foreman` | The Foreman: runs Orders step by step. Every other part talks to it. |
| `apps/web` | The web page (Next.js), which also hosts the Foreman. |
| `packages/slack` | The Slack Surface. |
| `packages/agent-runner-sandcastle` | Runs real agents in Docker sandboxes, and the gateway. |
| `packages/brain-git`, `packages/brain-mcp` | The Brain as a git folder, and a read-only view of it for agents. |
| `packages/repo-git`, `packages/tracker-github` | Git, GitHub Issues and pull requests. |
| `packages/secret-store-keychain` | Secrets in the macOS Keychain. |
| `packages/service` | Running the factory as an always-on service. |

To work on the factory itself:

```sh
make check          # everything a change must pass: typecheck, unit tests, browser tests
npm run test:unit   # unit tests only
```

## Built on

The factory is a thin layer over two open-source projects by [Matt Pocock](https://github.com/mattpocock):

- **[mattpocock/skills](https://github.com/mattpocock/skills)**: the agent skills that define how the work is done: grilling you, writing the spec, splitting it into tickets, building test-first and reviewing.
- **[mattpocock/sandcastle](https://github.com/mattpocock/sandcastle)**: runs each agent in its own Docker sandbox and git worktree.

The factory adds the coordination around them: the Foreman, the Inbox and its approvals, the web page and Slack, and costs and limits ([ADR-0001](docs/adr/0001-build-on-matt-pocock-skills-and-sandcastle.md)).

How it compares to Warp's [Open Factory Spec](https://www.warp.dev/open-source/open-factory-spec) is in [docs/open-factory-spec.md](docs/open-factory-spec.md). The personal Assistant that used to live here is now its own project, [kobikis/qbot](https://github.com/kobikis/qbot).

## Documentation

- **[docs/reference.md](docs/reference.md)**: every step, setting and message in detail. Start with [The Order page](docs/reference.md#the-order-page), [The Inbox](docs/reference.md#the-inbox), [Cost, caps and Settings](docs/reference.md#cost-caps-and-settings) and [Sandbox network](docs/reference.md#sandbox-network).
- **[GLOSSARY.md](GLOSSARY.md)**: the words the factory uses.
- **[docs/adr/](docs/adr/)**: why it's built the way it is.

## Contributing

Bug fixes and docs: open a pull request. Bigger changes: open an issue first. See [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md).

## Security

Please don't file public issues for vulnerabilities. See [SECURITY.md](SECURITY.md) for private reporting.

## License

MIT, see [LICENSE](LICENSE). Third-party material is listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
