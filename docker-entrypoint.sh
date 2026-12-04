#!/bin/sh
# Hosts such as Railway mount volumes owned by root. Start as root only long enough to hand the data directory to the
# unprivileged node user, then drop privileges for good before starting Splinter.
set -e
DATA="${SPLINTER_DATA_DIR:-/data}"
if [ "$(id -u)" = "0" ]; then
  AUTH="$DATA/kiro-auth"
  mkdir -p "$AUTH"
  # kiro-cli keeps its sign-in in ~/.local/share/kiro-cli/data.sqlite3. Point that file at the volume so a sign-in
  # survives restarts and redeploys. Sign in with `splinter-kiro-login` (device flow), or seed it once below.
  KIRO_DATA=/home/node/.local/share/kiro-cli
  mkdir -p "$KIRO_DATA"
  ln -sfn "$AUTH/data.sqlite3" "$KIRO_DATA/data.sqlite3"
  # Optional one-time seed: KIRO_AUTH_SEED is base64 of a gzipped kiro-cli data.sqlite3 from a dedicated login
  # (never your everyday session). It is applied once per distinct value, so it never overwrites the refreshed session
  # on later restarts. Remove the variable after the first successful start.
  if [ -n "${KIRO_AUTH_SEED:-}" ]; then
    SEED_SHA=$(printf '%s' "$KIRO_AUTH_SEED" | sha256sum | cut -d' ' -f1)
    if [ "$(cat "$AUTH/.seed-sha256" 2>/dev/null)" != "$SEED_SHA" ]; then
      (umask 077; printf '%s' "$KIRO_AUTH_SEED" | base64 -d | gunzip > "$AUTH/data.sqlite3.new")
      rm -f "$AUTH/data.sqlite3-journal" "$AUTH/data.sqlite3-wal" "$AUTH/data.sqlite3-shm"
      mv "$AUTH/data.sqlite3.new" "$AUTH/data.sqlite3"
      printf '%s' "$SEED_SHA" > "$AUTH/.seed-sha256"
      echo '{"level":"info","msg":"kiro session seeded from KIRO_AUTH_SEED"}'
    fi
  fi
  chown -R node:node "$DATA" "$KIRO_DATA"
  chmod 0700 "$AUTH"
  exec setpriv --reuid=node --regid=node --init-groups env -u KIRO_AUTH_SEED HOME=/home/node "$@"
fi
exec "$@"
