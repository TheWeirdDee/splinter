#!/bin/sh
# Hosts such as Railway mount volumes owned by root. Start as root only long enough to hand the data directory to the
# unprivileged node user, then drop privileges for good before starting Splinter.
set -e
DATA="${SPLINTER_DATA_DIR:-/data}"
if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA/kiro-auth"
  # kiro-cli keeps its sign-in in ~/.local/share/kiro-cli/data.sqlite3. Point that file at the volume so a one-time
  # `splinter-kiro-login` (device flow, no browser on the host) survives restarts and redeploys.
  KIRO_DATA=/home/node/.local/share/kiro-cli
  mkdir -p "$KIRO_DATA"
  ln -sfn "$DATA/kiro-auth/data.sqlite3" "$KIRO_DATA/data.sqlite3"
  chown -R node:node "$DATA" "$KIRO_DATA"
  chmod 0700 "$DATA/kiro-auth"
  exec setpriv --reuid=node --regid=node --init-groups env HOME=/home/node "$@"
fi
exec "$@"
