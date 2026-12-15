/**
 * Communities' home groups on the group host, as `@dogpark/communities`' provisioner asks for them
 * (`ProvisioningHost`), made through the gateway as the person who made the community, and put in
 * the social index at once so the community's app shows its home group on the first page load
 * rather than after the reconciler's next sweep.
 *
 * Retry safety comes from the address: a community's home group is started under an address made
 * from its provision key, which the group host never gives a second group. After a crash, the
 * provisioner's `findGroup` finds that group by its address instead of starting another.
 */

import type { ProvisioningHost, CommunityRecord } from '@dogpark/communities';
import { COMMUNITY_NSID } from '@dogpark/communities';
import { BUILTIN_ROLES, isDid, isGroupAddress, NSID, SELF } from '@dogpark/shared';
import type { ServiceIndex } from '@dogpark/index';
import type { Logger } from '../context.ts';
import { indexGroupState } from '../domain/groups.ts';
import type { Gateway } from './gateway.ts';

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
  async function indexed(groupDid: string): Promise<void> {
    const state = await gateway.readGroup(groupDid);
    if (!state) {
      // The group host made it, but the service account cannot read it: its setup stopped part
      // way (a crash inside `createGroup`). Starting another is refused (the address is taken), so
      // say plainly what is wrong rather than going on with a group the app cannot use.
      throw new Error(`The home group ${groupDid} exists but its setup did not finish; an operator must finish or delete it on the group host.`);
    }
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

  return {
    async findGroup(key) {
      const did = await gateway.findGroupByAddress(homeGroupAddress(key));
      if (!did) return null;
      await indexed(did);
      return did;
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
      log.info('communities: home group made', { group: state.did });
      return state.did;
    },

    async setHandle(groupDid, handle) {
      const actor = founderOf(groupDid);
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
        actor: founderOf(groupDid),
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
  function founderOf(groupDid: string): string {
    const admins = index
      .listMembers(groupDid)
      .filter((m) => {
        try {
          return (JSON.parse(m.roles) as unknown[]).includes(BUILTIN_ROLES.admin);
        } catch {
          return false;
        }
      })
      .sort((a, b) => a.joinedAt - b.joinedAt);
    const first = admins[0];
    if (!first) throw new Error('Nobody in the social index runs this home group, so nobody can act for it.');
    return first.memberDid;
  }
}
