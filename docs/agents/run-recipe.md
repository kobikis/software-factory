# Run Recipe

How a Verifier boots the factory UI in the sandbox: production build, pretend (canned) agents, every
outside service faked, and all state in a temp folder. On loopback with no `FACTORY_OWNER_TOKEN`, the
UI needs no login (`apps/web/src/server/owner-auth.ts`). Node 26 is at `/opt/node26/bin` in the sandbox
(`.sandcastle/Dockerfile`; PATH's `node` stays the base image's Node 22), so each block puts it first on PATH.

## Boot

```sh
export PATH="/opt/node26/bin:$PATH"
# The Brain is a git repo the server commits to: give git an identity for this shell only.
export GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_0=user.name GIT_CONFIG_VALUE_0=Factory GIT_CONFIG_KEY_1=user.email GIT_CONFIG_VALUE_1=factory@example.invalid
npm ci
npm run allowed-install-scripts
export SF_STATE="$(mktemp -d)"
export FACTORY_BRAIN_PATH="$SF_STATE/brain" FACTORY_DATA_DIR="$SF_STATE/state" ASSISTANT_DATA_DIR="$SF_STATE/assistant"
export FACTORY_CONNECTION_SECRETS=memory FACTORY_FAKE_SLACK=1 FACTORY_FAKE_TELEGRAM=1 TELEGRAM_BOT_TOKEN=
export FACTORY_FAKE_DOCKER=unreachable FACTORY_FAKE_CLAUDE_CHECK=1 FACTORY_CODING_HOURS=off
npm run build --workspace @software-factory/web
npm run start --workspace @software-factory/web -- --port 3000 > "$SF_STATE/server.log" 2>&1 &
```

The UI listens on http://127.0.0.1:3000 (loopback only). Install takes about 3 minutes and the build
under a minute. Leave `FACTORY_AGENT_RUNNER` unset: `sandcastle` (real agents) needs Docker and an
owner token. For an Order that needs Onboarding, also export `FACTORY_FAKE_NEW_REPOS=you/onboarding-demo`
before starting.

## Seed

None. The UI starts empty; start Orders from the UI (press N, any request, a repo such as `you/demo`)
and the pretend agents move them along.

The Assistant runs on canned answers here; it looks things up only on cue (the list is in
`docs/reference.md`, "By default the Assistant is canned"). To check a note lookup, create a note on
`/assistant?tab=notes`, ask the Assistant `recall notes: <a word from it>`, and see the note's title,
text (with its links as links) and attachment names in the answer; its "What it looked up" link shows the lookup in Activity as
`Note recall “<words>”: N results`.

## Health check

```sh
curl -sf http://127.0.0.1:3000/ -o /dev/null
```

Retry every 2 seconds for up to 60 seconds after the start command; it answers within a few seconds
of `next start`. If it never does, read `$SF_STATE/server.log`.

## Required secrets

None. Pretend agents and the fakes call no outside service.

## Test

```sh
export PATH="/opt/node26/bin:$PATH"
export GIT_CONFIG_COUNT=3 GIT_CONFIG_KEY_0=user.name GIT_CONFIG_VALUE_0=Factory GIT_CONFIG_KEY_1=user.email GIT_CONFIG_VALUE_1=factory@example.invalid GIT_CONFIG_KEY_2=init.defaultBranch GIT_CONFIG_VALUE_2=main
npm ci && npm run allowed-install-scripts && npm run typecheck && npm run test:unit
```

Typecheck and unit tests, about 6 minutes from a fresh clone (most of it `npm ci`). The end-to-end
tests (`npm run test:e2e`) are left out: they take longer than the time limit in one sandbox, so CI runs
them, in 4 shards, on every PR. The git settings are for the tests' temp repos, set for this command only.
