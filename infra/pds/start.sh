#!/bin/sh
# Starts the PDS exactly as the upstream image does, unless /pds/.maintenance exists: then the
# machine boots without it, so a restore can replace /pds over `fly ssh console`
# (infra/README.md, "Restore").
if [ -f /pds/.maintenance ]; then
  echo "maintenance: /pds/.maintenance exists, so the PDS is not started. Remove it and restart the machine."
  exec sleep infinity
fi
exec node --enable-source-maps index.ts
