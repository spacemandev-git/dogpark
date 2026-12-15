#!/bin/sh
# Starts the local atproto network (network.mjs: PLC, PDS, mailbox, https front, group host in
# Docker) in the background and waits until it is ready. Needs Node, Bun and Docker.
# Its log is .data/network.log, its state .data/network.json, the app's settings .data/app.env.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$here/.data"
if [ -f "$here/.data/network.pid" ] && kill -0 "$(cat "$here/.data/network.pid")" 2>/dev/null; then
  echo "The network is already running (pid $(cat "$here/.data/network.pid"))."
  exit 0
fi
[ -d "$here/node_modules/@atproto/dev-env" ] || (cd "$here" && npm install --no-audit --no-fund)
rm -f "$here/.data/network.json"
nohup node "$here/network.mjs" > "$here/.data/network.log" 2>&1 &
echo $! > "$here/.data/network.pid"
i=0
until grep -q '"ready":true' "$here/.data/network.log" 2>/dev/null; do
  if ! kill -0 "$(cat "$here/.data/network.pid")" 2>/dev/null; then
    cat "$here/.data/network.log"; echo "The network failed to start."; exit 1
  fi
  i=$((i + 1)); [ $i -gt 600 ] && { echo "The network did not start within two minutes."; exit 1; }
  sleep 0.2
done
echo "The network is up. State: $here/.data/network.json. App settings: $here/.data/app.env"
