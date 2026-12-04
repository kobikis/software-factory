#!/bin/sh
# Stops the factory's launchd service and removes its LaunchAgent. Keeps the env file and the logs.
#
#   packages/service/bin/uninstall.sh [--dry-run]
set -eu

dry_run=0
for arg in "$@"; do
  case $arg in
    --dry-run) dry_run=1 ;;
    -h | --help) sed -n '2,4s/^# \{0,1\}//p' "$0"; exit 0 ;;
    *) echo "usage: uninstall.sh [--dry-run]" >&2; exit 2 ;;
  esac
done

label=local.software-factory
launchctl=${SF_LAUNCHCTL:-launchctl}
domain="gui/$(id -u)"
plist="$HOME/Library/LaunchAgents/$label.plist"

if "$launchctl" print "$domain/$label" >/dev/null 2>&1; then
  if [ "$dry_run" = 1 ]; then
    echo "Would stop it: $launchctl bootout $domain/$label"
  else
    "$launchctl" bootout "$domain/$label"
    echo "Stopped $label."
  fi
fi

if [ -f "$plist" ]; then
  if [ "$dry_run" = 1 ]; then
    echo "Would remove $plist"
  else
    rm "$plist"
    echo "Removed $plist."
  fi
fi

echo "Kept $HOME/.config/software-factory/env and $HOME/Library/Logs/software-factory; delete them by hand if you want."
