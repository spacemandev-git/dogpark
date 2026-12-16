/**
 * The app's side of a write a home hands back (docs/federation.md, "Writes"): what may be done in
 * the member's name, decided from what the member asked for and not from what the home says.
 *
 * A home runs somebody else's server. It validates the request against its own group, then asks the
 * member's app to write the record, since only the app can act at the member's account server. If
 * the app wrote whatever came back, any home could put words in its visitors' mouths, in any group
 * they belong to. So everything a request already says (the group, the text, the link, the files,
 * which record) is taken from the request. From the home comes only what the member cannot know:
 * the new record's key and time, the stored files' details, and which comment a deep reply hangs
 * from. Anything that does not fit is refused, and nothing is written.
 *
 * Pure, so the tests beside it can be every trick a home might try.
 */

import {
  FEDERATED_ROUTES,
  isDid,
  LIMITS,
  MEDIA_KINDS,
  NSID,
  parseRecordUri,
  parseSpaceUri,
  POLL_DURATION_MS,
  checkPollOptions,
  pollFromRecord,
  pollRecord,
  REPORT_REASONS,
  sanitizeFacets,
  SELF,
  tidTime,
  type Facet,
  type MatchedRoute,
  type MediaRef,
  type MemberWriteMethod,
  type ReportReason,
  type SpaceRecordRef,
  type SpaceRef,
} from '@dogpark/shared';
import { sanitizeEmbed } from '../domain/content.ts';
import { ApiError } from '../errors.ts';

/** A write this app will make as `actor`: the gateway call of the same name, without the actor. */
export type MemberWrite =
  | { method: 'putRecord'; input: { space: SpaceRef; collection: string; rkey: string; record: Record<string, unknown> } }
  | { method: 'deleteRecord'; input: { ref: SpaceRecordRef } }
  | { method: 'requestJoin'; input: { groupDid: string; message?: string } }
  | { method: 'cancelJoinRequest' | 'leaveGroup'; input: { groupDid: string } }
  | { method: 'respondToInvite'; input: { groupDid: string; accept: boolean } }
  | { method: 'submitReport'; input: { groupDid: string; subject: string; reason: ReportReason; text?: string } };

/** What the member asked the home for: the request this app forwarded. */
export interface AskedFor extends MatchedRoute {
  /** The signed-in member. */
  member: string;
  query: URLSearchParams;
  /** The parsed JSON body, or null. */
  body: Record<string, unknown> | null;
  now: number;
}

/** How far a new record's time may be from ours. */
const CLOCK_MS = 10 * 60_000;

function refused(why: string): never {
  // For the log and the tests; the member is told only that the group's home misbehaved.
  throw new ApiError('UpstreamFailure', 'That group’s server asked for something you did not. Nothing was posted.', { cause: new Error(`federation: ${why}`) });
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

const BOARD = (group: string): SpaceRef => ({ authority: group, type: NSID.boardSpace, skey: SELF });

function sameSpace(a: unknown, b: SpaceRef): boolean {
  const space = object(a);
  return !!space && space.authority === b.authority && space.type === b.type && space.skey === b.skey;
}

/** The record the member named by `uri`, which must be their own and of this kind. */
function ownRecord(uri: string, member: string, collection: string, spaceType: string): SpaceRecordRef {
  const ref = parseRecordUri(uri);
  if (!ref || ref.repo !== member || ref.collection !== collection || ref.type !== spaceType) refused('the record is not the member’s own');
  if (spaceType === NSID.boardSpace && ref.skey !== SELF) refused('that is not a group’s board');
  return ref;
}

/** Facets the member wrote that the home kept: it drops a mention of someone who cannot read the place. */
function keptFacets(asked: Record<string, unknown>, record: Record<string, unknown>): Facet[] {
  const kept = new Set((Array.isArray(record.facets) ? record.facets : []).map((f) => facetKey(f as Facet)));
  return sanitizeFacets(text(asked.text), asked.facets).filter((facet) => kept.has(facetKey(facet)));
}

function facetKey(facet: Facet): string {
  const features = (Array.isArray(facet?.features) ? facet.features : []).map((f) => ('did' in f ? `d${f.did}` : 'uri' in f ? `u${f.uri}` : ''));
  return `${facet?.index?.byteStart}-${facet?.index?.byteEnd} ${features.join(' ')}`;
}

const count = (value: unknown): number | undefined => (Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : undefined);

/** The stored files, which only the home knows, held to the uploads the member attached, in their order. */
function attached(asked: Record<string, unknown>, record: Record<string, unknown>): MediaRef[] {
  const ids = Array.isArray(asked.mediaIds) ? asked.mediaIds : [];
  const media = record.media === undefined ? [] : record.media;
  if (!Array.isArray(media) || media.length !== ids.length || ids.length > LIMITS.attachmentsPerItem) refused('the files are not the ones attached');
  return media.map((raw, i) => {
    const m = object(raw);
    const size = count(m?.size);
    if (!m || m.id !== ids[i] || typeof m.id !== 'string' || size === undefined) refused('the files are not the ones attached');
    const kind = MEDIA_KINDS.find((k) => k === m.kind) ?? refused('a file of an unknown kind');
    const mime = text(m.mime);
    if (!/^[\w.+-]{1,64}\/[\w.+-]{1,64}$/.test(mime)) refused('a file of an unknown type');
    const ref: MediaRef = { id: m.id, kind, mime, size };
    if (typeof m.sha256 === 'string' && /^[0-9a-f]{64}$/.test(m.sha256)) ref.sha256 = m.sha256;
    for (const key of ['width', 'height', 'durationMs'] as const) {
      const n = count(m[key]);
      if (n !== undefined) ref[key] = n;
    }
    if (typeof m.name === 'string') ref.name = m.name.slice(0, 255);
    if (typeof m.alt === 'string') ref.alt = m.alt.slice(0, LIMITS.altTextMax);
    return ref;
  });
}

/** The time on a new record is now; an edited one keeps the time it had, which only the home has at hand. */
function createdAt(record: Record<string, unknown>, isNew: boolean, now: number): string {
  const at = Date.parse(text(record.createdAt));
  if (!Number.isFinite(at)) refused('the record has no time');
  if (at > now + CLOCK_MS || (isNew && at < now - CLOCK_MS)) refused('the record’s time is wrong');
  return new Date(at).toISOString();
}

function putRecord(asked: AskedFor, input: Record<string, unknown>): MemberWrite {
  const body = asked.body ?? refused('there is nothing to write');
  const record = object(input.record) ?? refused('there is no record');
  const isNew = asked.route.startsWith('POST ');
  const { member, now } = asked;

  let space: SpaceRef;
  let collection: string;
  let rkey = text(input.rkey);
  const links: Record<string, unknown> = {};

  // A key made now cannot be the key of something the member wrote before, which a put would replace.
  if (isNew && Math.abs((tidTime(rkey) ?? 0) - now) > CLOCK_MS) refused('the record’s key is not a new one');

  if (asked.route === 'POST /api/posts') {
    if (!isDid(body.groupDid)) refused('no group was named');
    space = BOARD(body.groupDid);
    collection = NSID.post;
    const poll = object(body.poll);
    if (poll) {
      const checked = checkPollOptions(poll.options);
      if ('error' in checked) refused('the poll is not valid');
      links.poll = pollRecord({ options: checked.options, endsAt: Date.parse(createdAt(record, true, now)) + POLL_DURATION_MS });
    } else if (record.poll !== undefined) refused('a poll nobody asked for');
  } else if (asked.route === 'PATCH /api/posts') {
    const ref = ownRecord(text(body.uri), member, NSID.post, NSID.boardSpace);
    space = BOARD(ref.authority);
    collection = NSID.post;
    rkey = ref.rkey;
    // A poll stays through an edit of its question. Only the home has its end at hand; its options
    // must be the ones the member was shown (`poll` in the request), or the home would have the
    // member sign answers they never wrote.
    if (record.poll !== undefined) {
      const at = Date.parse(createdAt(record, false, now));
      const poll = pollFromRecord(record.poll, at) ?? refused('the poll is not valid');
      const shown = object(body.poll)?.options;
      if (!Array.isArray(shown) || shown.length !== poll.options.length || shown.some((o, i) => o !== poll.options[i])) {
        refused('a poll the member was not shown');
      }
      links.poll = pollRecord(poll);
    }
  } else if (asked.route === 'POST /api/comments') {
    const post = parseRecordUri(text(body.postUri));
    if (!post || post.collection !== NSID.post || post.type !== NSID.boardSpace || post.skey !== SELF) refused('that is not a post');
    space = BOARD(post.authority);
    collection = NSID.comment;
    links.post = text(body.postUri);
    // A reply deeper than the limit hangs from an ancestor, so the parent may not be the one named;
    // it must still be a comment in the same group, and only where the member was replying.
    if (record.parent !== undefined) {
      const parent = parseRecordUri(text(record.parent));
      if (!body.parentUri || !parent || parent.collection !== NSID.comment || !sameSpace(parent, space)) refused('a reply to something else');
      links.parent = text(record.parent);
    } else if (body.parentUri) refused('the reply lost its parent');
  } else if (asked.route === 'PATCH /api/comments') {
    const ref = ownRecord(text(body.uri), member, NSID.comment, NSID.boardSpace);
    space = BOARD(ref.authority);
    collection = NSID.comment;
    rkey = ref.rkey;
    const post = parseRecordUri(text(record.post));
    if (!post || post.collection !== NSID.post || !sameSpace(post, space)) refused('the comment moved to another post');
    links.post = text(record.post);
    if (record.parent !== undefined) {
      const parent = parseRecordUri(text(record.parent));
      if (!parent || parent.collection !== NSID.comment || !sameSpace(parent, space)) refused('a reply to something else');
      links.parent = text(record.parent);
    }
  } else if (asked.route === 'POST /api/channels/messages') {
    const channel = parseSpaceUri(text(body.channelId));
    if (!channel || 'rkey' in channel || channel.type !== NSID.channelSpace) refused('that is not a channel');
    space = { authority: channel.authority, type: channel.type, skey: channel.skey };
    collection = NSID.message;
    if (body.replyTo) links.replyTo = text(body.replyTo);
  } else refused(`${asked.route} writes no record`);

  if (!sameSpace(input.space, space)) refused('the record is for another place');
  if (input.collection !== collection || record.$type !== collection) refused('the record is of another kind');
  if (input.rkey !== rkey) refused('the record is another one');
  if (text(record.text) !== text(body.text)) refused('the text is not what the member wrote');

  const embed = sanitizeEmbed(body.embed);
  const facets = keptFacets(body, record);
  const media = attached(body, record);
  return {
    method: 'putRecord',
    input: {
      space,
      collection,
      rkey,
      record: {
        $type: collection,
        text: text(body.text),
        ...(facets.length > 0 ? { facets } : {}),
        ...(media.length > 0 ? { media } : {}),
        ...(embed ? { embed } : {}),
        ...links,
        createdAt: createdAt(record, isNew, now),
      },
    },
  };
}

function deleteRecord(asked: AskedFor, input: Record<string, unknown>): MemberWrite {
  const uri = asked.query.get('uri') ?? '';
  const ref =
    asked.route === 'DELETE /api/posts'
      ? ownRecord(uri, asked.member, NSID.post, NSID.boardSpace)
      : asked.route === 'DELETE /api/comments'
        ? ownRecord(uri, asked.member, NSID.comment, NSID.boardSpace)
        : ownRecord(uri, asked.member, NSID.message, NSID.channelSpace);
  const named = object(input.ref);
  for (const key of ['authority', 'type', 'skey', 'repo', 'collection', 'rkey'] as const) if (named?.[key] !== ref[key]) refused('the record to delete is another one');
  return { method: 'deleteRecord', input: { ref } };
}

/**
 * The group a write is for. The app makes it only where that group's own public record says it
 * lives at the home that asked (`Gateway.deploymentOf`): a home could otherwise show a group of
 * somebody else's as one of its own, and have its visitors' words written there.
 */
export function groupOfWrite(write: MemberWrite): string {
  if (write.method === 'putRecord') return write.input.space.authority;
  if (write.method === 'deleteRecord') return write.input.ref.authority;
  return write.input.groupDid;
}

/**
 * The write to make for `wanted`, built from what the member asked for, or an `ApiError` when the
 * home wants anything else.
 */
export function checkMemberWrite(wanted: { method: unknown; input: unknown }, asked: AskedFor): MemberWrite {
  const allowed: readonly MemberWriteMethod[] = FEDERATED_ROUTES[asked.route];
  const method = allowed.find((m) => m === wanted.method) ?? refused(`${asked.route} does not lead to ${String(wanted.method)}`);
  const input = object(wanted.input) ?? refused('the write has no input');

  if (method === 'putRecord') return putRecord(asked, input);
  if (method === 'deleteRecord') return deleteRecord(asked, input);

  const body = asked.body ?? {};
  const groupDid = asked.params.did ?? body.groupDid;
  if (!isDid(groupDid) || input.groupDid !== groupDid) refused('that is about another group');
  switch (method) {
    case 'requestJoin': {
      const message = text(body.message).trim();
      return { method, input: { groupDid, ...(message ? { message } : {}) } };
    }
    case 'cancelJoinRequest':
    case 'leaveGroup':
      return { method, input: { groupDid } };
    case 'respondToInvite':
      if (typeof body.accept !== 'boolean') refused('the invite was not answered');
      return { method, input: { groupDid, accept: body.accept } };
    case 'submitReport': {
      const reason = REPORT_REASONS.find((r) => r === body.reason) ?? refused('the report has no reason');
      const said = text(body.text).trim();
      return { method, input: { groupDid, subject: text(body.subject), reason, ...(said ? { text: said } : {}) } };
    }
  }
}
