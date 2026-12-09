# Run Recipe

The factory UI, run with canned agents and fakes: no tokens, no GitHub, no Docker.

## Boot

```sh
npm ci
npm run allowed-install-scripts
npm run build --workspace @software-factory/web
FACTORY_BRAIN_PATH="$(mktemp -d)/brain" FACTORY_DATA_DIR="$(mktemp -d)" \
  FACTORY_OWNER_TOKEN=dev-owner-token FACTORY_CONNECTION_SECRETS=memory \
  FACTORY_CODING_HOURS=off FACTORY_FAKE_DOCKER=unreachable \
  npm run start --workspace @software-factory/web -- --port 3000
```

It listens on port 3000 (127.0.0.1). Log in on the login page by pasting the value of `FACTORY_OWNER_TOKEN`. `npm run dev` also works (it takes the same variables) but is slower.
The Brain must be a git repo or an absent path; a fresh temp path is fine. No dependency needs its install script, so none is rebuilt.

## Seed

None. The UI starts empty and runs canned agents. `FACTORY_FAKE_NEW_REPOS=kobikis/onboarding-e2e` adds one fake repo that needs onboarding.

## Health check

```sh
curl -fsS http://127.0.0.1:3000/ -o /dev/null
```

Wait up to 3 minutes after starting (the build is the slow part).

## Required secrets

- `FACTORY_OWNER_TOKEN`: the owner's login token for the UI. Any random string works for dev, e.g. `openssl rand -hex 32`.

## Test

```sh
npm ci && npm run allowed-install-scripts && npm run typecheck && npm run test:unit
```

This leaves out the Playwright end-to-end tests (`npm run test:e2e`), which build the UI and start a server; run them for UI changes.
