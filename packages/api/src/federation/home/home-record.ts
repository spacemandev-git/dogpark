/**
 * `space.dogpark.home/self` in a group's public repo: which deployment the group lives on
 * (docs/federation.md, "Where a group lives"). Another deployment's app reads it before it writes a
 * member's post to the group, so a group without it cannot be used from elsewhere. Written when a
 * group is made, and again the first time an admin saves an older group's settings in a process.
 */

import { NSID, SELF } from '@dogpark/shared';
import type { Gateway } from '../../atproto/gateway.ts';
import type { Logger } from '../../context.ts';

/** Puts the record as `actor`, an admin of the group. A failure is logged: the group works here without it. */
export async function publishGroupHome(deps: { gateway: Gateway; log: Logger }, input: { actor: string; groupDid: string; service: string; at: number }): Promise<boolean> {
  try {
    await deps.gateway.putGroupRecord({
      actor: input.actor,
      groupDid: input.groupDid,
      collection: NSID.groupHome,
      rkey: SELF,
      record: { $type: NSID.groupHome, service: input.service, createdAt: new Date(input.at).toISOString() },
    });
    return true;
  } catch (error) {
    deps.log.warn('federation: the group’s home record was not written', { group: input.groupDid, error: (error as Error)?.message });
    return false;
  }
}
