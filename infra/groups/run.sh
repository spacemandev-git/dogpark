#!/usr/bin/env bash
# Runs the group host, its console and Caddy side by side. If any of them exits, all stop and the
# machine exits, so Fly restarts the set rather than leaving a host without its front (or the
# reverse). On SIGTERM each finishes the requests under way (the host within 30s).
set -uo pipefail

: "${PUBLIC_URL:?PUBLIC_URL must be set (https://groups.dogpark.space)}"
: "${HANDLE_DOMAIN:?HANDLE_DOMAIN must be set (.groups.dogpark.space)}"
host_port="${HOST_PORT:-2600}"
console_port="${CONSOLE_PORT:-2601}"
pids=()

stop() {
  for pid in "${pids[@]}"; do kill -TERM "$pid" 2>/dev/null || true; done
}
trap stop TERM INT

# The host reads its whole configuration from the environment (docs/reference/config.md upstream).
PORT="$host_port" group-host &
pids+=($!)

# adapter-node reads HOST, PORT, ORIGIN and BODY_SIZE_LIMIT; the console asks the host at GROUP_HOST.
# BODY_SIZE_LIMIT is at least the host's BLOB_UPLOAD_LIMIT, or the console refuses an upload the
# host would take.
HOST=127.0.0.1 \
  PORT="$console_port" \
  ORIGIN="$PUBLIC_URL" \
  GROUP_HOST="http://127.0.0.1:$host_port" \
  BODY_SIZE_LIMIT="${BLOB_UPLOAD_LIMIT:-52428800}" \
  node /app/build &
pids+=($!)

GROUP_HOST_DOMAIN="$(printf '%s' "$PUBLIC_URL" | sed -E 's#^https?://##; s#[:/].*$##')" \
  XDG_CONFIG_HOME=/tmp/caddy XDG_DATA_HOME=/tmp/caddy \
  caddy run --config /etc/dogpark/Caddyfile --adapter caddyfile &
pids+=($!)

wait -n
status=$?
stop
wait
exit "$status"
