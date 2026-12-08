#!/usr/bin/env bash
# Boot of dogpark-stdb, as root: prepare the volume, then run everything as `spacetime`.
set -euo pipefail

root="${STDB_ROOT:-/stdb}"

# A new Fly volume is mounted owned by root. Take it once; later boots find it already ours, so a
# large data directory is not walked on every start.
if [ "$(stat -c %u "$root")" != "$(id -u spacetime)" ]; then
  chown -R spacetime:spacetime "$root"
fi
install -d -o spacetime -g spacetime -m 0755 "$root/data"
install -d -o spacetime -g spacetime -m 0700 "$root/keys"

if [ ! -f "$root/data/config.toml" ]; then
  install -o spacetime -g spacetime -m 0644 /etc/dogpark/stdb-config.toml "$root/data/config.toml"
fi

# Maintenance: with this file on the volume the machine boots without SpacetimeDB, so its data
# directory can be copied or replaced over `fly ssh console` (infra/README.md, "Backups").
if [ -f "$root/.maintenance" ]; then
  echo "maintenance: $root/.maintenance exists, so SpacetimeDB is not started. Remove it and restart the machine."
  exec sleep infinity
fi

export HOME=/home/spacetime
exec setpriv --reuid=spacetime --regid=spacetime --init-groups -- /usr/local/bin/dogpark-stdb-run
