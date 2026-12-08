/**
 * Clears the home ZIP codes and ZIP rules Dog Park kept before it used locations. The columns stay
 * (SpacetimeDB never drops a column that holds data), but the codes are personal data the product
 * no longer needs, so the API empties them at boot. It writes only rows that still hold one, so
 * every boot after the first writes nothing.
 */

import type { ServiceIndex } from '@dogpark/stdb';
import type { Logger } from './context.ts';
import { RETIRED_ZIP_COLUMNS } from './domain/groups.ts';

export async function retireZipCodes(index: ServiceIndex, log: Logger): Promise<{ people: number; groups: number }> {
  // The index has no list of private rows; every one belongs to a user, made with it at first sign-in.
  let people = 0;
  for (const user of [...index.allUsers()]) {
    const priv = index.getUserPrivate(user.did);
    if (!priv || (priv.zip === '' && priv.zipUpdatedAt === 0)) continue;
    await index.putUserPrivate({ ...priv, zip: '', zipUpdatedAt: 0 });
    people++;
  }
  let groups = 0;
  for (const group of [...index.allGroups()]) {
    if (group.zipMode === RETIRED_ZIP_COLUMNS.zipMode && group.zipList === RETIRED_ZIP_COLUMNS.zipList) continue;
    const { memberCount: _m, postSeq: _p, ...input } = group;
    await index.putGroup({ ...input, ...RETIRED_ZIP_COLUMNS });
    groups++;
  }
  if (people > 0 || groups > 0) log.info('retired ZIP codes', { people, groups });
  return { people, groups };
}
