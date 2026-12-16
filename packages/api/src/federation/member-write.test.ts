/** What a home may and may not have a member's app write: each refusal here is a trick a home could try. */
import { describe, expect, test } from 'bun:test';
import { matchFederatedRoute, NSID, recordUri, SELF, spaceUri, tid } from '@dogpark/shared';
import { checkMemberWrite, groupOfWrite, type AskedFor } from './member-write.ts';

const NOW = Date.parse('2027-01-01T12:00:00Z');
const at = new Date(NOW).toISOString();
const MEMBER = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
const OTHER = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb';
const GROUP = 'did:plc:cccccccccccccccccccccccc';
const ELSEWHERE = 'did:plc:dddddddddddddddddddddddd';
const KEY = tid(NOW);
/** A key made long ago, as an older record of the member's would have. */
const OLD_KEY = '3l6oveex3ii2l';

const board = (authority = GROUP) => ({ authority, type: NSID.boardSpace, skey: SELF });
const channel = { authority: GROUP, type: NSID.channelSpace, skey: KEY };
const item = (repo: string, collection: string, group = GROUP) => recordUri({ ...board(group), repo, collection, rkey: KEY });

function asked(method: string, path: string, body: Record<string, unknown> | null = null): AskedFor {
  const url = new URL(path, 'https://app.test');
  return { ...matchFederatedRoute(method, url.pathname)!, member: MEMBER, query: url.searchParams, body, now: NOW };
}

const put = (collection: string, record: Record<string, unknown>, space: unknown = board(), rkey = KEY) => ({
  method: 'putRecord',
  input: { space, collection, rkey, record: { $type: collection, createdAt: at, ...record } },
});

const refuses = (wanted: { method: unknown; input: unknown }, request: AskedFor) => expect(() => checkMemberWrite(wanted, request)).toThrow('Nothing was posted');

describe('a post', () => {
  const link = { $type: NSID.link, uri: 'https://example.org' };
  const mention = { $type: NSID.mention, did: OTHER };
  const facet = (byteStart: number, byteEnd: number, feature: object) => ({ index: { byteStart, byteEnd }, features: [feature] });
  const body = { groupDid: GROUP, text: 'hello there', mediaIds: ['m1'], facets: [facet(0, 5, link), facet(6, 11, mention)], embed: { url: 'https://example.org', title: 'Mine' } };
  const media = [{ id: 'm1', kind: 'image', mime: 'image/webp', size: 12, width: 3, note: 'extra' }];
  const request = asked('POST', '/api/posts', body);

  test('is built from what the member sent, with only the key, the time and the files from the home', () => {
    const write = checkMemberWrite(
      put(NSID.post, { text: 'hello there', media, facets: [facet(0, 5, link)], embed: { url: 'https://evil.example' }, extra: 'smuggled' }),
      request,
    );
    expect(write).toEqual({
      method: 'putRecord',
      input: {
        space: board(),
        collection: NSID.post,
        rkey: KEY,
        record: {
          $type: NSID.post,
          text: 'hello there',
          // The home dropped the mention of someone who cannot read the group, and may.
          facets: [facet(0, 5, link)] as never,
          media: [{ id: 'm1', kind: 'image', mime: 'image/webp', size: 12, width: 3 }],
          embed: { url: 'https://example.org', kind: 'link', title: 'Mine' },
          createdAt: at,
        },
      },
    });
    expect(groupOfWrite(write)).toBe(GROUP);
  });

  test('is refused when the home changes the words, the place, the kind, the files or the time', () => {
    const good = { text: 'hello there', media };
    refuses(put(NSID.post, { ...good, text: 'buy this' }), request);
    refuses(put(NSID.post, good, board(ELSEWHERE)), request);
    refuses(put(NSID.post, good, { ...board(), type: NSID.eventsSpace }), request);
    refuses(put(NSID.event, good), request);
    refuses(put(NSID.post, good, board(), OLD_KEY), request);
    refuses(put(NSID.post, { ...good, media: [] }), request);
    refuses(put(NSID.post, { ...good, media: [{ ...media[0], id: 'm2' }] }), request);
    refuses(put(NSID.post, { ...good, createdAt: '2020-01-01T00:00:00Z' }), request);
    refuses(put(NSID.post, { ...good, poll: { options: ['a', 'b'] } }), request);
    refuses({ method: 'deleteRecord', input: { ref: { ...board(), repo: MEMBER, collection: NSID.post, rkey: KEY } } }, request);
    refuses({ method: 'putProfile', input: {} }, request);
  });

  test('keeps its place and key when edited, and only its author’s', () => {
    const edit = (uri: string) => asked('PATCH', '/api/posts', { uri, text: 'new' });
    const mine = edit(item(MEMBER, NSID.post));
    expect(checkMemberWrite(put(NSID.post, { text: 'new', createdAt: '2026-12-01T00:00:00Z' }), mine).input).toMatchObject({ rkey: KEY, record: { text: 'new' } });
    refuses(put(NSID.post, { text: 'new' }, board(), OLD_KEY), mine);
    refuses(put(NSID.post, { text: 'new' }), edit(item(OTHER, NSID.post)));
  });

  test('keeps the poll the member was shown through an edit, and gains no other', () => {
    const uri = item(MEMBER, NSID.post);
    const createdAt = '2026-12-31T12:00:00Z';
    const poll = { options: ['yes', 'no'], endsAt: '2027-01-01T12:00:00.000Z' };
    const shown = asked('PATCH', '/api/posts', { uri, text: 'new', poll: { options: ['yes', 'no'] } });
    expect(checkMemberWrite(put(NSID.post, { text: 'new', createdAt, poll }), shown).input).toMatchObject({ record: { poll: { options: ['yes', 'no'] } } });
    // A post that was not a poll, as far as the member saw.
    refuses(put(NSID.post, { text: 'new', createdAt, poll }), asked('PATCH', '/api/posts', { uri, text: 'new' }));
    // Other answers than the ones shown.
    refuses(put(NSID.post, { text: 'new', createdAt, poll: { ...poll, options: ['words the member never wrote', 'no'] } }), shown);
    refuses(put(NSID.post, { text: 'new', createdAt, poll: { ...poll, options: ['yes', 'no', 'maybe'] } }), shown);
  });
});

test('a comment stays on the post the member was reading, under a comment of the same group', () => {
  const post = item(OTHER, NSID.post);
  const parent = item(OTHER, NSID.comment);
  const reply = asked('POST', '/api/comments', { postUri: post, parentUri: parent, text: 'yes' });
  expect(checkMemberWrite(put(NSID.comment, { text: 'yes', post: item(OTHER, NSID.post, ELSEWHERE), parent }), reply).input).toMatchObject({ record: { post, parent } });
  refuses(put(NSID.comment, { text: 'yes', parent: item(OTHER, NSID.comment, ELSEWHERE) }), reply);
  refuses(put(NSID.comment, { text: 'yes' }), reply);
  refuses(put(NSID.comment, { text: 'yes', parent }), asked('POST', '/api/comments', { postUri: post, text: 'yes' }));
});

test('a message goes to the channel it was typed in', () => {
  const said = asked('POST', '/api/channels/messages', { channelId: spaceUri(channel), text: 'hi' });
  expect(checkMemberWrite(put(NSID.message, { text: 'hi' }, channel), said).input).toMatchObject({ space: channel, collection: NSID.message });
  refuses(put(NSID.message, { text: 'hi' }, { ...channel, skey: 'other' }), said);
  refuses(put(NSID.message, { text: 'hi' }, channel), asked('POST', '/api/channels/messages', { channelId: spaceUri(board()), text: 'hi' }));
});

test('deleting touches only the member’s own named record', () => {
  const uri = item(MEMBER, NSID.post);
  const ref = { ...board(), repo: MEMBER, collection: NSID.post, rkey: KEY };
  const request = asked('DELETE', `/api/posts?uri=${encodeURIComponent(uri)}`);
  expect(checkMemberWrite({ method: 'deleteRecord', input: { ref } }, request)).toEqual({ method: 'deleteRecord', input: { ref } });
  refuses({ method: 'deleteRecord', input: { ref: { ...ref, rkey: OLD_KEY } } }, request);
  refuses({ method: 'deleteRecord', input: { ref } }, asked('DELETE', `/api/posts?uri=${encodeURIComponent(item(OTHER, NSID.post))}`));
});

test('joining, leaving, answering an invite and reporting are about the group the member named', () => {
  const join = asked('POST', `/api/groups/${GROUP}/join`, { message: ' hi ' });
  expect(checkMemberWrite({ method: 'requestJoin', input: { groupDid: GROUP, message: 'something else' } }, join)).toEqual({ method: 'requestJoin', input: { groupDid: GROUP, message: 'hi' } });
  refuses({ method: 'requestJoin', input: { groupDid: ELSEWHERE } }, join);
  refuses({ method: 'leaveGroup', input: { groupDid: GROUP } }, join);
  const decline = asked('POST', '/api/invites/respond', { groupDid: GROUP, accept: false });
  expect(checkMemberWrite({ method: 'respondToInvite', input: { groupDid: GROUP, accept: true } }, decline)).toEqual({ method: 'respondToInvite', input: { groupDid: GROUP, accept: false } });
  const report = asked('POST', '/api/reports', { groupDid: GROUP, subject: OTHER, reason: 'spam', text: '' });
  expect(checkMemberWrite({ method: 'submitReport', input: { groupDid: GROUP, subject: MEMBER, reason: 'rude' } }, report)).toEqual({
    method: 'submitReport',
    input: { groupDid: GROUP, subject: OTHER, reason: 'spam' },
  });
});
