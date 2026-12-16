#!/bin/sh
# Runs the app's dev server against the local network (start.sh first), with the settings it
# wrote to .data/app.env, on the port the network's https front forwards to. Open
# https://app.dogpark.internal:2443 (see docs/auth.md for the hosts entry and the certificate).
# Extra arguments go to `bun run dev`.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
data="${ATPROTO_DEV_DATA:-$here/.data}"
[ -f "$data/app.env" ] || { echo "Start the network first: $here/start.sh"; exit 1; }
port="$(sed -n 's/.*"appPort": *\([0-9]*\).*/\1/p' "$data/network.json")"
set -a
. "$data/app.env"
set +a
cd "$here/../.."
exec bun run dev --port "$port" --strictPort "$@"
