# Software Factory

A personal system that turns a request into merged code. See `GLOSSARY.md` for the domain language and `docs/adr/` for the decisions behind it.

## Development

Requires Node 26 and npm 11. The repo is an npm-workspaces monorepo:

- `packages/foreman`: the Foreman. One command interface (`execute`) and one event stream (`subscribe`), plus the ports it depends on (agent runner, tracker, Brain store, clock, event log) and an in-memory fake for each (`@software-factory/foreman/fakes`).
- `packages/slack`: the Slack Surface (Bolt, Socket Mode). It turns mentions and "status?" messages into Foreman calls and Foreman events into thread messages. `@software-factory/slack/fakes` runs the same Bolt wiring against an in-memory Slack.
- `packages/tracker-github`: the real Tracker, on GitHub Issues through the `gh` CLI. Native issue dependencies for blocking, with a `Blocked by: #n` body line as the fallback. The Tracker contract (`@software-factory/foreman/testing`) runs against it with a fake GitHub by default.
- `apps/web`: the factory UI, a Next.js Surface. It hosts the Foreman in its server process, forwards commands to it over `POST /api/commands`, and streams its events over Server-Sent Events at `/api/events`. At startup it attaches the Slack Surface to the same Foreman. It holds no business logic.

```sh
npm install
npx playwright install chromium   # once, for the end-to-end tests

npm run check       # typecheck + unit tests (Vitest) + end-to-end tests (Playwright); `npm test` is the same
npm run typecheck   # every workspace
npm run test:unit   # Vitest, through the Foreman's command/event seam
npm run test:e2e    # Playwright: builds and starts the UI on port 3100 against a Foreman wired to fakes
npm run dev         # the UI at http://localhost:3000, with in-memory fakes behind the Foreman
```

The GitHub tracker's contract test against real GitHub is off by default. It creates issues, labels, a branch and a pull request, so give it a throwaway repo (never this one):

```sh
gh repo create <you>/sf-tracker-test --private --add-readme
SF_GITHUB_CONTRACT_REPO=<you>/sf-tracker-test npx vitest run packages/tracker-github
gh repo delete <you>/sf-tracker-test --yes   # needs: gh auth refresh -s delete_repo
```

### Slack

The UI server connects to Slack over Socket Mode (no public URL) when all three variables are set:

- `SLACK_BOT_TOKEN`: the bot token (`xoxb-…`). Bot scopes: `app_mentions:read`, `chat:write`, `channels:history`, `groups:history`, `im:history`.
- `SLACK_APP_TOKEN`: an app-level token (`xapp-…`) with `connections:write`.
- `SLACK_FACTORY_CHANNEL`: the channel id where Orders started in the UI get their thread. Invite the bot to it.

Subscribe the app to the `app_mention`, `message.channels`, `message.groups` and `message.im` bot events. Then mention the bot with a request and `repo:owner/name` to start an Order, or say `status?`.

The end-to-end tests set `FACTORY_FAKE_SLACK=1` instead, which runs the same Slack Surface on a fake Slack reachable at `/api/fake-slack`.
