/**
 * Tests for posts, the posting area, attachments, mentions, comment threading, channels and
 * moderation; writes still on their way when something changes; who notifications reach.
 */

import { describe, expect, test } from 'bun:test';
import { areaDecisionMessage, LIMITS, NSID, parsePoll, parseSpaceUri, POLL_DURATION_MS, utf8Length, type SpaceRef } from '@dogpark/shared';
import { createHarness, type Harness } from '../testing/harness.ts';

/** The Mission, San Francisco; Oakland is about 13 km from it. */
const MISSION = { latitude: 37.76, longitude: -122.42 };
const OAKLAND = { latitude: 37.8, longitude: -122.27 };

async function setup(visibility: 'public' | 'private' = 'public') {
  const h = await createHarness();
  const owner = await h.user('owner');
  const member = await h.user('member', { location: OAKLAND });
  const outsider = await h.user('outsider');
  const groupDid = await h.group(owner, { visibility });
  await h.join(member, groupDid);
  return { h, owner, member, outsider, groupDid };
}

const mention = (text: string, handleWithAt: string, did: string) => {
  const start = text.indexOf(handleWithAt);
  const byteStart = utf8Length(text.slice(0, start));
  return { index: { byteStart, byteEnd: byteStart + utf8Length(handleWithAt) }, features: [{ $type: NSID.mention, did }] };
};

describe('polls', () => {
  const vote = (h: Awaited<ReturnType<typeof setup>>['h'], token: string, uri: string, option: number | null) => h.request('POST', '/api/posts/vote', { token, body: { uri, option } });

  test('a poll is a post whose text is the question; it runs a day and the record carries it', async () => {
    const { h, member, groupDid } = await setup();
    const created = await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'Which park on Sunday?', poll: { options: [' Holly ', 'Dolores', 'Alamo'] } } });
    expect(created.status).toBe(200);
    const row = (await h.index.getPost(created.body.uri))!;
    expect(parsePoll(row.poll)).toEqual({ options: ['Holly', 'Dolores', 'Alamo'], endsAt: h.clock.now + POLL_DURATION_MS });
    expect(row.pollTally).toBe('[0,0,0]');
    let record: unknown;
    for await (const rec of h.gateway.readSpace({ authority: groupDid, type: NSID.boardSpace, skey: 'self' })) if (rec.uri === created.body.uri) record = rec.value;
    expect((record as { poll?: unknown }).poll).toEqual({ options: ['Holly', 'Dolores', 'Alamo'], endsAt: new Date(h.clock.now + POLL_DURATION_MS).toISOString() });
  });

  test('options are checked: 2 to 6, none empty, none repeated, and a question is needed', async () => {
    const { h, member, groupDid } = await setup();
    const post = (body: Record<string, unknown>) => h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'Which?', ...body } });
    expect((await post({ poll: { options: ['Only one'] } })).status).toBe(400);
    expect((await post({ poll: { options: ['1', '2', '3', '4', '5', '6', '7'] } })).status).toBe(400);
    expect((await post({ poll: { options: ['Yes', '  '] } })).status).toBe(400);
    expect((await post({ poll: { options: ['Yes', 'yes'] } })).status).toBe(400);
    expect((await post({ poll: { options: ['Yes', 'x'.repeat(LIMITS.pollOptionMax + 1)] } })).status).toBe(400);
    expect((await post({ poll: { options: 'Yes,No' } })).status).toBe(400);
    expect((await post({ text: '  ', poll: { options: ['Yes', 'No'] } })).status).toBe(400);
    expect((await post({ poll: { options: ['1', '2', '3', '4', '5', '6'] } })).status).toBe(200);
  });

  test('members vote once, change or take back their vote, until it closes', async () => {
    const { h, owner, member, outsider, groupDid } = await setup();
    const uri = (await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'Which park?', poll: { options: ['Holly', 'Dolores'] } } })).body.uri as string;
    expect((await vote(h, member.token, uri, 0)).status).toBe(200);
    expect((await vote(h, owner.token, uri, 0)).status).toBe(200);
    expect((await h.index.getPost(uri))!.pollTally).toBe('[2,0]');
    expect((await vote(h, owner.token, uri, 1)).status).toBe(200);
    expect((await h.index.getPost(uri))!.pollTally).toBe('[1,1]');
    expect((await vote(h, member.token, uri, null)).status).toBe(200);
    expect((await h.index.getPost(uri))!.pollTally).toBe('[0,1]');
    expect(h.index.allPollVotes()).toMatchObject([{ voterDid: owner.did, option: 1 }]);

    // Not a member, no such option, not a poll.
    expect((await vote(h, outsider.token, uri, 0)).status).toBe(403);
    expect((await vote(h, member.token, uri, 2)).status).toBe(400);
    const plain = (await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'No poll here' } })).body.uri as string;
    expect((await vote(h, member.token, plain, 0)).status).toBe(400);

    // Editing keeps the poll and its votes; the question can change.
    h.clock.now += 60_000;
    expect((await h.request('PATCH', '/api/posts', { token: member.token, body: { uri, text: 'Which park on Sunday?', poll: { options: ['Other'] } } })).status).toBe(200);
    const edited = (await h.index.getPost(uri))!;
    expect(parsePoll(edited.poll)?.options).toEqual(['Holly', 'Dolores']);
    expect(edited.pollTally).toBe('[0,1]');
    expect((await h.request('PATCH', '/api/posts', { token: member.token, body: { uri, text: '', embed: undefined, mediaIds: [] } })).status).toBe(400);

    h.clock.now += POLL_DURATION_MS;
    const closed = await vote(h, member.token, uri, 0);
    expect(closed.status).toBe(409);
    expect(closed.body.message).toBe('This poll has closed.');

    // Deleting the post takes its votes with it.
    expect((await h.request('DELETE', '/api/posts', { token: member.token, query: { uri } })).status).toBe(200);
    expect(h.index.allPollVotes()).toEqual([]);
  });
});

describe('posts', () => {
  test('members post; outsiders and non-authors cannot', async () => {
    const { h, member, outsider, groupDid, owner } = await setup();
    const created = await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'Anyone at Holly Park today?' } });
    expect(created.status).toBe(200);
    const uri = created.body.uri as string;
    expect(uri).toStartWith(`at:space/${groupDid}/${NSID.boardSpace}/self/${member.did}/${NSID.post}/`);
    expect((await h.index.getPost(uri))?.text).toBe('Anyone at Holly Park today?');
    expect((await h.request('POST', '/api/posts', { token: outsider.token, body: { groupDid, text: 'hi' } })).status).toBe(403);
    expect((await h.request('PATCH', '/api/posts', { token: owner.token, body: { uri, text: 'edited by someone else' } })).status).toBe(403);
    expect((await h.request('DELETE', '/api/posts', { token: owner.token, query: { uri } })).status).toBe(403);
    expect((await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: '   ' } })).status).toBe(400);
    expect((await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'x'.repeat(LIMITS.postTextMax + 1) } })).status).toBe(400);
    const edit = await h.request('PATCH', '/api/posts', { token: member.token, body: { uri, text: 'Holly Park at 5?' } });
    expect(edit.status).toBe(200);
    expect((await h.index.getPost(uri))).toMatchObject({ text: 'Holly Park at 5?', editedAt: h.clock.now });
    expect((await h.request('DELETE', '/api/posts', { token: member.token, query: { uri } })).status).toBe(200);
    expect(await h.index.getPost(uri)).toBeUndefined();
  });

  test('a made-up URI is not trusted', async () => {
    const { h, member, groupDid } = await setup();
    const fake = `at:space/${groupDid}/${NSID.boardSpace}/self/${member.did}/${NSID.post}/3kabcdefghijk`;
    expect((await h.request('PATCH', '/api/posts', { token: member.token, body: { uri: fake, text: 'x' } })).status).toBe(404);
    expect((await h.request('DELETE', '/api/posts', { token: member.token, query: { uri: 'not a uri' } })).status).toBe(404);
  });

  test('the area decides who may write; edits, deletions and the group\'s managers are not held to it', async () => {
    const { h, owner, member, groupDid } = await setup();
    const stranger = await h.user('stranger');
    await h.join(stranger, groupDid);
    const channelId = (await h.request('POST', '/api/channels', { token: owner.token, body: { groupDid, name: 'general' } })).body.channelId;
    // Written before the area, from Oakland.
    const own = (await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'Before the area' } })).body.uri;
    const area = { center: MISSION, radiusMeters: 5000, unit: 'km' as const };
    expect((await h.request('PATCH', `/api/groups/${groupDid}`, { token: owner.token, body: { area } })).status).toBe(200);

    const writes = (token: string) => [
      h.request('POST', '/api/posts', { token, body: { groupDid, text: 'Hello' } }),
      h.request('POST', '/api/comments', { token, body: { postUri: own, text: 'Hi!' } }),
      h.request('POST', '/api/channels/messages', { token, body: { channelId, text: 'Hey' } }),
    ];
    const outside = areaDecisionMessage({ allowed: false, reason: 'outsideArea' }, area);
    for (const refused of await Promise.all(writes(member.token))) {
      expect(refused.status).toBe(403);
      expect(refused.body).toEqual({ error: 'OutsideArea', message: outside });
    }
    // Never shared a location: refused, with a message that says so.
    for (const refused of await Promise.all(writes(stranger.token))) {
      expect(refused.body).toEqual({ error: 'OutsideArea', message: areaDecisionMessage({ allowed: false, reason: 'noLocation' }, area) });
    }
    expect(outside).toContain('5 km');
    // What they wrote before stays theirs to change.
    expect((await h.request('PATCH', '/api/posts', { token: member.token, body: { uri: own, text: 'Edited from Oakland' } })).status).toBe(200);
    // The owner holds manageGroup: exempt, even from far away.
    expect((await h.request('PUT', '/api/me/location', { token: owner.token, body: { latitude: 40.71, longitude: -74.0 } })).status).toBe(200);
    for (const ok of await Promise.all(writes(owner.token))) expect(ok.status).toBe(200);
    // Moving into the area lets them write.
    expect((await h.request('PUT', '/api/me/location', { token: member.token, body: MISSION })).status).toBe(200);
    for (const ok of await Promise.all(writes(member.token))) expect(ok.status).toBe(200);
    // Forgetting the location puts them outside again.
    expect((await h.request('DELETE', '/api/me/location', { token: member.token })).status).toBe(200);
    expect((await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'again' } })).body.error).toBe('OutsideArea');
    expect((await h.request('DELETE', '/api/posts', { token: member.token, query: { uri: own } })).status).toBe(200);
    // Removing the area lets everyone write.
    expect((await h.request('PATCH', `/api/groups/${groupDid}`, { token: owner.token, body: { area: null } })).status).toBe(200);
    expect((await h.request('POST', '/api/posts', { token: stranger.token, body: { groupDid, text: 'Hello at last' } })).status).toBe(200);
  });

  test('attachments must be the author’s ready uploads in this group', async () => {
    const { h, member, owner, groupDid } = await setup();
    const mine = await h.media.upload({ ownerDid: member.did, scope: { kind: 'group', id: groupDid } });
    const theirs = await h.media.upload({ ownerDid: owner.did, scope: { kind: 'group', id: groupDid } });
    const elsewhere = await h.media.upload({ ownerDid: member.did, scope: { kind: 'group', id: 'did:plc:othergroup' } });
    const ok = await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: '', mediaIds: [mine] } });
    expect(ok.status).toBe(200);
    expect(JSON.parse((await h.index.getPost(ok.body.uri))!.media)[0].id).toBe(mine);
    expect((await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'x', mediaIds: [theirs] } })).status).toBe(400);
    expect((await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'x', mediaIds: [elsewhere] } })).status).toBe(400);
  });

  test('deleting or editing a post, comment or message deletes the files it no longer carries', async () => {
    const { h, member, owner, groupDid } = await setup();
    const upload = () => h.media.upload({ ownerDid: member.did, scope: { kind: 'group', id: groupDid } });
    const [kept, dropped, onComment, onMessage, unrelated] = [await upload(), await upload(), await upload(), await upload(), await upload()];
    const post = (await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'Two photos', mediaIds: [kept, dropped] } })).body.uri;
    const comment = (await h.request('POST', '/api/comments', { token: member.token, body: { postUri: post, text: 'One more', mediaIds: [onComment] } })).body.uri;
    await h.request('PUT', `/api/groups/${groupDid}/roles`, { token: owner.token, body: { name: 'Mods', color: 'sky', powers: [], canAssign: [] } });
    const channel = (await h.request('POST', '/api/channels', { token: owner.token, body: { groupDid, name: 'general' } })).body.channelId;
    const message = (await h.request('POST', '/api/channels/messages', { token: member.token, body: { channelId: channel, text: '', mediaIds: [onMessage] } })).body.uri;

    // An edit that drops one photo deletes that file and keeps the other.
    expect((await h.request('PATCH', '/api/posts', { token: member.token, body: { uri: post, text: 'One photo', mediaIds: [kept] } })).status).toBe(200);
    expect(h.index.getMedia(dropped)).toBeUndefined();
    expect(h.index.getMedia(kept)).toBeDefined();

    expect((await h.request('DELETE', '/api/channels/messages', { token: member.token, query: { uri: message } })).status).toBe(200);
    expect(h.index.getMedia(onMessage)).toBeUndefined();
    expect((await h.request('DELETE', '/api/comments', { token: member.token, query: { uri: comment } })).status).toBe(200);
    expect(h.index.getMedia(onComment)).toBeUndefined();
    expect((await h.request('DELETE', '/api/posts', { token: member.token, query: { uri: post } })).status).toBe(200);
    expect(h.index.getMedia(kept)).toBeUndefined();
    // An upload no deleted thing named is left alone.
    expect(h.index.getMedia(unrelated)).toBeDefined();
  });

  test('a record that names someone else’s upload does not get it deleted', async () => {
    const { h, member, owner, groupDid } = await setup();
    const theirs = await h.media.upload({ ownerDid: owner.did, scope: { kind: 'group', id: groupDid } });
    const post = (await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'Mine' } })).body.uri;
    // As another app could write it: the index row names an upload its author does not own.
    const row = (await h.index.getPost(post))!;
    const { seq: _s, commentCount: _c, ...input } = row;
    await h.index.putPost({ ...input, media: JSON.stringify([{ id: theirs, kind: 'image', mime: 'image/webp', size: 1 }]) });
    expect((await h.request('DELETE', '/api/posts', { token: member.token, query: { uri: post } })).status).toBe(200);
    expect(h.index.getMedia(theirs)).toBeDefined();
  });

  test('deleting a channel deletes the files its messages carried', async () => {
    const { h, member, owner, groupDid } = await setup();
    const channel = (await h.request('POST', '/api/channels', { token: owner.token, body: { groupDid, name: 'photos' } })).body.channelId;
    const file = await h.media.upload({ ownerDid: member.did, scope: { kind: 'group', id: groupDid } });
    const elsewhere = await h.media.upload({ ownerDid: member.did, scope: { kind: 'group', id: groupDid } });
    expect((await h.request('POST', '/api/channels/messages', { token: member.token, body: { channelId: channel, text: '', mediaIds: [file] } })).status).toBe(200);
    expect((await h.request('DELETE', '/api/channels', { token: owner.token, query: { channelId: channel } })).status).toBe(200);
    expect(h.index.getMedia(file)).toBeUndefined();
    expect(h.index.getMedia(elsewhere)).toBeDefined();
  });

  test('embeds keep only allow-listed players', async () => {
    const { h, member, groupDid } = await setup();
    const res = await h.request('POST', '/api/posts', {
      token: member.token,
      body: { groupDid, text: 'look', embed: { url: 'https://example.com/a', kind: 'video', title: 'A', player: { url: 'https://evil.example/player', width: 640, height: 360 } } },
    });
    expect(JSON.parse((await h.index.getPost(res.body.uri))!.embed)).toEqual({ url: 'https://example.com/a', kind: 'video', title: 'A' });
    const yt = await h.request('POST', '/api/posts', {
      token: member.token,
      body: { groupDid, text: 'look', embed: { url: 'https://youtu.be/x', kind: 'video', player: { url: 'https://www.youtube-nocookie.com/embed/x', width: 640, height: 360 } } },
    });
    expect(JSON.parse((await h.index.getPost(yt.body.uri))!.embed).player.url).toBe('https://www.youtube-nocookie.com/embed/x');
  });
});

describe('mentions', () => {
  test('notify people who can read the group; others lose the mention', async () => {
    const { h, member, outsider, owner, groupDid: privateGroup } = await setup('private');
    const text = 'Hey @owner.test and @outsider.test';
    const facets = [mention(text, '@owner.test', owner.did), mention(text, '@outsider.test', outsider.did), { index: { byteStart: 0, byteEnd: 999 }, features: [] }];
    const res = await h.request('POST', '/api/posts', { token: member.token, body: { groupDid: privateGroup, text, facets } });
    expect(res.status).toBe(200);
    const stored = JSON.parse((await h.index.getPost(res.body.uri))!.facets);
    expect(stored).toHaveLength(1);
    expect(stored[0].features[0].did).toBe(owner.did);
    const mentions = h.index.notifications.filter((n) => n.kind === 'mention');
    expect(mentions.map((n) => n.recipientDid)).toEqual([owner.did]);
    expect(mentions[0]).toMatchObject({ actorDid: member.did, subjectUri: res.body.uri, preview: text });
  });

  test('in a public group anyone can be mentioned, but only its members and its community’s are told', async () => {
    const h = await createHarness();
    const runner = await h.user('runner');
    const neighbour = await h.user('neighbour');
    const stranger = await h.user('stranger');
    const { homeGroupDid } = await h.community('park', { owner: runner });
    await h.join(neighbour, homeGroupDid!);
    const groupDid = await h.group(runner, { visibility: 'public', community: 'park' });
    const text = 'cc @neighbour.test @stranger.test';
    const facets = [mention(text, '@neighbour.test', neighbour.did), mention(text, '@stranger.test', stranger.did)];
    const res = await h.request('POST', '/api/posts', { token: runner.token, body: { groupDid, text, facets } });
    expect(res.status).toBe(200);
    // Both stay links in the post.
    expect(JSON.parse((await h.index.getPost(res.body.uri))!.facets)).toHaveLength(2);
    expect(h.index.notifications.filter((n) => n.kind === 'mention').map((n) => n.recipientDid)).toEqual([neighbour.did]);
  });

  test('one post tells at most 20 people, and one person tells another of at most 10 mentions an hour', async () => {
    const { h, owner, member, groupDid } = await setup('public');
    const others = [];
    for (let i = 0; i < 25; i++) {
      const u = await h.user(`m${i}`);
      await h.join(u, groupDid);
      others.push(u);
    }
    const text = others.map((u) => `@${u.handle}`).join(' ');
    const facets = others.map((u) => mention(text, `@${u.handle}`, u.did));
    await h.request('POST', '/api/posts', { token: owner.token, body: { groupDid, text, facets } });
    const told = h.index.notifications.filter((n) => n.kind === 'mention');
    expect(told).toHaveLength(20);
    expect(told.map((n) => n.recipientDid)).toEqual(others.slice(0, 20).map((u) => u.did));

    const one = 'hey @member.test';
    for (let i = 0; i < 12; i++) {
      await h.request('POST', '/api/posts', { token: owner.token, body: { groupDid, text: one, facets: [mention(one, '@member.test', member.did)] } });
    }
    const theirs = () => h.index.notifications.filter((n) => n.kind === 'mention' && n.recipientDid === member.did);
    expect(theirs()).toHaveLength(10);
    h.clock.now += 60 * 60 * 1000 + 1;
    await h.request('POST', '/api/posts', { token: owner.token, body: { groupDid, text: one, facets: [mention(one, '@member.test', member.did)] } });
    expect(theirs()).toHaveLength(11);
  });
});

describe('comments', () => {
  test('threading caps depth and notifies post and parent authors once each', async () => {
    const { h, owner, member, groupDid } = await setup();
    const post = (await h.request('POST', '/api/posts', { token: owner.token, body: { groupDid, text: 'Post' } })).body.uri;
    let parent: string | undefined;
    const uris: string[] = [];
    for (let i = 0; i < LIMITS.commentDepthMax + 2; i++) {
      const author = i % 2 === 0 ? member : owner;
      const res = await h.request('POST', '/api/comments', { token: author.token, body: { postUri: post, text: `level ${i}`, ...(parent ? { parentUri: parent } : {}) } });
      expect(res.status).toBe(200);
      uris.push(res.body.uri);
      parent = res.body.uri;
    }
    const depths = await Promise.all(uris.map(async (u) => (await h.index.getComment(u))!.depth));
    expect(depths).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 7, 7]);
    const deepest = (await h.index.getComment(uris[9]!))!;
    expect(deepest.parentUri).toBe(uris[6]!);
    expect((await h.index.getPost(post))!.commentCount).toBe(LIMITS.commentDepthMax + 2);

    // First comment: member on owner's post → 'comment' to owner. Second: owner replies to member → 'reply' to member.
    const kinds = h.index.notifications.slice(0, 2).map((n) => [n.kind, n.recipientDid]);
    expect(kinds).toEqual([
      ['comment', owner.did],
      ['reply', member.did],
    ]);
    // A reply to a comment on the post's author's own post notifies the author once, as a reply.
    expect(h.index.notifications.filter((n) => n.subjectUri === uris[1]).length).toBe(1);
    // Each names its comment and the post it is under, which is where it opens.
    expect(h.index.notifications.slice(0, 2).map((n) => [n.subjectUri, n.postUri])).toEqual([
      [uris[0]!, post],
      [uris[1]!, post],
    ]);
  });

  test('a parent from another post is refused; outsiders cannot comment', async () => {
    const { h, owner, member, outsider, groupDid } = await setup();
    const a = (await h.request('POST', '/api/posts', { token: owner.token, body: { groupDid, text: 'A' } })).body.uri;
    const b = (await h.request('POST', '/api/posts', { token: owner.token, body: { groupDid, text: 'B' } })).body.uri;
    const onA = (await h.request('POST', '/api/comments', { token: member.token, body: { postUri: a, text: 'on A' } })).body.uri;
    expect((await h.request('POST', '/api/comments', { token: member.token, body: { postUri: b, text: 'x', parentUri: onA } })).status).toBe(400);
    expect((await h.request('POST', '/api/comments', { token: outsider.token, body: { postUri: a, text: 'x' } })).status).toBe(403);
    expect((await h.request('DELETE', '/api/comments', { token: owner.token, query: { uri: onA } })).status).toBe(403);
    expect((await h.request('PATCH', '/api/comments', { token: member.token, body: { uri: onA, text: 'edited' } })).status).toBe(200);
    expect((await h.index.getComment(onA))!.text).toBe('edited');
  });
});

describe('channels', () => {
  test('creating needs manageChannels; restricted channels admit only their roles', async () => {
    const { h, owner, member, groupDid } = await setup();
    expect((await h.request('POST', '/api/channels', { token: member.token, body: { groupDid, name: 'general' } })).status).toBe(403);
    await h.request('PUT', `/api/groups/${groupDid}/roles`, { token: owner.token, body: { name: 'Mods', color: 'sky', powers: [], canAssign: [] } });
    const open = (await h.request('POST', '/api/channels', { token: owner.token, body: { groupDid, name: 'general' } })).body.channelId;
    const mods = (await h.request('POST', '/api/channels', { token: owner.token, body: { groupDid, name: 'mods', readRoles: ['mods'] } })).body.channelId;
    expect(open).toStartWith(`at:space/${groupDid}/${NSID.channelSpace}/`);
    const sent = await h.request('POST', '/api/channels/messages', { token: member.token, body: { channelId: open, text: 'hello' } });
    expect(sent.status).toBe(200);
    expect((await h.index.getChannelMessage(sent.body.uri))!.seq).toBe(1);
    expect((await h.request('POST', '/api/channels/messages', { token: member.token, body: { channelId: mods, text: 'let me in' } })).status).toBe(403);
    const reply = await h.request('POST', '/api/channels/messages', { token: owner.token, body: { channelId: open, text: 'hi', replyTo: sent.body.uri } });
    expect(reply.status).toBe(200);
    expect(h.index.notifications.some((n) => n.kind === 'reply' && n.recipientDid === member.did)).toBe(true);
    expect((await h.request('POST', '/api/channels/messages', { token: owner.token, body: { channelId: mods, text: 'x', replyTo: sent.body.uri } })).status).toBe(400);
    expect((await h.request('PATCH', '/api/channels', { token: owner.token, body: { channelId: open, name: 'lobby' } })).status).toBe(200);
    expect(h.index.getChannel(open)!.name).toBe('lobby');
    expect((await h.request('DELETE', '/api/channels/messages', { token: owner.token, query: { uri: sent.body.uri } })).status).toBe(403);
    expect((await h.request('DELETE', '/api/channels', { token: member.token, query: { channelId: open } })).status).toBe(403);
    expect((await h.request('DELETE', '/api/channels', { token: owner.token, query: { channelId: open } })).status).toBe(200);
    expect(h.index.getChannel(open)).toBeUndefined();
  });
});

/**
 * Holds the gateway's `method` once it has done its work, for the first call `when` picks, so a test
 * can act while the request is on its way. `reached` resolves when that call gets there.
 */
function hold<M extends 'putRecord' | 'updateChannel'>(h: Harness, method: M, when: (input: Parameters<Harness['gateway'][M]>[0]) => boolean) {
  const real = h.gateway[method].bind(h.gateway) as (input: unknown) => Promise<unknown>;
  let reach!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((r) => (reach = r));
  const gate = new Promise<void>((r) => (release = r));
  let held = false;
  (h.gateway as unknown as Record<string, unknown>)[method] = async (input: Parameters<Harness['gateway'][M]>[0]) => {
    const result = await real(input);
    if (!held && when(input)) {
      held = true;
      reach();
      await gate;
    }
    return result;
  };
  return { reached, release };
}

describe('writes on their way', () => {
  test('an edit landing after a moderator’s hide does not undo it, for a post or a comment', async () => {
    const { h, owner, member, groupDid } = await setup();
    const post = (await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'abuse' } })).body.uri;
    const comment = (await h.request('POST', '/api/comments', { token: member.token, body: { postUri: post, text: 'abusive' } })).body.uri;
    for (const [uri, path] of [[post, '/api/posts'], [comment, '/api/comments']] as const) {
      const edit = hold(h, 'putRecord', (x) => x.actor === member.did);
      const editing = h.request('PATCH', path, { token: member.token, body: { uri, text: 'edited' } });
      await edit.reached;
      expect((await h.request('POST', '/api/moderation/hide', { token: owner.token, body: { uri, hidden: true } })).status).toBe(200);
      edit.release();
      expect((await editing).status).toBe(200);
      const row = path === '/api/posts' ? await h.index.getPost(uri) : await h.index.getComment(uri);
      expect(row).toMatchObject({ text: 'edited', hidden: true });
    }
  });

  test('a channel rename landing after another admin restricts it keeps the restriction', async () => {
    const { h, owner, groupDid } = await setup();
    const role = (await h.request('PUT', `/api/groups/${groupDid}/roles`, { token: owner.token, body: { name: 'Core', color: 'sky', powers: [], canAssign: [] } })).body.roleId;
    const channelId = (await h.request('POST', '/api/channels', { token: owner.token, body: { groupDid, name: 'plans' } })).body.channelId;
    const rename = hold(h, 'updateChannel', (x) => x.info !== undefined);
    const renaming = h.request('PATCH', '/api/channels', { token: owner.token, body: { channelId, name: 'plans 2' } });
    await rename.reached;
    expect((await h.request('PATCH', '/api/channels', { token: owner.token, body: { channelId, readRoles: [role] } })).status).toBe(200);
    rename.release();
    expect((await renaming).status).toBe(200);
    expect(h.index.getChannel(channelId)).toMatchObject({ name: 'plans 2', readRoles: JSON.stringify([role]) });
  });

  test('a post or channel message from someone removed while it was on its way is taken back, not indexed', async () => {
    const { h, owner, member, groupDid } = await setup();
    const channelId = (await h.request('POST', '/api/channels', { token: owner.token, body: { groupDid, name: 'general' } })).body.channelId;
    const sends = [
      ['/api/posts', { groupDid, text: 'posted after removal' }],
      ['/api/channels/messages', { channelId, text: 'sent after removal' }],
    ] as const;
    for (const [path, body] of sends) {
      if (!h.index.getMembership(groupDid, member.did)) await h.join(member, groupDid);
      const send = hold(h, 'putRecord', (x) => x.actor === member.did);
      const sending = h.request('POST', path, { token: member.token, body });
      await send.reached;
      expect((await h.request('DELETE', `/api/groups/${groupDid}/members`, { token: owner.token, query: { memberDid: member.did } })).status).toBe(200);
      send.release();
      expect((await sending).status).toBe(403);
    }
    expect(h.index.allPosts().filter((p) => p.authorDid === member.did)).toEqual([]);
    expect((await h.index.listChannelMessages(channelId)).filter((m) => m.authorDid === member.did)).toEqual([]);
    const left: string[] = [];
    for (const type of [NSID.boardSpace, NSID.channelSpace]) {
      const space: SpaceRef = type === NSID.boardSpace ? { authority: groupDid, type, skey: 'self' } : (parseSpaceUri(channelId) as SpaceRef);
      for await (const rec of h.gateway.readSpace(space)) if (rec.uri.includes(member.did)) left.push(rec.uri);
    }
    expect(left).toEqual([]);
  });
});

describe('notifications reach only those who may read them', () => {
  test('someone removed, or without a channel’s role, hears nothing more of it', async () => {
    const { h, owner, member, groupDid } = await setup('private');
    const ex = await h.user('ex');
    await h.join(ex, groupDid, owner);
    const role = (await h.request('PUT', `/api/groups/${groupDid}/roles`, { token: owner.token, body: { name: 'Core', color: 'sky', powers: [], canAssign: [] } })).body.roleId;
    await h.request('PUT', `/api/groups/${groupDid}/members/roles`, { token: owner.token, body: { memberDid: member.did, roles: [role] } });
    const core = (await h.request('POST', '/api/channels', { token: owner.token, body: { groupDid, name: 'core', readRoles: [role] } })).body.channelId;
    const post = (await h.request('POST', '/api/posts', { token: ex.token, body: { groupDid, text: 'hello' } })).body.uri;
    const comment = (await h.request('POST', '/api/comments', { token: ex.token, body: { postUri: post, text: 'first' } })).body.uri;
    const message = (await h.request('POST', '/api/channels/messages', { token: member.token, body: { channelId: core, text: 'yo' } })).body.uri;
    await h.request('DELETE', `/api/groups/${groupDid}/members`, { token: owner.token, query: { memberDid: ex.did } });
    await h.request('PUT', `/api/groups/${groupDid}/members/roles`, { token: owner.token, body: { memberDid: member.did, roles: [] } });
    const before = h.index.notifications.length;
    await h.request('POST', '/api/comments', { token: owner.token, body: { postUri: post, text: 'now that they are gone' } });
    await h.request('POST', '/api/comments', { token: owner.token, body: { postUri: post, parentUri: comment, text: 'a reply' } });
    await h.request('POST', '/api/channels/messages', { token: owner.token, body: { channelId: core, replyTo: message, text: 'core only' } });
    expect(h.index.notifications.slice(before)).toEqual([]);
  });
});

describe('moderation', () => {
  test('reports reach the queue; only moderators hide and resolve', async () => {
    const { h, owner, member, outsider, groupDid } = await setup();
    const post = (await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'Buy cheap leashes at spam.example' } })).body.uri;
    expect((await h.request('POST', '/api/reports', { token: outsider.token, body: { groupDid, subject: post, reason: 'spam' } })).status).toBe(200);
    expect((await h.request('POST', '/api/reports', { token: outsider.token, body: { groupDid, subject: post, reason: 'bogus' } })).status).toBe(400);
    expect((await h.request('POST', '/api/moderation/hide', { token: member.token, body: { uri: post, hidden: true } })).status).toBe(403);
    expect((await h.request('GET', `/api/groups/${groupDid}/moderation/queue`, { token: member.token })).status).toBe(403);
    expect((await h.request('POST', '/api/moderation/hide', { token: owner.token, body: { uri: post, hidden: true } })).status).toBe(200);
    expect((await h.index.getPost(post))!.hidden).toBe(true);
    const queue = await h.request('GET', `/api/groups/${groupDid}/moderation/queue`, { token: owner.token });
    expect(queue.body.subjects).toEqual([
      { subject: post, status: 'open', reportCount: 1, updatedAt: h.clock.now, author: expect.objectContaining({ did: member.did }), excerpt: 'Buy cheap leashes at spam.example', hidden: true },
    ]);
    expect((await h.request('POST', '/api/moderation/resolve', { token: member.token, body: { groupDid, subject: post } })).status).toBe(403);
    expect((await h.request('POST', '/api/moderation/resolve', { token: owner.token, body: { groupDid, subject: post } })).status).toBe(200);
    expect((await h.request('POST', '/api/comments', { token: owner.token, body: { postUri: post, text: 'x' } })).status).toBe(403);
  });

  test('outsiders cannot report in private groups', async () => {
    const { h, member, outsider, groupDid } = await setup('private');
    const post = (await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'x' } })).body.uri;
    expect((await h.request('POST', '/api/reports', { token: outsider.token, body: { groupDid, subject: post, reason: 'spam' } })).status).toBe(404);
  });
});
