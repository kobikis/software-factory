# Software Factory

A personal system that turns a request into merged code. See `GLOSSARY.md` for the domain language and `docs/adr/` for the decisions behind it.

## Development

Requires Node 26 and npm 11. The repo is an npm-workspaces monorepo:

- `packages/foreman`: the Foreman. One command interface (`execute`) and one event stream (`subscribe`), plus the ports it depends on (agent runner, tracker, Brain store, clock, event log) and an in-memory fake for each (`@software-factory/foreman/fakes`).
- `apps/web`: the factory UI, a Next.js Surface. It hosts the Foreman in its server process, forwards commands to it over `POST /api/commands`, and streams its events over Server-Sent Events at `/api/events`. It holds no business logic.

```sh
npm install
npx playwright install chromium   # once, for the end-to-end tests

npm run check       # typecheck + unit tests (Vitest) + end-to-end tests (Playwright); `npm test` is the same
npm run typecheck   # every workspace
npm run test:unit   # Vitest, through the Foreman's command/event seam
npm run test:e2e    # Playwright: builds and starts the UI on port 3100 against a Foreman wired to fakes
npm run dev         # the UI at http://localhost:3000, with in-memory fakes behind the Foreman
```
