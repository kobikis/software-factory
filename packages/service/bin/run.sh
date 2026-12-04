#!/bin/sh
# Starts the factory: the UI server, which hosts the Foreman and attaches the Slack Surface (ADR-0008).
# launchd runs this through the LaunchAgent that install.sh writes; it also works by hand.
#
# Settings come from the owner's env file (default ~/.config/software-factory/env, override with
# SF_ENV_FILE), read as shell `KEY=value` lines:
#   FACTORY_BIND   localhost (default) | tailscale | a loopback or this Mac's Tailscale IP
#   FACTORY_PORT   default 3000
#   FACTORY_OWNER_TOKEN   the owner's login (install.sh generates it); required beyond loopback
#   SLACK_BOT_TOKEN, SLACK_APP_TOKEN, SLACK_FACTORY_CHANNEL   the Slack Surface (Socket Mode)
set -eu

repo=$(cd "$(dirname "$0")/../../.." && pwd)
env_file=${SF_ENV_FILE:-"$HOME/.config/software-factory/env"}

if [ -f "$env_file" ]; then
  set -a
  # shellcheck disable=SC1090
  . "$env_file"
  set +a
fi

# Refuses all-interfaces, LAN and public addresses. Exiting non-zero makes launchd retry in 10 s,
# which also covers login before Tailscale is up.
host=$(node "$repo/packages/service/src/cli.ts" bind-address)
port=${FACTORY_PORT:-3000}
next=${SF_NEXT_BIN:-"$repo/node_modules/.bin/next"}

# The server refuses to serve beyond loopback, or with real agents, without FACTORY_OWNER_TOKEN.
export FACTORY_LISTEN_HOST="$host"

cd "$repo/apps/web"
case $host in *:*) url_host="[$host]" ;; *) url_host=$host ;; esac
echo "software-factory: starting the UI on http://$url_host:$port ($(date))"
exec "$next" start -H "$host" -p "$port"
