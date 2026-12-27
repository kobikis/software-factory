# Agent map

The Software Factory: a Next.js UI that hosts the Foreman, which moves an owner's Orders through
grilling, spec, Tickets, building, verifying and merge, with agents in Sandcastle Docker sandboxes.
Start with `README.md` ("How it works"), `GLOSSARY.md` and `docs/adr/`; `docs/reference.md` is the
full reference (its "Development" section lists every package).

## Where things live

- `apps/web/`: the UI (Next.js 16). Pages and API routes in `apps/web/src/app/`, server code
  (Foreman wiring, auth, fakes) in `apps/web/src/server/`, UI components in `apps/web/src/components/`.
- `packages/foreman/`: the Foreman, its ports and an in-memory fake for each. Most domain logic is here.
- `packages/*/`: one adapter per port (`agent-runner-sandcastle`, `tracker-github`, `tracker-file`,
  `repo-git`, `brain-git`, `brain-mcp`, `secret-store-keychain`, `slack`,
  `supervisor-agent-sdk`) and the macOS service (`service`). The Assistant moved to kobikis/qbot.
- `packages/benchmark/`: the Benchmark's command line (`npm run benchmark`), apart from the live factory. Its `run`
  spends the owner's money, so only the owner starts one; `run --pretend` is free. Real tasks
  live only in the owner's Brain: never put one in this repo.
- Unit tests: `*.test.ts` beside the code (`packages/*/src`, `apps/*/src`, `scripts/`), run by Vitest.
- End-to-end tests: `apps/web/e2e/*.spec.ts`, run by Playwright (`playwright.config.ts`), against a
  built UI on port 3100 wired to fakes.
- Docs: `README.md`, `docs/reference.md`, `docs/adr/`, `docs/research/`, `GLOSSARY.md`.

## Commands

Node 26 and npm 11. In a factory sandbox Node 26 is at `/opt/node26/bin` and PATH's `node` is Node 22:
run `export PATH="/opt/node26/bin:$PATH"` first (never replace `/usr/local/bin/node`). `make help` lists everything.

```sh
npm ci                              # install (the repo's .npmrc runs no dependency install scripts)
npm run allowed-install-scripts     # the install scripts .npmrc allows (none today)
npm run typecheck                   # tsc in every workspace; there is no separate linter
npm run test:unit                   # Vitest, about 2-3 minutes
npm run test:e2e                    # Playwright: builds the UI and runs ~220 tests in ~55 spec files; slow (CI shards it 4 ways)
npm run build --workspace @software-factory/web   # production build of the UI
npm run dev                         # the UI at http://127.0.0.1:3000 with pretend agents
```

Tests make commits in temp git repos: git needs `user.name`, `user.email` and `init.defaultBranch=main`.
`npm run check` (= `npm test`) is typecheck + unit + e2e: what CI runs on every PR.

## Don't touch

- `.npmrc`'s supply-chain guards (`min-release-age`, `ignore-scripts`): add an `allow-scripts[]` line
  with a reason only if a package truly needs its install script.
- `packages/agent-runner-sandcastle/sandbox/Dockerfile`'s finish check, supply-chain guards and
  sandbox hardening blocks: every factory Run's sandbox is built from it.
- Accepted ADRs in `docs/adr/`: record a new decision as a new ADR that supersedes the old one.
- The owner's env file (`~/.config/software-factory/env`), Keychain and `FACTORY_BRAIN_PATH`: tests and
  dev runs use temp folders and in-memory secrets, never these.
- Never add a test that calls real Claude, GitHub, Slack, Google or Docker: use the fakes.
