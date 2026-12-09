# Agent map

The Software Factory: a Next.js UI plus a set of workspace packages that coordinate AI agents (PM, Implementer, Reviewer, Verifier) over a Target Repo's GitHub Issues. Node >=26, TypeScript, npm workspaces. macOS-first, but build and tests run on Linux.

## Where things are

- `apps/web/`: the Next.js UI and server. `apps/web/src/server/` holds server code; `apps/web/e2e/` holds Playwright tests.
- `packages/`: `foreman` (the coordinator), `agent-runner-sandcastle` (Docker sandboxes, including `sandbox/Dockerfile`), `assistant`, `brain-git`, `brain-mcp`, `repo-git`, `slack`, `telegram`, `supervisor-agent-sdk`, `tracker-file`, `tracker-github`, `secret-store-keychain`, `service`.
- Unit tests (Vitest) sit beside the code as `*.test.ts`; `vitest.config.ts` and `playwright.config.ts` are at the root.
- Docs: `GLOSSARY.md` (domain terms, use them), `docs/adr/` (decisions), `docs/reference.md`, `README.md`, `CONTRIBUTING.md`. Agent config: `docs/agents/`.

## Commands

- Install: `npm ci && npm run allowed-install-scripts` (or `make install`, which also installs the Playwright browser).
- Typecheck: `npm run typecheck`
- Unit tests: `npm run test:unit`
- End-to-end tests: `SF_E2E_PORT=3100 npm run test:e2e` (builds the UI and starts its own server)
- Everything CI runs: `npm run check`
- Build: `npm run build --workspace @software-factory/web`
- Dev UI with canned agents: `make dev` (http://127.0.0.1:3000)
- There is no linter; the typecheck is the static check.

## Don't touch

- `.npmrc` supply-chain guards (`min-release-age`, `ignore-scripts`). A package that needs an install script goes through `allow-scripts[]` and `scripts/allowed-install-scripts.ts`.
- The finish-check hook and managed settings, and the supply-chain and hardening blocks, in `.sandcastle/Dockerfile` and `packages/agent-runner-sandcastle/sandbox/Dockerfile`.
- Never create `.sandcastle/.env`; the factory passes secrets itself.
- Never commit secrets, `~/.config/software-factory/env`, or a real Brain.
- Tests use fakes only: no real Claude, Docker, Slack, Telegram or GitHub calls.
