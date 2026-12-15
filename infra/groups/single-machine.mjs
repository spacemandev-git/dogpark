// Refuses to start the group host when another machine of this Fly app is already running.
//
// The host's SQLite database is its groups' repos, and its writes take turns only within one
// process, so there must only ever be one host (the group host's docs/deploying.md, "Upgrading").
// On Fly a volume attaches to one machine, so two hosts could never share one data directory; but
// a second machine (`fly scale count 2`, `fly machine clone`) would be a second host with its own
// empty data, publishing under the same domain. Fly's private DNS lists the started machines of
// an app in the TXT record vms.<app>.internal ("<machine id> <region>,..."), so this checks it at
// boot.
//
// Outside Fly (no FLY_APP_NAME) there is nothing to check. If the lookup itself fails, the host
// starts: a DNS hiccup must not keep the only host down.

import { promises as dns } from 'node:dns';

const app = process.env.FLY_APP_NAME;
const self = process.env.FLY_MACHINE_ID;

if (app && self) {
  try {
    const records = await dns.resolveTxt(`vms.${app}.internal`);
    const others = records
      .flat()
      .join(',')
      .split(',')
      .map((entry) => entry.trim().split(/\s+/)[0])
      .filter((id) => id && id !== self);
    if (others.length > 0) {
      console.error(
        JSON.stringify({
          level: 'ERROR',
          message: `refusing to start: machine(s) ${others.join(', ')} of ${app} already running; the group host must run on exactly one machine`,
        }),
      );
      process.exit(1);
    }
  } catch (err) {
    console.error(
      JSON.stringify({ level: 'WARN', message: `could not list machines of ${app}; starting anyway`, error: String(err) }),
    );
  }
}
