# Software Factory

You describe a change you want in one of your GitHub repos. A team of AI agents asks you questions until it understands, writes a spec, splits it into small tasks, builds and reviews each one, tests the result, and opens a pull request. Nothing reaches your main branch until you approve it.

It runs on your own Mac. You watch and steer it from a web page, from Slack, or from Telegram. It also has a personal **Assistant** that can read your mail, calendar and files and answer questions. The Assistant only reads; anything it wants to send waits for your approval.

![The factory's web page: the Orders list with one merged Order, and what the factory and the Assistant have cost today, this month and in all](docs/images/orders.png)

> **Status:** a personal project, shared as open source under the [MIT License](LICENSE) (third-party material: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)). It runs on **macOS** only (it uses the macOS Keychain and a LaunchAgent), and real agents need Docker Desktop. Expect rough edges; issues and pull requests are welcome (see [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md), and [SECURITY.md](SECURITY.md) for reporting vulnerabilities privately).

> **New here?** Read "How it works", then try "Quick start, part 1". It uses pretend agents, so it costs nothing and touches nothing.

### Built on Matt Pocock's work

The factory is a thin layer over two open-source projects by [Matt Pocock](https://github.com/mattpocock):

- **[mattpocock/skills](https://github.com/mattpocock/skills)**: the agent skills that define how the work is done. Every agent Run starts on one of them: grilling you (`grill-with-docs`), writing the spec (`to-spec`), splitting it into tickets (`to-tickets`), building test-first (`tdd`) and reviewing (`code-review`).
- **[mattpocock/sandcastle](https://github.com/mattpocock/sandcastle)**: runs each agent in its own Docker sandbox and git worktree, so agents can't touch your machine or each other's work.

The factory adds the coordination around them: the Foreman, the Inbox and its approvals, the Surfaces (web page, Slack, Telegram), costs and limits, and the Assistant. Why it is built this way is in [ADR-0001](docs/adr/0001-build-on-matt-pocock-skills-and-sandcastle.md).

---

## How it works

You start an **Order**: a request plus the repo it's for (the **Target Repo**), or several repos when one change spans them (say an api and the web app that calls it). From then on, the factory moves it through these steps:

```text
 1. Grilling     A PM agent asks you rounds of questions, each with a suggested answer.
                 It may propose another repo the change needs; it's added
                 only if you accept.
 2. Spec         The PM writes a spec.                          → you approve it   ✋
 3. Tickets      The spec is cut into small Tickets, in order. Tickets that
                 change the same files are built one after another. In an
                 Order on several repos, each Ticket changes one of them,
                 and a Ticket can wait for one in another repo.
 4. Building     For each Ticket:
                   an Implementer writes the code and tests, and can't stop
                   until the repo's tests pass,
                   automatic checks look at the change (the Diff check),
                   Reviewers read it and send it back if needed,
                   then it joins the Order's branch. If it clashes with work
                   that landed meanwhile, an agent resolves the conflict.
                 On several repos, each repo has its own branch for the
                 Order, and an Implementer reads the other repos' branches
                 (as they stood when it started) but writes only its own.
 5. Verifying    A Verifier runs the app and tries secret test scenarios
                 that the builders never saw. On several repos, they all
                 run together, each from the Order's branch. A scenario
                 that needs several repos is re-checked by later Orders
                 on any of them.
 6. Merge        One pull request, with evidence and cost.      → you approve it   ✋
                 On several repos, one per repo, each approved on its own.
                 A repo that depends on another opens its Gate only after
                 that one merged and its checks on main passed. The
                 Order's page shows each repo's branch, pull request,
                 checks and Gate side by side, and what a Gate waits for.
                 If main moved while the approval waited, Approve
                 brings the pull request up to date with main and
                 merges it once its checks pass.
 7. Retro        The factory notes what it learned, for next time.
                 On several repos, each lesson goes to the repo it's
                 about; one about the contract between them is kept
                 in the Brain as a cross-repo decision.
```

Everything that needs you lands in the **Inbox**: approvals (✋), agents' questions, and anything that went wrong. You can answer from the web page or from Slack. If something stops an Order on you for more than a minute, Telegram tells your phone.

Each Order's page shows, at a glance, what is happening **now**, what is **waiting on you**, and what comes **next**.

Agents work inside locked-down Docker containers on your Mac. They can't see your real passwords, can only reach the internet through a gateway that allows a short list of places, and can never merge to main. Only you can.

### Words you'll see

| Word | What it means |
| --- | --- |
| **Order** | One request you gave the factory, from first question to merged PR. |
| **Target Repo** | A repo an Order changes: `owner/name` on GitHub, or a folder on your Mac. An Order has one or more. |
| **Ticket** | One small piece of the work, built and reviewed on its own, in one Target Repo. |
| **Run** | One agent working on one step, in its own sandbox. |
| **PM, Implementer, Reviewer, Verifier** | The agents' jobs: plan, build, review, test. |
| **Lens** | An extra Reviewer for security, privacy or doubt, added when a Ticket is risky. |
| **Gate** | A step that waits for your approval: the spec, and the merge (one per Target Repo). |
| **Inbox** | Everything waiting on you, in one list. |
| **Brain** | The factory's long-term memory: decisions, lessons and one page per Order, in a git folder. |
| **Run Recipe** | A file in your repo telling agents how to boot, test and check it. |
| **Assistant** | Your personal agent, kept apart from the coding agents. |
| **Surface** | A place you talk to the factory: the web UI, Slack, or Telegram. |

The full list is in [GLOSSARY.md](GLOSSARY.md). The reasons behind the big decisions are in [docs/adr/](docs/adr/).

---

## Quick start

Everything goes through the `Makefile`. Run `make` to see every command.

You need **Node 26** and **npm 11**.

### Part 1: try it with pretend agents (free, nothing leaves your Mac)

```sh
make install        # installs everything
make dev            # opens the factory at http://127.0.0.1:3000
```

Then, in the browser:

1. Press **N** (or **New Order**). Write any request, and a repo such as `you/demo` (it doesn't need to exist). **Add a Target Repo** adds another, for a change that spans several repos.
2. Answer the PM's questions on the Order's page.
3. Open the **Inbox** and approve the spec. Tickets appear and move along on their own.
4. One agent will ask you a question; answer it in the Inbox.
5. When testing is done, approve the merge in the Inbox. The Order finishes.

Look around the three Settings pages (**Factory settings**, **Assistant settings**, **General settings**), the **Brain** and the **Assistant** too. The pretend agents give made-up answers and cost nothing. **Factory settings → Agents** says "Pretend agents are on" and shows the choice in its open **For testing** fold.

### Part 2: run real agents

Real agents reach Claude with an **Anthropic API key**, billed to your Claude Console account. By default an Order stops at **$20** and the factory stops starting new work at **$300 a month**; you can lower both in Settings. **Start with a throwaway repo.**

You need Docker Desktop running, the GitHub CLI signed in (`gh auth login`), and an API key from the [Claude Console](https://platform.claude.com/settings/keys) (**API keys → Create key**).

1. Create the settings file:
   ```sh
   make env-file          # creates ~/.config/software-factory/env (only you can read it)
   ```
   It holds `FACTORY_OWNER_TOKEN`, your password for the web page, and `FACTORY_BRAIN_PATH`, the Brain's folder (`~/factory-brain`; change it if you like). Everything else is set on the page.
2. Make a playground repo and start the factory as an always-on service (it builds the agents' container itself, a few minutes the first time real agents start):
   ```sh
   gh repo create <you>/sf-playground --private --add-readme
   make service-install   # starts at login, restarts if it crashes
   ```
3. On the page (http://127.0.0.1:3000):
   - **Factory settings → Claude for the factory:** paste the API key. It's checked with Claude, kept in the macOS Keychain, and used from the next Run on, with no restart.
   - **Factory settings → Agents:** open **For testing** (open already while pretend agents are on) and choose **Real agents**. It checks that Docker is running and the key is set, then offers **Restart now**. Runs wait while the factory builds the agents' container.
4. Start an Order on `<you>/sf-playground`. The first Order on a repo sets it up first (**Onboarding**): it adds a few files the agents need, as a PR for you to approve.

Prefer the terminal? `make real` starts the factory with real agents in the foreground instead, and anything the page sets can go in the settings file (`ANTHROPIC_API_KEY`, `FACTORY_AGENT_RUNNER`; see [docs/reference.md](docs/reference.md)). The settings file wins over the page, and the page shows **Set in the env file** for anything set there.

`make dev` and `make demo` always use pretend agents, whatever is saved, so they never spend money. After you update the factory, it rebuilds the agents' container itself when it needs to; if a build fails, the Inbox shows its log and a **Retry** button.

### Part 3: the always-on service

Part 2 installed it. To manage it:

```sh
make service-preview    # shows what would be installed; changes nothing
make service-status     # is it running, and where
make logs               # follow its log
make build && make service-restart   # after updating the factory
make service-restart    # after editing the settings file
npm run restart:drain   # restart once the agents at work have finished
make service-uninstall  # remove it (keeps your settings and logs)
```

`make service-restart` stops whatever is running; agents cut off mid-step start that step again. To avoid that, use **Restart when idle** (**Factory settings → Restart**) or `npm run restart:drain`: no new work starts, and the factory restarts by itself when the work in flight is done.

To use it from your phone, install [Tailscale](https://tailscale.com) on both and run `tailscale serve --bg 3000`. Only your own devices can reach it.

---

## Using it

### The web page

The sidebar keeps the factory and the Assistant apart: the **Inbox** at the top, then a **Factory** group (Orders, Brain, Factory settings, your Target Repos and the month's Cost), an **Assistant** group (Assistant, Assistant settings), and **General settings** at the bottom.

- **Orders**: every Order, with its step and cost. Press **N** for a new one.
- **An Order's page**: what's happening now, what waits on you and what's next; then the conversation, the spec, its Tickets and agents live, the test evidence, and what it cost. **Abandon Order** stops an open one; on several repos, the repos that already merged stay merged, and its Dossier says which did.
- **Deleting an Order**: a finished or abandoned Order has a **Delete Order** button on its page and its row in the Orders list. It disappears from the factory, and its leftovers on your Mac (agent sandboxes, the factory's local branches for it in each of its repos, test evidence) are removed. Its PRs, issues and branches on GitHub stay, its cost still counts in your totals, and the factory's log keeps a note that it existed. Abandon an open Order first. Only the web page can delete, not Slack or Telegram.
- **Inbox**: everything waiting on you, from both sides. **All / Factory / Assistant** narrows it to one side; your browser remembers the choice.
- **Brain**: what the factory remembers. Read-only.
- **Assistant**: chat with your Assistant, see its digests, its schedules and watches, your to-dos and what it looked up. What it remembers is in **Memory**, on **Assistant settings**.
- **Skills**: extra know-how you give the agents, in two separate libraries. **Factory skills** (on **Factory settings**) are for the coding agents; **Assistant skills** (on **Assistant settings**) are for the Assistant.
  - Add one from a GitHub link, a folder or a zip, read every file, then switch it on. For a Factory skill, choose which agents get it. A new Skill stays off until you switch it on.
  - Files that run code are flagged. A Skill that runs code can't be an Assistant skill.
  - Updates never arrive by themselves: you see what changed, file by file, and approve it.
  - Each Run and each Assistant Task shows the Skills it used, with their versions.
- **Factory settings**: pretend or real agents and their sandbox image (**Agents**), spending limits, which model each agent uses, working hours, Claude for the factory, sandboxes, Diff check and the Factory skills. **Assistant settings**: the Assistant's model, GitHub, its MCP connections, the Assistant skills and its Memory. **General settings**: Slack, Telegram and Appearance, which both use. Choices that exist for trying the factory and for tests (**Pretend agents**, and the Assistant's **Canned** runtime) wait in a closed **For testing** fold. It opens by itself, and says so, while one of them is in use.

Press **⌘K** for the command menu and **?** for keyboard shortcuts.

### Slack

Connect it under **General settings → Slack**: the page walks you through making the Slack app and pasting its tokens. Then:

- **Mention the bot** with a request and `repo:owner/name` to start an Order. Repeat `repo:` for an Order that changes several repos. Each Order gets its own thread.
- **Answer and approve** in the thread, with buttons.
- `status?` shows what's going on. `ask …` or a direct message goes to the Assistant, with any images, audio or video on it (up to 25 MB); start it with `note` to save an Assistant note instead. An app made before the manifest gained `files:read` needs it added and the app reinstalled first: the Slack card says so.
- **The Assistant talks to you in your DM** with the bot: its morning digest, urgent news, and approvals for things you asked it elsewhere. The factory channel keeps only factory work.
- **Only you** can change anything. Set yourself as the owner with **Claim from Slack** on the Slack card: it shows a code to send the bot in a direct message. Anyone else who tries gets a polite no, and you get told who it was.

### Telegram

Telegram is mostly for the Assistant. For your Orders it only sends a short notice, with a link, when one has been stopped on you for a minute (a question, a cost cap, a failed Ticket); you answer on the web page or in Slack. Connect it under **General settings → Telegram** with a bot token from @BotFather, then pair your account by sending the bot `/pair <code>` with the code the card shows. After that, any message you send the bot is a question for the Assistant (a photo, file or video goes with it, up to 20 MB; start a message with `note` to save it as an Assistant note instead), and its answers, morning digest, urgent news and approval requests come back there. Schedules work there too: send `schedule every day at 9 …`, approve it with the button, and `schedules` lists yours; watches too (`watch … then tell me`, `watches`). `todo …` adds a to-do and `todos` lists the open ones, with **Done** and **Snooze** buttons. `list …` and `lists` keep your lists, with a tick button under each item. `skills` lists the Skill Library there and in Slack, read-only.

Telegram chats aren't end-to-end encrypted, so Telegram can read them.

### The Assistant

Ask it things on the Assistant page, in Slack, or in Telegram. It can search the web and, through the MCP connections you add on **Assistant settings** (Google's own Gmail, Calendar and Drive servers among them), read your mail, calendar and files. Connect **GitHub for the Assistant** there too, with a fine-grained token you make for it, and it searches and reads your issues and pull requests (comments, reviews, checks), reads files in your repos, and tells you which CI checks failed. Add an optional second token there (a classic one with only the `notifications` scope, since GitHub's notifications API takes no other kind) and it lists your GitHub notifications, puts review requests and mentions in the morning digest, and tells you once when a review is waiting on you. It **only reads**: if it wants to send something, comment on GitHub, open an issue or start an Order, that waits in your Inbox. A GitHub comment or issue you approve is posted exactly as shown, once, by the factory rather than the Assistant, and the Task links to it.

- **Digest:** every weekday at 08:00 it sends a summary of your day; every 30 minutes it checks for anything urgent.
- **Schedules:** have it do something later or regularly (once, daily, weekdays, chosen days, or monthly), for example `schedule every monday 8:00 summarise unread mail from my manager`, on the Assistant page, in Slack or in Telegram. On the Assistant page, **Edit** changes a schedule's Task, time, skip check or Send to in place: it keeps its number and its tracked values. If you ask it for something recurring, it tells you the line to send.
- **Tracked values:** a schedule that follows numbers (a fare, a rate, a count) keeps them. Each run's numbers are stored with the day, the next run gets the last 14 of each, so "since yesterday" comes from data, and the factory writes the change under the answer itself: "Tracked: TLV–BKK June $612 (−$38 since 17 Dec)". The schedule on the Assistant page shows each as a small chart with its values, and you can delete one there.
- **Watches:** have the factory tell you when something happens, checked on the heartbeat with no model: `watch mail from:dana@x.com subject:invoice then tell me` (a Gmail search), `watch github review_requested owner/repo then tell me` (a GitHub notification reason) or `watch calendar "interview" then tell me` (words in an event's title). Put an instruction after `then` instead of `tell me` and the Assistant works on each new item. Each waits for your approval in the Inbox; `watches` lists them, and the Assistant page's **Watches** section pauses, resumes and deletes them.
- **To-dos:** the action items it finds (in your mail, say, or the digest) go on your to-do list, and the answer says "Added 3 to-dos."; add your own with `todo …` on the Assistant page, in Slack or in Telegram, ending with a day if it has one (`todo call the bank friday`, `… tomorrow`, `… next week`, `… due 25 dec`). The **To-dos** tab, and `todos` in Slack or Telegram, show the open ones with **Done** and **Snooze** (tomorrow or next week); the morning digest lists them, overdue first.
- **Progress:** while it works you see what it's doing ("Reading Gmail (search_threads)"): a live line on the Assistant page, and in Slack and Telegram its "working on it" message changes in place until it says "Done in 2m 05s". On a long job it keeps a checklist ("2 of 5 done"). If it goes round in circles, it's stopped: the same lookup a third time is refused, and after 40 lookups it answers with what it has.
- **Activity:** every lookup it made, so you can check what it read.
- **Conversations:** a follow-up carries the earlier turns. In Slack, reply in the Task's thread; in Telegram, reply to an answer, or just write within 30 minutes of the last one (`/new` starts fresh); on the Assistant page, keep writing in the open chat (**New chat** starts another, and past ones reopen from **Past conversations**). A message sent while it's still working is queued and answered next. A scheduled run stands alone, but a reply to it continues from it.
- **Memory:** search what it remembers, forget things, or pause memory.
- **Facts:** short facts and standing instructions it gets with every question ("my manager is Dana", "answer in Hebrew"): send `remember …` on the Assistant page, in Slack or in Telegram, `facts` to list them and `forget fact 3` to remove one, or edit and reorder them in **Memory** on **Assistant settings**. When an answer turns up something worth keeping, it may ask "Remember this?" under the answer; nothing is kept until you tap **Remember**. Facts can end up in web searches and MCP calls, so keep secrets in Notes.
- **Notes:** keep notes for it (text with links, and images, audio or video) on the Notes tab, or send `note …` in Slack or Telegram. A search, yours or the Assistant's, matches words in a note's title, text, captions and attachment file names.
- **Lists:** named lists with no dates, kept with your notes: `list groceries: milk, eggs, bread` (on the Assistant page, in Slack or in Telegram) makes one or adds to it, and `list phones: kobi: 054…, bub: 052…` keeps `key: value` entries, a value exactly as typed. `list groceries` shows it (in Slack and Telegram with a tick button under each item), `list phones bub` one entry, `lists` all of them; `list groceries remove eggs`, `list clear groceries` (the ticked ones) and `list delete groceries` (after Delete / Keep) change them. On the Notes tab, **New list** makes one, with checkboxes, an editable table of entries, **Add item** and reordering. The Assistant reads them ("what's bub's number?") and may add to them when you ask; it never ticks, removes or deletes, and a value it would change waits for your **Yes**: "Change bub from 1234 to 0521112233 in phones?"
- **Proposed Skills:** press **Save as skill** under an answer on the Assistant page, or reply `save as skill` (or `save as skill flight-check`) in its Slack thread or to it in Telegram, and the Assistant drafts a Skill from your request and its answer. A schedule that has answered 5 times without a Skill asks once: "Save this schedule's request as a Skill?" with **Draft it** and **No**. The draft waits in your Inbox as a **Proposed Assistant Skill**, shown whole; **Approve** adds it to Assistant skills, enabled (and for a schedule offers to switch its text to "Use the <name> skill"), **Reject** drops it.
- **Skills:** add a Skill to **Assistant skills** on **Assistant settings**, enable it, and ask for it in plain words, such as "use the trip-planner skill". Each Task gets the Skills that were on when it started, read-only, and may read their files but nothing else on disk. Skills with scripts never reach it, since it has no shell. They are written next to its data folder (`<data folder>-skills`), and its container mounts that folder read-only.
- **MCP connections:** link it to other apps that offer an MCP server (a notes or task app, say) on **Assistant settings**. You see each tool the app offers and set it to off, ask first, or on.
- **Model:** it can use Claude, or a model running on your Mac with [Ollama](https://ollama.com), so what it reads never leaves the machine. On Claude it needs an Anthropic API key of its own, from the Claude Console, set on **Assistant settings → The Assistant's model** (or as `ASSISTANT_ANTHROPIC_API_KEY` in the env file). The card checks it with Claude before you save it.

It's kept apart from the coding agents and the factory's tokens. Its own tokens are held by a small **Assistant gateway** on your Mac, which makes every GitHub, MCP connection, Claude and web request for it, so the Assistant never sees them.

**Where it runs.** Choose on **Assistant settings → The Assistant's model**, under **Run the Assistant in**:

| Choice | What it means |
| --- | --- |
| **Docker container** (recommended) | It can't read your files (only its own data folder, and its Skills read-only) and can reach nothing on the network but its gateway. Build its image with `make assistant-image`, and again after updating the factory: if the image holds older code than the factory, it still runs, but the card says **Needs attention** and asks you to rebuild it. If Docker isn't running or the image is missing, the card says **Needs attention** and Tasks fail with that reason; it never quietly runs on your Mac instead. |
| **A process on this Mac** (the default) | A separate process with only its own settings. Needs no Docker. |

`ASSISTANT_ISOLATION=docker` (or `process`) in the settings file wins over the card.

---

## Setting up a repo for the factory

Each Target Repo gets a **Run Recipe** at `docs/agents/run-recipe.md`, written for you during Onboarding. You can edit it. Its sections:

| Section | What it tells the agents |
| --- | --- |
| `## Boot`, `## Seed`, `## Health check` | How to start the app, fill it with test data, and know it's up. The Verifier needs these. |
| `## Test` | The command that runs the tests, and its time limit. An Implementer can't finish while they fail. |
| `## Test (failed first)` | Optional: a command that reruns only the tests that failed last time, so a fix is checked quickly before the full run. |
| `## Warm`, `## Warm inputs` | Optional: a script that installs the dependencies (or builds a test database) once, into the repo's sandbox image, and the files it needs. Then each test run starts in seconds instead of installing everything again. |
| `## Diff check` | Limits and forbidden patterns, checked automatically before review. |
| `## Companions` | Optional: other repos whose apps this one needs running to be checked, and the port each listens on (`- kobikis/my-api: port 8000`). The Verifier starts them beside your app, each from its own main branch (or from the Order's branch when the Order changes that repo too); tests never do. |
| `## Required secrets` | The settings the app needs (like an API key). Agents get test values; a real value only when you approve it, for one step. |

The factory always reads these from your main branch, so a Ticket can't loosen its own checks.

**The repo's sandbox.** If your repo needs tools the factory's sandbox lacks (a database, a language version), add them in `.sandcastle/Dockerfile`, starting from the factory's own image:

```dockerfile
ARG FACTORY_BASE_IMAGE
FROM ${FACTORY_BASE_IMAGE}
USER root
RUN apt-get update && apt-get install -y --no-install-recommends postgresql
USER agent
```

The factory builds the image itself and rebuilds it when the file or the Warm step changes, and it adds its own safety steps at the end, which the file can't undo. **Rebuild** is on the repo's page in the Brain (Brain → Target Repos). If a build fails, the Inbox shows its log.

You can also type a **folder on your Mac** instead of `owner/name` once `FACTORY_LOCAL_REPOS_ROOT` is set in the settings file. If the folder isn't on GitHub, the factory works offline and hands you finished work as a branch in that folder to merge yourself.

---

## Costs and limits

Every Run reports what it cost, and you see totals per Order, per day and per month.

- **Per Run:** a Run that reaches **$5** is stopped.
- **Per Order:** an Order that reaches its cap pauses and asks whether to continue. When you approve the spec, the Inbox shows what a Ticket has cost on this repo lately. Type a cap there, or leave it empty and the factory sets one when the Tickets are cut (1.5 × the number of Tickets × that cost). With no history, or if you set a cap yourself, the cap stays as it is (**$20** by default). An Order on several repos is costed per repo: each repo's own cost per Ticket, summed, and its page shows what each repo cost.
- **Per month:** at **$300** no new work starts until you say so.
- **Working hours:** by default, no new Runs start on weekdays 09:00–19:00, so agents don't compete with you. Change or turn this off in Factory settings.
- **Your pause:** **Pause new Runs** in the command menu stops new work until you resume.

All of these are in **Factory settings**.

---

## Is it safe?

- **You approve every outbound step:** the spec, the merge, any real credentials, new decisions and lessons for the Brain, and anything the Assistant wants to send.
- **Agents never merge to main.** Only you can.
- **Agents work in locked-down containers:** no root, limited memory and processes, and no network except through the factory's gateway. The gateway adds the real Claude and GitHub tokens on the way out, so they never enter a container, and it allows only a short list of places.
- **The Assistant can run in its own locked-down container,** with no network but its gateway, so what it reads in mail or on the web can't reach your files or tokens.
- **Your keys and tokens stay in the macOS Keychain** (or your settings file), never in repos, containers or logs.
- **The web page needs your login** (`FACTORY_OWNER_TOKEN`, or Sign in with Google), even on your own Mac, because agents can reach it from their containers.
- **The factory picks up where it left off** after a crash or restart.

**Before you rely on it:** the automatic tests use fakes for Docker, GitHub, Slack and Claude. Expect rough edges on your first real Orders, and start with a repo that doesn't matter.

---

## When something looks wrong

| You see | What it means | What to do |
| --- | --- | --- |
| A Slack claim says "That claim didn't work" | The Slack card says why: the code expired, it was wrong, or no claim was running. | Start a new claim on the Slack card and DM the code within 10 minutes. |
| `Telegram refused long polling (409)` in the log | Another program is reading the bot's messages with the same token. Once, right after a restart, is normal. | If the Telegram card says so, revoke the token with @BotFather and connect the new one. |
| `The Telegram bot couldn't send …, after trying twice` | Telegram didn't answer, twice. | The Assistant page still has every answer. |
| `sandbox gateway refused this request` | An agent tried to reach somewhere it isn't allowed. | Usually fine. If your build needs that site, see "Sandbox network". |
| An Order is on hold | It reached its cost cap, or Claude's usage limit. | Answer the item in the Inbox. |
| A Run fails with "The factory has no Claude credential" | No API key on the Claude for the factory card or in the settings file. | Paste one on **Factory settings → Claude for the factory**, then retry. |
| The factory came back with pretend agents | Nothing chose real agents: no saved choice on **Factory settings → Agents** and nothing in the settings file. | Choose **Real agents** there, then **Restart now**. Your real Orders come back. |
| The Assistant's card says **Needs attention** about Docker | It's set to run in its container, but Docker isn't running or the image isn't built. | Start Docker Desktop, or run `make assistant-image`. Or choose **A process on this Mac**. |
| The Assistant's card says its image is older than the factory's code | The factory was updated since the image was built, so the Assistant may not understand some requests (a note, say). | Run `make assistant-image`, then save the card again (or restart the factory). |
| A Ticket failed 3 times | The agents couldn't get it right. | The Inbox offers **Retry** or **Take over**. |
| A Ticket "stopped early" | Two attempts in a row failed the same way (the same tests, the same conflict), so a third would too. | Read the reason in the Inbox, then **Retry anyway**, **Resolve the conflict** or **Take over**. |
| A sandbox image build failed | Your repo's `.sandcastle/Dockerfile` or its Warm step didn't build. | The Inbox item has the build log. Fix the file on main and press **Retry**, or use the base image for now. |
| `make real` says Docker isn't running | | Start Docker Desktop. |

---

## How it compares to the Open Factory Spec

Warp's [Open Factory Spec](https://www.warp.dev/open-source/open-factory-spec) is a file format for describing a software factory: its agents, a graph of stages with human gates, triggers, runners, scorers and benchmarks, all in version control. This factory is something else: a runtime with one fixed pipeline, set up through Settings and files in each repo. So it doesn't read or write that format.

Much of the same ground is covered under other names: one foreman starts all the work, human gates, secrets by name only, network limits, Skills and LLM judges. The factory goes further on cost limits, checks before review and recovery after a crash. An Order may change several repos, each merged through a Gate of its own. It has no declarable pipeline, no event triggers, no webhooks and no benchmarks. The point-by-point comparison is in [docs/open-factory-spec.md](docs/open-factory-spec.md).

---

## For developers

```sh
make check          # everything a change must pass: typecheck, unit tests, browser tests
make e2e E2E_PORT=3300   # browser tests on another port, if 3100 is taken
npm run test:unit   # unit tests only
```

`make dev` uses pretend agents and ignores your settings file. `make real` and the service read `~/.config/software-factory/env`.

The code is an npm workspaces monorepo:

| Folder | What's in it |
| --- | --- |
| `packages/foreman` | The Foreman: the brain of the factory, which runs Orders step by step. Every other part talks to it. |
| `apps/web` | The web page (Next.js), which also hosts the Foreman. |
| `packages/slack`, `packages/telegram` | The Slack and Telegram Surfaces. |
| `packages/agent-runner-sandcastle` | Runs real agents: Claude Code in Docker sandboxes, and the gateway. |
| `packages/assistant` | The Assistant (in its own process or container) and its gateway. |
| `packages/brain-git`, `packages/brain-mcp` | The Brain as a git folder, and a read-only view of it for agents. |
| `packages/repo-git`, `packages/tracker-github` | Git, GitHub Issues and pull requests. |
| `packages/secret-store-keychain` | Secrets in the macOS Keychain. |
| `packages/service` | Running the factory as an always-on service. |

---

## Reference

The details behind each topic, from how a step works to every setting, are in [docs/reference.md](docs/reference.md). The factory's own messages and the code's comments point to these topics by name:

- **Getting in:** [Owner login](docs/reference.md#owner-login) · [Sign in with Google](docs/reference.md#sign-in-with-google-optional)
- **Development:** [Development](docs/reference.md#development) · [Supply-chain guards](docs/reference.md#supply-chain-guards)
- **The UI:** [The UI shell](docs/reference.md#the-ui-shell) · [The command menu and keyboard shortcuts](docs/reference.md#the-command-menu-and-keyboard-shortcuts) · [The Orders page](docs/reference.md#the-orders-page) · [The Order page](docs/reference.md#the-order-page) · [Brain](docs/reference.md#brain) · [The Inbox](docs/reference.md#the-inbox)
- **Running Orders:** [Restarts](docs/reference.md#restarts) · [Real agent runner](docs/reference.md#real-agent-runner) · [Landing, refresh and conflict passes](docs/reference.md#landing-refresh-and-conflict-passes) · [Failure signatures](docs/reference.md#failure-signatures) · [Local repos](docs/reference.md#local-repos) · [Onboarding](docs/reference.md#onboarding) · [Repos that don't exist yet](docs/reference.md#repos-that-dont-exist-yet)
- **Checks before review:** [Finish check](docs/reference.md#finish-check) · [Diff check](docs/reference.md#diff-check) · [Touches](docs/reference.md#touches) · [Lenses](docs/reference.md#lenses) · [Evidence maps](docs/reference.md#evidence-maps)
- **Learning and watching:** [Retro](docs/reference.md#retro) · [Supervisor](docs/reference.md#supervisor)
- **Money and safety:** [Cost, caps and Settings](docs/reference.md#cost-caps-and-settings) · [Secrets per Run](docs/reference.md#secrets-per-run) · [Sandbox images](docs/reference.md#sandbox-images) · [Warm](docs/reference.md#warm-dependencies-and-a-template-database-in-the-image) · [Sandbox hardening](docs/reference.md#sandbox-hardening) · [Sandbox network](docs/reference.md#sandbox-network)
- **Connections:** [Connections](docs/reference.md#connections) · [Slack](docs/reference.md#slack) · [Telegram](docs/reference.md#telegram)
- **The Assistant:** [Assistant](docs/reference.md#assistant) · [MCP connections](docs/reference.md#mcp-connections) · [Scheduled Assistant Tasks](docs/reference.md#scheduled-assistant-tasks) · [Watches](docs/reference.md#watches) · [Assistant memory](docs/reference.md#assistant-memory)
- **Always on:** [Always-on service](docs/reference.md#always-on-service)
