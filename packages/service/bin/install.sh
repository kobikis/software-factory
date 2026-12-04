#!/bin/sh
# Installs the factory as a per-user launchd service (a LaunchAgent) on this Mac: it starts at login
# and restarts whenever it exits. The owner runs this by hand; nothing else in the repo calls it.
#
#   packages/service/bin/install.sh [--dry-run] [--no-build]
#
#   --dry-run    print what would happen and the LaunchAgent plist; change nothing
#   --no-build   skip `npm run build` of the UI (use when it is already built)
#
# Rerunning it reinstalls: the running service is stopped and the new definition loaded.
set -eu

usage() { sed -n '2,10s/^# \{0,1\}//p' "$0"; }
die() { echo "install.sh: $*" >&2; exit 1; }

dry_run=0
build=1
for arg in "$@"; do
  case $arg in
    --dry-run) dry_run=1 ;;
    --no-build) build=0 ;;
    -h | --help) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
  esac
done

[ "$(uname -s)" = Darwin ] || die "launchd services are macOS only"

repo=$(cd "$(dirname "$0")/../../.." && pwd)
label=local.software-factory
launchctl=${SF_LAUNCHCTL:-launchctl}
domain="gui/$(id -u)"
agents_dir="$HOME/Library/LaunchAgents"
plist="$agents_dir/$label.plist"
log_dir="$HOME/Library/Logs/software-factory"
log_file="$log_dir/service.log"
env_file="$HOME/.config/software-factory/env"

command -v node >/dev/null 2>&1 || die "node is not on PATH"

# launchd starts jobs with a bare PATH, so carry over where this shell finds the factory's tools.
service_path=""
add_path() {
  case ":$service_path:" in
    *":$1:"*) ;;
    *) service_path=${service_path:+$service_path:}$1 ;;
  esac
}
for tool in node npm git gh claude docker; do
  found=$(command -v "$tool" 2>/dev/null) && add_path "$(dirname "$found")"
done
for dir in /opt/homebrew/bin /usr/local/bin /usr/bin /bin /usr/sbin /sbin; do add_path "$dir"; done

plist_xml=$(node "$repo/packages/service/src/cli.ts" launch-agent \
  --label "$label" \
  --launcher "$repo/packages/service/bin/run.sh" \
  --working-directory "$repo" \
  --path "$service_path" \
  --log-file "$log_file")

if [ "$dry_run" = 1 ]; then
  [ "$build" = 1 ] && echo "Would build the UI: npm run build --workspace @software-factory/web"
  echo "Would create $log_dir"
  if [ ! -f "$env_file" ]; then
    echo "Would create $env_file (mode 600) for FACTORY_BIND, FACTORY_PORT, a fresh FACTORY_OWNER_TOKEN and Slack tokens"
  elif ! grep -q '^FACTORY_OWNER_TOKEN=.' "$env_file"; then
    echo "Would add a fresh FACTORY_OWNER_TOKEN to $env_file"
  fi
  echo "Would write $plist:"
  echo "$plist_xml"
  echo "Would load it: $launchctl bootstrap $domain $plist"
  exit 0
fi

if [ "$build" = 1 ]; then
  echo "Building the UI..."
  (cd "$repo" && npm run build --workspace @software-factory/web)
fi

mkdir -p "$agents_dir" "$log_dir" "$(dirname "$env_file")"

if [ ! -f "$env_file" ]; then
  (
    umask 077
    cat >"$env_file" <<'EOF'
# software-factory service settings, read by packages/service/bin/run.sh as shell KEY=value lines.
# Restart the service after editing: launchctl kickstart -k gui/$(id -u)/local.software-factory

# Where the UI listens: localhost (default; expose it to your tailnet with `tailscale serve`),
# tailscale (this Mac's Tailscale IP), or a loopback / Tailscale IP. Anything else is refused.
FACTORY_BIND=localhost
FACTORY_PORT=3000

# Slack Surface over Socket Mode (outbound only, no public URL). Set all three, or none.
# SLACK_BOT_TOKEN=xoxb-...
# SLACK_APP_TOKEN=xapp-...
# SLACK_FACTORY_CHANNEL=C...
EOF
  )
  chmod 600 "$env_file"
  echo "Created $env_file: add your Slack tokens there."
fi

# The owner's login to the UI (README "Owner login"). Agents can reach the server from their sandboxes,
# so it refuses to serve beyond loopback, or with real agents, without one.
if ! grep -q '^FACTORY_OWNER_TOKEN=.' "$env_file"; then
  command -v openssl >/dev/null 2>&1 || die "openssl is needed to generate FACTORY_OWNER_TOKEN"
  printf '%s\n' \
    "# The owner's login to the UI: paste it on the login page. Keep it secret." \
    "FACTORY_OWNER_TOKEN=$(openssl rand -hex 32)" >>"$env_file"
  chmod 600 "$env_file"
  echo "Added FACTORY_OWNER_TOKEN to $env_file: paste it on the UI's login page."
fi

printf '%s\n' "$plist_xml" >"$plist"
plutil -lint -s "$plist" || die "generated plist is invalid: $plist"

if "$launchctl" print "$domain/$label" >/dev/null 2>&1; then
  echo "Stopping the running service..."
  "$launchctl" bootout "$domain/$label" || true
  tries=0
  while "$launchctl" print "$domain/$label" >/dev/null 2>&1 && [ "$tries" -lt 10 ]; do
    sleep 1
    tries=$((tries + 1))
  done
fi
"$launchctl" bootstrap "$domain" "$plist"

cat <<EOF
Installed $label. It is starting now and will start at every login.
  Logs:     $log_file
  Settings: $env_file
  Status:   launchctl print $domain/$label
  Restart:  launchctl kickstart -k $domain/$label
  Remove:   $repo/packages/service/bin/uninstall.sh
EOF
