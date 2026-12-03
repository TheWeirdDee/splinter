#!/bin/sh
# Hosts such as Railway mount volumes owned by root. Start as root only long enough to hand the data directory to the
# unprivileged node user, then drop privileges for good before starting Splinter.
set -e
DATA="${SPLINTER_DATA_DIR:-/data}"
if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA"
  chown -R node:node "$DATA"
  exec setpriv --reuid=node --regid=node --init-groups env HOME=/home/node "$@"
fi
exec "$@"
