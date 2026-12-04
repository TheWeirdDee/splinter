#!/bin/sh
# Sign the hosted Kiro CLI in once, without a browser on the host. Run inside the container (e.g. `railway ssh`):
#   splinter-kiro-login
# It prints a code and a URL; open the URL on any device, approve, and the session is stored on the data volume.
# Extra arguments pass through to `kiro-cli login` (e.g. --license pro --identity-provider <url> --region <region>).
set -e
if [ "$(id -u)" = "0" ]; then
  exec setpriv --reuid=node --regid=node --init-groups env HOME=/home/node PATH="/home/node/.local/bin:$PATH" \
    kiro-cli login --use-device-flow "$@"
fi
exec kiro-cli login --use-device-flow "$@"
