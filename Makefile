# Software Factory — common tasks. Run `make` (or `make help`) to list them.
# Everything here wraps npm scripts and the README's steps; nothing runs system-wide
# unless you ask for it with a `service-*` target.

SHELL := /bin/bash
.DEFAULT_GOAL := help

ENV_FILE      ?= $(HOME)/.config/software-factory/env
WEB           := @software-factory/web
SERVICE_LABEL := gui/$(shell id -u)/local.software-factory
SERVICE_LOG   := $(HOME)/Library/Logs/software-factory/service.log
E2E_PORT      ?= 3100
DEMO_NEW_REPO ?= you/onboarding-demo

##@ Setup

.PHONY: install
install: ## Install dependencies and the Playwright browser
	npm install
	npm run allowed-install-scripts
	@touch $(DEPS_STAMP)
	npx playwright install chromium

# Re-run npm install when the lockfile or a package.json changes (a pull can add a workspace package).
DEPS_STAMP := node_modules/.make-deps-stamp
$(DEPS_STAMP): package-lock.json package.json $(wildcard apps/*/package.json packages/*/package.json)
	npm install
	npm run allowed-install-scripts
	@touch $@

.PHONY: deps
deps: $(DEPS_STAMP)

.PHONY: env-file
env-file: ## Create the env file template (never overwrites an existing one)
	@if [ -f "$(ENV_FILE)" ]; then echo "$(ENV_FILE) already exists, left as is"; exit 0; fi; \
	mkdir -p "$$(dirname "$(ENV_FILE)")"; \
	umask 077; \
	printf '%s\n' \
	  '# Software Factory settings (KEY=value). Keep this file private (mode 600).' \
	  '# Pretend or real agents: choose on Factory settings → Agents. Set here, it wins and Settings shows it read-only.' \
	  '# make real always runs real agents.' \
	  '# FACTORY_AGENT_RUNNER=sandcastle' \
	  '# The factory builds the sandbox image every Run uses itself. To force one image for every Run instead (debugging):' \
	  '# FACTORY_SANDBOX_IMAGE=my-sandbox:1' \
	  '# Claude for the coding agents and the Supervisor: an Anthropic API key.' \
	  '# Make one in the Claude Console: https://platform.claude.com/settings/keys' \
	  '# Leave it empty to paste it on Factory settings → Claude for the factory instead; set here, it wins.' \
	  'ANTHROPIC_API_KEY=' \
	  'FACTORY_BRAIN_PATH=$(HOME)/factory-brain' \
	  '# Local repos (optional): the one folder a Target Repo typed as a path may be in, e.g. ~/PycharmProjects' \
	  '# FACTORY_LOCAL_REPOS_ROOT=$(HOME)/PycharmProjects' \
	  '# Slack (optional). Values set here win over the Slack card in General settings, which then cannot change them.' \
	  'SLACK_BOT_TOKEN=' \
	  'SLACK_APP_TOKEN=' \
	  'SLACK_FACTORY_CHANNEL=' \
	  '# The owner login to the UI: paste it on the login page. Keep it secret.' \
	  "FACTORY_OWNER_TOKEN=$$(openssl rand -hex 32)" \
	  '# Sign in with Google (optional; README "Owner login"): your own Web OAuth client, and who may sign in' \
	  '# GOOGLE_LOGIN_CLIENT_ID=' \
	  '# GOOGLE_LOGIN_CLIENT_SECRET=' \
	  '# FACTORY_ALLOWED_EMAILS=you@gmail.com' \
	  '# The address you open the UI at, e.g. your tailnet https URL (also links Slack to the UI)' \
	  '# FACTORY_UI_URL=http://localhost:3000' \
	  '# Where the UI listens: localhost (default) or tailscale' \
	  'FACTORY_BIND=localhost' \
	  'FACTORY_PORT=3000' \
	  > "$(ENV_FILE)"; \
	chmod 600 "$(ENV_FILE)"; \
	echo "Created $(ENV_FILE) — fill in ANTHROPIC_API_KEY (from the Claude Console) and the rest"

# Gone: the factory builds its sandbox images itself (ADR-0018). Kept so an old habit says so instead of failing.
.PHONY: image
image: ## Nothing to do: the factory builds its sandbox images itself
	@echo "Nothing to build: the factory builds its sandbox base image itself when real agents start (software-factory-sandbox:<hash>),"; \
	echo "and Runs wait until it's built. A failed build shows in the Inbox with its log and a Retry button."

# The Assistant's locked-down container (Assistant settings → the Assistant's model → Run the Assistant in).
# Built from the repo root, which it needs for the lockfile; packages/assistant/Dockerfile.dockerignore keeps the
# rest of the repo out. The factory runs it under this name only. Its label says which zone code it holds
# (scripts/assistant-zone-code.ts), so the factory can tell when the image is older than its own code.
ASSISTANT_IMAGE := software-factory-assistant
.PHONY: assistant-image
assistant-image: ## Build the Assistant's container image, for Run the Assistant in → Docker container
	@docker info >/dev/null 2>&1 || { echo "Docker isn't running: start Docker Desktop first"; exit 1; }
	code=$$(node scripts/assistant-zone-code.ts) && \
	DOCKER_BUILDKIT=1 docker build --label software-factory.assistant-code=$$code -t $(ASSISTANT_IMAGE) -f packages/assistant/Dockerfile .

##@ Run

.PHONY: dev
dev: deps ## Run the UI with canned agents at http://127.0.0.1:3000 (no tokens, no GitHub), whatever Factory settings → Agents says
	npm run dev

.PHONY: demo
demo: dev ## Same as dev

.PHONY: demo-onboarding
demo-onboarding: deps ## Canned agents, with one fake repo (DEMO_NEW_REPO) that needs Onboarding
	FACTORY_FAKE_NEW_REPOS=$(DEMO_NEW_REPO) npm run dev

.PHONY: real
real: deps ## Run the UI with real agents, using ~/.config/software-factory/env (spends real tokens)
	@test -f "$(ENV_FILE)" || { echo "Missing $(ENV_FILE): run 'make env-file' and fill it in"; exit 1; }
	@set -a; . "$(ENV_FILE)"; set +a; \
	[ -n "$$ANTHROPIC_API_KEY$$CLAUDE_CODE_OAUTH_TOKEN" ] || \
	  echo "No ANTHROPIC_API_KEY in $(ENV_FILE): paste an API key on Factory settings → Claude for the factory before starting real Runs (README \"Quick start\")"; \
	export FACTORY_AGENT_RUNNER=sandcastle; \
	[ -n "$$FACTORY_BRAIN_PATH" ] || echo "Note: FACTORY_BRAIN_PATH is unset, so the Brain lives in memory"; \
	if [ -n "$$FACTORY_SANDBOX_IMAGE" ]; then echo "Real agents on $$FACTORY_SANDBOX_IMAGE (FACTORY_SANDBOX_IMAGE) for every Run. Use a throwaway Target Repo."; \
	else echo "Real agents, in sandbox images the factory builds (Runs wait for the first build). Use a throwaway Target Repo."; fi; \
	npm run dev

.PHONY: build
build: deps ## Production build of the UI
	npm run build --workspace $(WEB)

.PHONY: start
start: build ## Production build, then serve it on 127.0.0.1
	npm run start --workspace $(WEB)

##@ Test

.PHONY: check
check: deps ## Typecheck + unit tests + end-to-end tests (what every ticket must pass)
	SF_E2E_PORT=$(E2E_PORT) npm run check

.PHONY: typecheck
typecheck: deps ## Typecheck every workspace
	npm run typecheck

.PHONY: test
test: deps ## Unit tests (Vitest)
	npm run test:unit

.PHONY: e2e
e2e: deps ## End-to-end tests (Playwright); override the port with E2E_PORT=...
	SF_E2E_PORT=$(E2E_PORT) npm run test:e2e

##@ Always-on service (macOS LaunchAgent)

.PHONY: service-preview
service-preview: ## Show what installing the service would do; changes nothing
	npm run service:install -- --dry-run

.PHONY: service-install
service-install: ## Build and install the LaunchAgent (starts at login, restarts on exit)
	npm run service:install

.PHONY: service-restart
service-restart: ## Restart the service (after editing the env file)
	launchctl kickstart -k $(SERVICE_LABEL)

.PHONY: service-status
service-status: ## Show whether the service is running and where it listens
	@launchctl print $(SERVICE_LABEL) 2>/dev/null | grep -E '^\s*(state|pid) =' || echo "Service not installed"
	@lsof -nP -iTCP:$${FACTORY_PORT:-3000} -sTCP:LISTEN 2>/dev/null || true

.PHONY: logs
logs: ## Follow the service log
	tail -f "$(SERVICE_LOG)"

.PHONY: service-uninstall
service-uninstall: ## Stop and remove the LaunchAgent (keeps the env file and logs)
	npm run service:uninstall

##@ Housekeeping

.PHONY: clean
clean: ## Remove build output and test reports
	rm -rf apps/web/.next coverage test-results playwright-report

.PHONY: help
help: ## List the targets
	@awk 'BEGIN {FS = ":.*## "} \
	  /^##@/ { printf "\n\033[1m%s\033[0m\n", substr($$0, 5); next } \
	  /^[a-zA-Z0-9_-]+:.*## / { printf "  \033[36m%-18s\033[0m %s\n", $$1, $$2 }' $(MAKEFILE_LIST)
	@echo
