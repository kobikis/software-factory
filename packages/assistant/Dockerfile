# syntax=docker/dockerfile:1
# The Assistant's container image (ADR-0004, amendment; README "Run the Assistant in its container").
# Build it with `make assistant-image`, from the repo root: it needs the lockfile.
# What goes in is the Assistant's own code (its zone, and the few files beside it the zone imports) and its
# runtime dependencies, nothing else: no git, no gh, no curl, no shell tools beyond the base image's, and none
# of the factory's code, the Assistant gateway's included. Packages/assistant/Dockerfile.dockerignore keeps the
# rest of the repo out of the build. The factory runs it locked down (assistant-container.ts): non-root, a
# read-only root, every capability dropped, no new privileges, on an internal network whose only way out is
# the Assistant gateway on the Mac.

# --- Build: the Assistant's runtime dependencies, as package-lock.json pins them ---
FROM node:26.3.1-bookworm-slim AS dependencies

# --- Supply-chain guards (README "Supply-chain guards") ---
# The repo's own npm settings, .npmrc: no version published under 3 days ago, no dependency install scripts.
RUN npm install -g npm@11.21.3
COPY .npmrc /src/.npmrc
# --- End of supply-chain guards ---

WORKDIR /src
# The lockfile and every workspace's package.json (npm ci checks them against the lockfile); no other file.
COPY package.json package-lock.json ./
COPY apps/ apps/
COPY packages/ packages/
# Only the Assistant's own dependencies, without dev ones, with no install scripts. The workspace links go:
# the Assistant's zone never imports the factory (trust-zone.test.ts).
RUN npm ci --omit=dev --ignore-scripts --workspace=@software-factory/assistant --include-workspace-root=false \
  && rm -rf node_modules/@software-factory node_modules/.bin

# --- The image ---
FROM node:26.3.1-bookworm-slim

# No setuid or setgid binaries: nothing in the container needs one, and the build fails if one is left.
RUN find / -xdev -perm /6000 -type f -exec chmod a-s {} + \
  && test -z "$(find / -xdev -perm /6000 -type f)"

WORKDIR /app
COPY --from=dependencies /src/node_modules /app/node_modules
COPY packages/assistant/package.json /app/packages/assistant/package.json
# The zone and the files beside it it imports; the ignore file leaves out the factory's side, the gateway and the tests.
COPY packages/assistant/src /app/packages/assistant/src

# Never root. The factory runs it as the owner's uid:gid, so its one writable folder (its data) is the owner's.
USER node

# Node runs the TypeScript as it is. The factory gives the command itself (assistant-container.ts), and the
# relay to the gateway runs `node -e` in this same image.
CMD ["node", "/app/packages/assistant/src/zone/main.ts"]
