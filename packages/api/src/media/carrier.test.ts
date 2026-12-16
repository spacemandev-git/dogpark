/**
 * Who may read a group's file once it is in a post, a comment or a channel message: the content
 * that carries it decides as well as the group. Through the route harness, so it runs on the
 * memory index and on Postgres alike.
 */

import { describe, expect, test } from 'bun:test';
import { createHarness, type Harness, type TestUser } from '../testing/harness.ts';
import type { MediaStorage } from './storage.ts';
import { createMediaCore } from './service.ts';

async function setup() {
  const h = await createHarness();
  const owner = await h.user('owner');
  const member = await h.user('member');
  const other = await h.user('other');
  const groupDid = await h.group(owner, { visibility: 'public' });
  await h.join(member, groupDid);
  await h.join(other, groupDid);
  const core = createMediaCore(h.deps, { storage: {} as MediaStorage });
  const reads = async (id: string, user: TestUser) => core.canRead(h.index.getMedia(id)!, user.did);
  const upload = () => h.media.upload({ ownerDid: member.did, scope: { kind: 'group', id: groupDid } });
  return { h, owner, member, other, groupDid, reads, upload };
}

const hide = (h: Harness, by: TestUser, uri: string, hidden = true) => h.request('POST', '/api/moderation/hide', { token: by.token, body: { uri, hidden } });

describe('files in content', () => {
  test("a hidden post's files are its author's and the moderators' only, until it is shown again", async () => {
    const { h, owner, member, other, groupDid, reads, upload } = await setup();
    const file = await upload();
    const post = (await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'Look', mediaIds: [file] } })).body.uri;
    expect(await reads(file, other)).toBe(true);
    expect((await hide(h, owner, post)).status).toBe(200);
    expect(await reads(file, other)).toBe(false);
    expect(await reads(file, member)).toBe(true);
    expect(await reads(file, owner)).toBe(true);
    await hide(h, owner, post, false);
    expect(await reads(file, other)).toBe(true);
  });

  test('a comment hidden, or on a hidden post, closes its files too', async () => {
    const { h, owner, member, other, groupDid, reads, upload } = await setup();
    const post = (await h.request('POST', '/api/posts', { token: owner.token, body: { groupDid, text: 'Thread' } })).body.uri;
    const file = await upload();
    const comment = (await h.request('POST', '/api/comments', { token: member.token, body: { postUri: post, text: '', mediaIds: [file] } })).body.uri;
    expect(await reads(file, other)).toBe(true);
    await hide(h, owner, post);
    expect(await reads(file, other)).toBe(false);
    await hide(h, owner, post, false);
    await hide(h, owner, comment);
    expect(await reads(file, other)).toBe(false);
    expect(await reads(file, owner)).toBe(true);
  });

  test("a file in a restricted channel is for the channel's roles, and goes with the role", async () => {
    const { h, owner, member, other, groupDid, reads, upload } = await setup();
    await h.request('PUT', `/api/groups/${groupDid}/roles`, { token: owner.token, body: { name: 'Mods', color: 'sky', powers: [], canAssign: [] } });
    const channelId = (await h.request('POST', '/api/channels', { token: owner.token, body: { groupDid, name: 'mods', readRoles: ['mods'] } })).body.channelId;
    for (const who of [member, other]) {
      await h.request('PUT', `/api/groups/${groupDid}/members/roles`, { token: owner.token, body: { memberDid: who.did, roles: ['mods'] } });
    }
    const file = await upload();
    expect((await h.request('POST', '/api/channels/messages', { token: member.token, body: { channelId, text: '', mediaIds: [file] } })).status).toBe(200);
    expect(await reads(file, other)).toBe(true);
    await h.request('PUT', `/api/groups/${groupDid}/members/roles`, { token: owner.token, body: { memberDid: other.did, roles: [] } });
    expect(await reads(file, other)).toBe(false);
    // An admin reads every channel; the uploader keeps their own file.
    expect(await reads(file, owner)).toBe(true);
    expect(await reads(file, member)).toBe(true);
  });

  test("a suspended community's files close with its groups, and open again with them", async () => {
    const { h, member, other, groupDid, reads, upload } = await setup();
    const file = await upload();
    expect(await reads(file, other)).toBe(true);
    h.communities.setStatus('test', 'suspended');
    expect(await reads(file, other)).toBe(false);
    expect(await reads(file, member)).toBe(true);
    h.communities.setStatus('test', 'active');
    expect(await reads(file, other)).toBe(true);
  });

  test('a file in no content is read by its scope alone, as before', async () => {
    const { h, other, reads, upload } = await setup();
    const outsider = await h.user('outsider');
    const file = await upload();
    expect(await reads(file, other)).toBe(true);
    // The group is public: anyone signed in reads it.
    expect(await reads(file, outsider)).toBe(true);
  });
});
