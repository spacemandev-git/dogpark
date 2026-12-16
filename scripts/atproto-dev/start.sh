#!/bin/sh
# Starts the local atproto network (network.mjs: PLC, PDS, mailbox, https front, group host in
# Docker) in the background and waits until it is ready. Needs Node, Bun and Docker.
# Its log is .data/network.log, its state .data/network.json, the app's settings .data/app.env.
# ATPROTO_DEV_NET=2 starts a second deployment beside it, with its state in .data/onion.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
[ "${ATPROTO_DEV_NET:-1}" = 2 ] && own="$here/.data/onion" || own="$here/.data"
data="${ATPROTO_DEV_DATA:-$own}"
mkdir -p "$data"; export ATPROTO_DEV_DATA="$data"
if [ -f "$data/network.pid" ] && kill -0 "$(cat "$data/network.pid")" 2>/dev/null; then
  echo "The network is already running (pid $(cat "$data/network.pid"))."
  exit 0
fi
[ -d "$here/node_modules/@atproto/dev-env" ] || (cd "$here" && npm install --no-audit --no-fund)
rm -f "$data/network.json"
nohup node "$here/network.mjs" > "$data/network.log" 2>&1 &
echo $! > "$data/network.pid"
i=0
until grep -q '"ready":true' "$data/network.log" 2>/dev/null; do
  if ! kill -0 "$(cat "$data/network.pid")" 2>/dev/null; then
    cat "$data/network.log"; echo "The network failed to start."; exit 1
  fi
  i=$((i + 1)); [ $i -gt 600 ] && { echo "The network did not start within two minutes."; exit 1; }
  sleep 0.2
done
echo "The network is up. State: $data/network.json. App settings: $data/app.env"
