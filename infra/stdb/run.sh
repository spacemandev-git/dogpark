#!/usr/bin/env bash
# Runs SpacetimeDB and its Caddy front side by side. If either exits, both stop and the machine
# exits, so Fly restarts the pair rather than leaving a half-working machine.
set -uo pipefail

root="${STDB_ROOT:-/stdb}"
pids=()

stop() {
  for pid in "${pids[@]}"; do kill -TERM "$pid" 2>/dev/null || true; done
}
trap stop TERM INT

# [::]:3000 is dual-stack: 127.0.0.1 for Caddy, the 6PN IPv6 address for the API and `fly proxy`.
# The signing keys are generated on first start at these paths and reused from then on.
spacetime start \
  --non-interactive \
  --listen-addr "[::]:3000" \
  --data-dir "$root/data" \
  --jwt-priv-key-path "$root/keys/id_ecdsa" \
  --jwt-pub-key-path "$root/keys/id_ecdsa.pub" &
pids+=($!)

XDG_CONFIG_HOME=/tmp/caddy XDG_DATA_HOME=/tmp/caddy caddy run --config /etc/dogpark/Caddyfile --adapter caddyfile &
pids+=($!)

wait -n
status=$?
stop
wait
exit "$status"
