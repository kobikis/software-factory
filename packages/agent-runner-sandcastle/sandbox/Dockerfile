# syntax=docker/dockerfile:1
FROM node:22-bookworm

# Install system dependencies
RUN apt-get update && apt-get install -y \
  git \
  curl \
  jq \
  && rm -rf /var/lib/apt/lists/*

# Install GitHub CLI
RUN curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
  | dd of=/usr/share/keyrings/githubcli-archive-keyring.gpg \
  && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
  | tee /etc/apt/sources.list.d/github-cli.list > /dev/null \
  && apt-get update && apt-get install -y gh \
  && rm -rf /var/lib/apt/lists/*

# Playwright with Chromium and its system libraries: the Verifier exercises the
# booted app with throwaway Playwright scripts, which require("playwright") from any folder.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright NODE_PATH=/usr/local/lib/node_modules
RUN npm install -g playwright@1.65.2 \
  && playwright install --with-deps chromium \
  && chmod -R a+rX /ms-playwright \
  && rm -rf /var/lib/apt/lists/*

# The factory's finish check: a Claude Code Stop hook that won't let an Implementer finish while the
# repo's tests fail. Root-owned managed settings, which a repo's own .claude/settings.json can't disable.
# finish-check.mjs isn't kept in this folder: the factory bundles it from packages/foreman/src into the
# build context each time it builds this image (finishCheckHookScript), and its contents are in the image's tag.
# The folder is made first: COPY --chmod would create it with the file's 644, which agent can't enter.
RUN install -d -m 755 /opt/factory
COPY --chmod=644 finish-check.mjs /opt/factory/finish-check.mjs
COPY <<'FINISH_CHECK_SETTINGS' /etc/claude-code/managed-settings.json
{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node /opt/factory/finish-check.mjs",
            "timeout": 1500
          }
        ]
      }
    ]
  }
}
FINISH_CHECK_SETTINGS

# --- Supply-chain guards (README "Supply-chain guards") ---
# The agent's global npm config: no version published under 3 days ago, and no dependency install
# scripts. A step below that needs one package's install script runs
# `npm rebuild --ignore-scripts=false <package>` after installing it.
RUN npm install -g npm@11.21.3
COPY <<'SANDBOX_NPMRC' /usr/local/etc/npmrc
# The Software Factory's npm defaults for agents. Installed by the sandbox image; don't edit.
# No version published under 3 days ago (npm 11.10+).
min-release-age=3
# No dependency install scripts. Run one package's with: npm rebuild --ignore-scripts=false <package>
ignore-scripts=true
SANDBOX_NPMRC
# --- End of supply-chain guards ---

# OpenAI's Codex, for the Second-vendor Reviewer (ADR-0024). `codex` on PATH is its native program, not npm's wrapper
# around it, so the SHA-256 recorded below covers what runs. A new version changes what it sends: try it against the
# sandbox gateway's rules (packages/agent-runner-sandcastle/src/openai-requests.ts) before raising this one.
RUN npm install -g @openai/codex@0.180.0 \
  && native="$(find /usr/local/lib/node_modules/@openai -path '*/vendor/*/bin/codex' -type f)" \
  && test -x "$native" \
  && ln -sf "$native" /usr/local/bin/codex \
  && codex --version \
  && rm -rf /root/.npm

# This repo's own toolchain (language runtimes, system packages) goes here.

# --- Sandbox hardening: keep this block after every root install ---
# tini runs as PID 1 and reaps the agent's orphaned processes, as `docker run --init` would (Sandcastle can't pass
# --init). util-linux's setpriv sets no_new_privs on every command the factory runs in the sandbox.
RUN apt-get update && apt-get install -y --no-install-recommends tini util-linux \
  && rm -rf /var/lib/apt/lists/*
# No setuid or setgid binaries: no Run needs one (the agent never uses su, sudo or newgrp, and Playwright starts
# Chromium without its setuid sandbox), and the build fails if one is left.
RUN find / -xdev -perm /6000 -type f -exec chmod a-s {} + \
  && test -z "$(find / -xdev -perm /6000 -type f)"
# --- End of sandbox hardening ---

# Build-args for UID/GID alignment: sandcastle docker build-image
# defaults these to the host user's UID/GID so image-built files
# and bind-mounted files share an owner without runtime chown.
ARG AGENT_UID=1000
ARG AGENT_GID=1000

# Rename the base image's "node" user to "agent" and align UID/GID.
RUN groupmod -o -g $AGENT_GID node && usermod -o -u $AGENT_UID -g $AGENT_GID -d /home/agent -m -l agent node
USER ${AGENT_UID}:${AGENT_GID}

# Install Claude Code CLI, one exact version: raise it here, on purpose, e.g. for a new model.
RUN curl -fsSL https://claude.ai/install.sh | bash -s 2.1.358

# Add Claude to PATH
ENV PATH="/home/agent/.local/bin:$PATH"

# Matt Pocock's skills: every factory Run starts with a /mattpocock-skills:<skill> prompt.
# Installed for the agent user, so Claude Code loads the plugin in every session. One exact commit (1.3.2): raise it here.
RUN git init --quiet /home/agent/.skills-marketplace \
  && cd /home/agent/.skills-marketplace \
  && git fetch --quiet --depth 1 https://github.com/mattpocock/skills 558baad362af1352fb24c7998d758ba15ed8d581 \
  && git checkout --quiet --detach FETCH_HEAD \
  && claude plugin marketplace add /home/agent/.skills-marketplace \
  && claude plugin install mattpocock-skills@mattpocock

# The commands the factory starts in every sandbox, where PATH finds them and their SHA-256, recorded as root after
# the last install. The factory's last stage checks every repo's image against this record (ADR-0018), so a repo's
# .sandcastle/Dockerfile can't replace one or put another first on PATH.
USER root
RUN for name in claude codex node setpriv tini; do \
    path="$(command -v "$name")" || { echo "$name is not on PATH" >&2; exit 1; }; \
    echo "$name $path $(sha256sum < "$path" | cut -d ' ' -f 1)"; \
  done > /opt/factory/commands
USER ${AGENT_UID}:${AGENT_GID}

WORKDIR /home/agent

# In worktree sandbox mode, Sandcastle bind-mounts the git worktree at the sandbox repo dir
# and overrides the working directory to it at container start. tini is PID 1 (see "Sandbox hardening").
ENTRYPOINT ["/usr/bin/tini", "--", "sleep", "infinity"]
