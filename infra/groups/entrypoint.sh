#!/usr/bin/env bash
# Boot of dogpark-groups, as root: check this is the only machine, prepare the volume, then run
# everything as `node` (uid 1000), the user the published image runs as.
set -euo pipefail

node /usr/local/lib/dogpark/single-machine.mjs

data="${DATA_DIR:-/data}"
mkdir -p "$data"
# A new Fly volume is mounted owned by root; the host needs it owned by uid 1000. Taken once, so
# later boots don't walk the blobs.
if [ "$(stat -c %u "$data")" != "1000" ]; then
  chown -R 1000:1000 "$data"
fi

# Maintenance: with this file on the volume the machine boots without the host, so a restore can
# replace the data directory over `fly ssh console` (infra/groups/README.md, "Restore").
if [ -f "$data/.maintenance" ]; then
  echo "maintenance: $data/.maintenance exists, so the group host is not started. Remove it and restart the machine."
  exec sleep infinity
fi

export HOME=/home/node
exec setpriv --reuid=node --regid=node --init-groups -- /usr/local/bin/dogpark-groups-run
