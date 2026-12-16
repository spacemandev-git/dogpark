#!/bin/sh
# Stops the local atproto network that start.sh started, and its group-host container
# (ATPROTO_DEV_NET=2: the second one).
set -u
here="$(cd "$(dirname "$0")" && pwd)"
own="$here/.data"; container=dogpark-dev-group-host
[ "${ATPROTO_DEV_NET:-1}" = 2 ] && own="$here/.data/onion" && container=dogpark-dev-group-host-2
data="${ATPROTO_DEV_DATA:-$own}"
if [ -f "$data/network.pid" ]; then
  pid="$(cat "$data/network.pid")"
  kill "$pid" 2>/dev/null && i=0 && while kill -0 "$pid" 2>/dev/null && [ $i -lt 50 ]; do sleep 0.2; i=$((i + 1)); done
  kill -9 "$pid" 2>/dev/null || true
  rm -f "$data/network.pid"
fi
# network.mjs stops it on the way out; this catches a network that was killed instead.
docker rm -f "$container" >/dev/null 2>&1 || true
echo "The network is stopped."
