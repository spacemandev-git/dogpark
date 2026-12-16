/**
 * Communities' home groups on the group host, as `@dogpark/communities`' provisioner asks for them
 * (`ProvisioningHost`), made through the gateway as the person who made the community, and put in
 * the social index at once so the community's app shows its home group on the first page load
 * rather than after the reconciler's next sweep.
 *
 * Retry safety comes from the address: a community's home group is started under an address made
 * from its provision key, which the group host never gives a second group. After a crash, the
 * provisioner's `findGroup` finds that group by its address instead of starting another. A group
 * whose setup was cut short (the app died inside the gateway's `createGroup`) is deleted there, and
 * the provisioner starts a new one under a new key: no one has used it, since no community ever
 * pointed at it.
 */

import type { ProvisioningHost, CommunityRecord } from '@dogpark/communities';
import { COMMUNITY_NSID } from '@dogpark/communities';
import { BUILTIN_ROLES, isDid, isGroupAddress, NSID, SELF } from '@dogpark/shared';
import type { ServiceIndex } from '@dogpark/index';
import type { Logger } from '../context.ts';
import { indexGroupState } from '../domain/groups.ts';
import { publishGroupHome } from '../federation/home/home-record.ts';
import type { Gateway, GroupState } from './gateway.ts';

export interface HomeGroupHostDeps {
  gateway: Gateway;
  index: ServiceIndex;
  now: () => number;
  log: Logger;
  /**
   * The person's handle as the site last saw it, so the gateway can be told about them before it
   * acts for them (`welcome`, which the API's sign-in middleware otherwise does on their first
   * request). Null when the site does not know one.
   */
  handleOf(did: string): Promise<string | null>;
  /** This deployment's DID, named in each home group's `space.dogpark.home` record. Absent: none is written. */
  service?: string;
}

/** The address a community's home group is started under: one label, the same for every retry. */
export function homeGroupAddress(provisionKey: string): string {
  const address = `home-${provisionKey.toLowerCase()}`;
  if (!/^[0-9a-f]{16,40}$/.test(provisionKey.toLowerCase()) || !isGroupAddress(address)) {
    throw new Error('A provision key is 16 to 40 hex digits.');
  }
  return address;
}

export function createHomeGroupHost(deps: HomeGroupHostDeps): ProvisioningHost {
  const { gateway, index, now, log } = deps;

  /** The group's state into the social index, the same rows the create-group route writes. */
  async function indexed(state: GroupState): Promise<void> {
    const groupDid = state.did;
    const existing = index.getGroup(groupDid);
    await indexGroupState(
      { index },
      state,
      {
        avatarUrl: existing?.avatarUrl ?? '',
        bannerUrl: existing?.bannerUrl ?? '',
        visibility: existing?.visibility ?? (state.boardPublic ? 'public' : 'private'),
        listed: existing?.listed ?? false,
        area: existing?.area ?? '',
        createGroups: existing?.createGroups ?? ''
      },
      now()
    );
  }

  /** The group's state, if its setup finished. Null when the service account was never let in, or the last step is missing. */
  async function finished(groupDid: string): Promise<GroupState | null> {
    const state = await gateway.readGroup(groupDid);
    if (!state) return null;
    // `createGroup` writes the settings last, after every role and space.
    for await (const { ref } of gateway.readSpace({ authority: groupDid, type: NSID.boardSpace, skey: SELF })) {
      if (ref.collection === NSID.settings && ref.rkey === SELF) return state;
    }
    return null;
  }

  return {
    async findGroup({ key, createdBy }) {
      const did = await gateway.findGroupByAddress(homeGroupAddress(key));
      if (!did) return null;
      const state = await finished(did);
      if (state) {
        await indexed(state);
        return did;
      }
      log.warn('communities: a home group was left half made; starting another', { group: did });
      await gateway
        .deleteGroup({ actor: createdBy, groupDid: did })
        .catch((e: unknown) => log.warn('communities: could not delete the half-made home group', { group: did, error: String(e) }));
      return null;
    },

    async createGroup({ key, name, description, createdBy }) {
      if (!isDid(createdBy)) throw new Error('createdBy must be a DID.');
      const handle = await deps.handleOf(createdBy);
      if (handle) await gateway.welcome({ did: createdBy, handle });
      const at = now();
      // The community's front page: readable by anyone signed in, joined on approval until the
      // people who run it choose otherwise. Not listed in group search: the community itself is.
      const state = await gateway.createGroup({
        actor: createdBy,
        name,
        address: homeGroupAddress(key),
        description,
        joinPolicy: 'approval',
        isPublic: true,
        settings: { $type: NSID.settings, visibility: 'public', listed: false, updatedAt: new Date(at).toISOString() }
      });
      await indexGroupState(
        { index },
        state,
        { avatarUrl: '', bannerUrl: '', visibility: 'public', listed: false, area: '', createGroups: '' },
        at
      );
      if (deps.service) await publishGroupHome(deps, { actor: createdBy, groupDid: state.did, service: deps.service, at });
      log.info('communities: home group made', { group: state.did });
      return state.did;
    },

    async setHandle(groupDid, handle) {
      const actor = await founderOf(groupDid);
      await gateway.setGroupHandle({ actor, groupDid, handle });
      // The index keeps the handle the group answers to: search and links by handle find it at once.
      const row = index.getGroup(groupDid);
      if (row && row.handle !== handle) {
        const { memberCount: _count, postSeq: _seq, ...input } = row;
        await index.putGroup({ ...input, handle, updatedAt: now() });
      }
    },

    async putCommunityRecord(groupDid, record: CommunityRecord | null) {
      await gateway.putGroupRecord({
        actor: await founderOf(groupDid),
        groupDid,
        collection: COMMUNITY_NSID,
        rkey: SELF,
        record: record as unknown as Record<string, unknown> | null
      });
    }
  };

  /**
   * Who acts on the group host for the community: an admin of its home group, the founder first.
   * (The service account's admin set is kept for deleting groups, CLAUDE.md.)
   */
  async function founderOf(groupDid: string): Promise<string> {
    const admins = (await index.listRoleHolders(groupDid, [BUILTIN_ROLES.admin], 100)).sort((a, b) => a.joinedAt - b.joinedAt);
    const first = admins[0];
    if (!first) throw new Error('Nobody in the social index runs this home group, so nobody can act for it.');
    return first.memberDid;
  }
}
