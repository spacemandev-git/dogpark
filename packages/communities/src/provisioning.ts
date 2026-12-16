/**
 * Provisioning: from a row in our database to a working community whose home group exists on the
 * group host with the community's host as its handle. It spans another server, so it is a state
 * machine stored on the community row, advanced one step at a time and safe to run again from any
 * point:
 *
 *   made --(find or create the home group)--> group_created --(set its handle)--> handle_set
 *        --(publish the community record, if listed)--> active
 *
 * The group is made under a key stored before the group host is asked (`provision_key`). A retry
 * first looks for a finished group under that key, so a crash between "the group host made it" and
 * "we stored its DID" never leads to a second group; when there is none, or only one whose making
 * was cut short, it starts again under a new key, because the host gives an address out once. One
 * run at a time holds a lease on the row.
 */

import { CommunityError, newProvisionKey, type CommunityService, type CommunityRow } from './communities.ts';
import type { ProvisioningHost } from './ports.ts';
import { communityRecord } from './record.ts';
import type { Did } from './types.ts';

const LEASE_MS = 5 * 60 * 1000;

export type ProvisionStep = CommunityRow['provisionStep'];

export type ProvisionResult =
  | { state: 'active' }
  /** Another run holds the lease. */
  | { state: 'busy' }
  | { state: 'suspended' }
  /** A step failed. Everything before it is kept; `advance` again resumes here. */
  | { state: 'failed'; step: ProvisionStep; message: string };

export interface Provisioner {
  /** Runs every remaining step it can. Call after `create`, on retry, and from a periodic sweep. */
  advance(communityId: string): Promise<ProvisionResult>;
  /** Communities still provisioning, for the sweep. */
  pending(): string[];
  /** Writes (or, for an unlisted community, removes) the public record. Call after details or groups change. */
  publishRecord(communityId: string): Promise<void>;
}

export function createProvisioner(
  service: CommunityService,
  opts: { host: ProvisioningHost; serviceDid: Did }
): Provisioner {
  const { db, now, log } = service.core;
  const host = opts.host;

  async function takeLease(id: string): Promise<CommunityRow | null> {
    const t = now();
    const [r] = await db`
      UPDATE communities SET provision_lease = ${new Date(t + LEASE_MS)}
       WHERE id = ${id} AND status = 'provisioning'
         AND (provision_lease IS NULL OR provision_lease < ${new Date(t)})
      RETURNING id
    `;
    if (!r) return null;
    await service.core.refresh();
    return service.core.row(id);
  }

  async function finish(id: string, error: string) {
    await db`UPDATE communities SET provision_lease = NULL, provision_error = ${error} WHERE id = ${id}`;
    await service.core.refresh();
  }

  async function record(id: string) {
    const c = service.byId(id);
    if (!c) return null;
    // Only groups their own settings list publicly: the record is public, and a private group's
    // DID must not appear in it.
    const all = service.groupsOf(id) as string[];
    const listed = all.length
      ? (await db`SELECT did FROM social_groups WHERE did = ANY(${all}) AND listed`).map((r) => r.did as string)
      : [];
    const groups = all.filter((g) => listed.includes(g));
    return communityRecord(c, groups, { origin: service.originOf(id), serviceDid: opts.serviceDid, now: now() });
  }

  async function step(row: CommunityRow): Promise<ProvisionStep> {
    switch (row.provisionStep) {
      case 'made': {
        let key = row.provisionKey;
        let did = await host.findGroup({ key, createdBy: row.createdBy });
        if (!did) {
          key = newProvisionKey();
          await db`UPDATE communities SET provision_key = ${key} WHERE id = ${row.id} AND provision_step = 'made'`;
          did = await host.createGroup({ key, name: row.name, description: row.description, createdBy: row.createdBy });
        }
        if (typeof did !== 'string' || !did.startsWith('did:')) throw new Error('The group host answered without a DID.');
        await db.begin(async (tx) => {
          const [owner] = await tx`SELECT community_id FROM community_groups WHERE group_did = ${did}`;
          if (owner && owner.communityId !== row.id) throw new CommunityError('group-taken', 'The new home group already belongs to another community.');
          // The key says whose try this is: a run that outlived its lease must not store its group over another's.
          const stored = await tx`
            UPDATE communities SET home_group_did = ${did}, provision_step = 'group_created'
             WHERE id = ${row.id} AND provision_step = 'made' AND provision_key = ${key}
            RETURNING id
          `;
          if (stored.length === 0) throw new Error('Another run has taken over.');
          await tx`
            INSERT INTO community_groups (group_did, community_id, is_home, claimed_at)
            VALUES (${did}, ${row.id}, true, ${new Date(now())})
            ON CONFLICT (group_did) DO UPDATE SET is_home = true
          `;
        });
        return 'group_created';
      }
      case 'group_created':
        await host.setHandle(row.homeGroupDid!, service.core.subdomainHost(row.slug));
        await db`UPDATE communities SET provision_step = 'handle_set' WHERE id = ${row.id} AND provision_step = 'group_created'`;
        return 'handle_set';
      case 'handle_set': {
        // Unlisted communities publish nothing; putting null removes a record left by an earlier try.
        await host.putCommunityRecord(row.homeGroupDid!, await record(row.id));
        await db`
          UPDATE communities SET provision_step = 'active',
                 status = CASE WHEN status = 'provisioning' THEN 'active' ELSE status END
           WHERE id = ${row.id} AND provision_step = 'handle_set'
        `;
        return 'active';
      }
      case 'active':
        return 'active';
    }
  }

  return {
    async advance(id) {
      const before = service.core.row(id);
      if (!before) throw new CommunityError('not-found', 'No such community.');
      let row = await takeLease(id);
      if (!row) {
        const now = service.core.row(id);
        if (now?.status === 'active') return { state: 'active' };
        if (now?.status === 'suspended') return { state: 'suspended' };
        return { state: 'busy' };
      }
      while (row.provisionStep !== 'active') {
        const at = row.provisionStep;
        try {
          await step(row);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          log('communities: provisioning step failed', { id, step: at, error: message });
          await finish(id, `${at}: ${message}`.slice(0, 500));
          return { state: 'failed', step: at, message };
        }
        await service.core.refresh();
        row = service.core.row(id)!;
      }
      await finish(id, '');
      log('communities: provisioned', { id });
      return { state: 'active' };
    },

    pending() {
      return service.all().filter((c) => c.status === 'provisioning').map((c) => c.id);
    },

    async publishRecord(id) {
      const c = service.byId(id);
      if (!c?.homeGroupDid || c.status === 'provisioning') return;
      await host.putCommunityRecord(c.homeGroupDid, await record(id));
    }
  };
}
