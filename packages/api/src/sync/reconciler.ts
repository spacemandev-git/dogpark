/**
 * The reconciler: brings the index in line with atproto. It reads each group's state and spaces as
 * the Dog Park service account and writes what it finds, so records written by other apps, edits,
 * deletions and role or membership changes made elsewhere reach the index. It runs when the group
 * host tells us a space changed, and on a slow sweep over every group.
 *
 * Records are untrusted: each is checked (`records.ts`), and one that does not hold up is skipped.
 * A post, comment or channel message whose author may not write in the group's area (their last
 * location is outside it, or unknown) is not indexed when first seen: the API refuses such writes
 * too, but a member can write to their own PDS directly.
 *
 * The API also writes the index itself, right after it writes atproto, so a pass can be reading a
 * source while a route changes a row that mirrors it, and what the pass read may be older than
 * what the index now holds. A pass therefore notes the rows the index held BEFORE it reads their
 * source, and writes or deletes a row only where what it read differs from that note and the index
 * still holds the note. A row a route wrote in the meantime is left alone and the pass runs again.
 * Comparing with the note also means a pass writes what changed, not every row of the group.
 * A row the note did not have is the one case the note cannot guard (a route may have added and
 * deleted it meanwhile), so a pass that makes one runs once more (`Pass.created`).
 *
 * "Still holds the note" has to count a write a route has sent that the index does not show yet,
 * so for the tables the index keeps in memory the look and the write happen together inside
 * `index.whenSettled` (`writeIfUntouched`). Posts, comments and channel messages are looked up
 * with a query instead, and a route's edit sent while that query is out can still be overwritten
 * by an older edit another app made; the next pass puts it right.
 *
 * The sweep is a safety net under the group host's notices, and it asks before it reads. Each
 * space has a revision on its host (`Gateway.spaceRevision`, one request when nothing moved); the
 * revision is taken BEFORE a space is read and kept after the read finished (`social_sync_marks`,
 * so a restart resumes), and a sweep reads only the spaces whose revision moved since. The host
 * does not move a revision for everything (a policy change, a space made or deleted, a new
 * handle, a PDS that gave up telling it), so every group still gets a full read once a day, at a
 * time spread evenly across the day. A group that fails backs off alone.
 *
 * A writer whose own server failed this time (`Gateway.readSpace`'s `unread`) is not a writer who
 * deleted everything or left: their rows are kept as they are, and the space's revision is not kept,
 * so the next sweep reads it again. An author a site admin shut out (`blocks.ts`) gets nothing new
 * indexed, and what is there is hidden while the block lasts; a moderator's hide is a label, so it
 * outlasts an unblock.
 *
 * Records left out (malformed, by an author outside the group's area, or by one shut out) are counted
 * per group and kind in the log, never with their content, author or anyone's location.
 */

import {
  LIMITS,
  NSID,
  pollFromRecord,
  samePoll,
  SELF,
  spaceUri,
  type SpaceRef,
} from '@dogpark/shared';
import type { ChannelRow, EventRow, GroupInput, SyncMarkRow } from '@dogpark/index';
import type { SpaceRecord } from '../atproto/gateway.ts';
import type { Deps, Reconciler } from '../context.ts';
import type { ShutOut } from './blocks.ts';
import { areaRefusal } from '../domain/access.ts';
import { roleInput } from '../domain/groups.ts';
import {
  asObj,
  channelInfoOf,
  contentOf,
  eventOf,
  flairOf,
  recordTime,
  recordUriIn,
  settingsOf,
} from './records.ts';

export interface ReconcilerOptions {
  /** Time between sweeps. */
  sweepIntervalMs?: number;
  /** Groups reconciled at once during a sweep. */
  concurrency?: number;
  /** How often each group is read in full whatever its revisions say. */
  fullReadMs?: number;
  /** Authors whose content is not indexed and is hidden where it was (`blocks.ts`). None without it. */
  shutOut?: ShutOut;
}

// A safety net under the notices, which already cover a lapsed registration (`registrationExpired`):
// each revision asked costs a credential (two requests, it lasts ten minutes) and one listing.
const SWEEP_MS = 30 * 60_000;
const FULL_READ_MS = 24 * 60 * 60_000;
/** How often the service account's group list is fetched; between, the index's groups are swept. */
const LIST_GROUPS_MS = 60 * 60_000;
/** The group host forgets a removed writer after 72 hours, so an older revision is not asked after. */
const MARK_FRESH_MS = 72 * 60 * 60_000 - 60 * 60_000;
/** The revision kept for a space its host does not have, so its absence also counts as unchanged. */
const NO_SPACE = '-';
const BACKOFF_MIN_MS = 60_000;
const BACKOFF_MAX_MS = 60 * 60_000;
/**
 * How often a pass is run again because a route wrote under it, or because it made a row, before
 * the next notice or sweep is left to settle it.
 */
const MAX_PASSES = 3;

/** One run of a reconcile. */
interface Pass {
  /** A row was left alone because a route wrote it while its source was being read. */
  raced: boolean;
  /**
   * A row the index did not hold was made from what the pass read. A route can add a row and
   * delete it again while the pass reads (a member who joined and was removed, a post made and
   * deleted), which leaves the index as the pass noted it, so nothing shows the pass that its read
   * is older than the deletion. Running once more, with a fresh note and a fresh read, deletes such
   * a row at once: a route deletes at atproto before it deletes in the index.
   */
  created: boolean;
  /** Records left out, by kind: malformed, by an author outside the group's area, or by one shut out. */
  skipped: Map<string, { malformed: number; outsideArea: number; blocked: number }>;
  /**
   * Writers whose repo could not be read (their server failed, was slow or sent too much). What
   * the index holds of theirs is kept as it is, never taken for deleted, and the revisions read are
   * not kept, so the next sweep reads the space again.
   */
  unread: Set<string>;
}

function skip(pass: Pass, kind: string, why: 'malformed' | 'outsideArea' | 'blocked'): void {
  const tally = pass.skipped.get(kind) ?? { malformed: 0, outsideArea: 0, blocked: 0 };
  tally[why]++;
  pass.skipped.set(kind, tally);
}

export function createReconciler(deps: Deps, options: ReconcilerOptions = {}): Reconciler {
  const { index, gateway, log, now, secrets, media } = deps;
  const sweepMs = options.sweepIntervalMs ?? SWEEP_MS;
  const concurrency = options.concurrency ?? 4;
  const fullReadMs = options.fullReadMs ?? FULL_READ_MS;

  // ----- One run at a time per key, and one more after it if asked again meanwhile -----------

  const running = new Map<string, { done: Promise<void>; again: boolean }>();
  const serial = (key: string, fn: () => Promise<void>): Promise<void> => {
    const current = running.get(key);
    if (current) {
      current.again = true;
      return current.done;
    }
    const entry = { done: Promise.resolve(), again: false };
    entry.done = (async () => {
      try {
        do {
          entry.again = false;
          await fn();
        } while (entry.again);
      } finally {
        running.delete(key);
      }
    })();
    running.set(key, entry);
    return entry.done;
  };

  const collect = async (pass: Pass, space: SpaceRef): Promise<SpaceRecord[]> => {
    const out: SpaceRecord[] = [];
    for await (const rec of gateway.readSpace(space, pass.unread)) out.push(rec);
    return out;
  };

  /** Of the authors of `records`, those shut out (`ReconcilerOptions.shutOut`). */
  const shutOutOf = async (records: SpaceRecord[], groupDid: string): Promise<Set<string>> =>
    options.shutOut ? options.shutOut(records.filter((r) => r.ref.repo !== groupDid).map((r) => r.ref.repo)) : new Set();

  const takedownsIn = (space: SpaceRef, records: SpaceRecord[]): Set<string> => {
    const prefix = `${spaceUri(space)}/`;
    const out = new Set<string>();
    const at = now();
    for (const rec of records) {
      if (rec.ref.repo !== space.authority || rec.ref.collection !== NSID.label) continue;
      const v = asObj(rec.value);
      if (!v || v.val !== '!takedown' || v.neg === true || typeof v.uri !== 'string' || !v.uri.startsWith(prefix)) continue;
      const exp = typeof v.exp === 'string' ? Date.parse(v.exp) : NaN;
      if (Number.isFinite(exp) && exp <= at) continue;
      out.add(v.uri);
    }
    return out;
  };

  // ----- Rows noted before a read ------------------------------------------------------------

  /** Whether the pass may write a row it noted as `held`: only if the index still holds just that. */
  const untouched = (pass: Pass, held: object | undefined, live: object | undefined): boolean => {
    if (sameRow(held, live)) return true;
    pass.raced = true;
    return false;
  };

  /**
   * Sends `write` if the index still holds the row as noted. `live` reads the row as it is now.
   * The look and the send happen at a moment when no other write is on its way, so a write a
   * route has already sent cannot land underneath this one.
   */
  const writeIfUntouched = (pass: Pass, held: object | undefined, live: () => object | undefined, write: () => Promise<void>): Promise<void> =>
    index.whenSettled(async () => {
      if (!untouched(pass, held, live())) return;
      if (held === undefined) pass.created = true;
      await write();
    });

  /** The group's own rows as the index holds them now. Copies, taken before a source is read. */
  const noteGroup = (groupDid: string) => {
    const group = index.getGroup(groupDid);
    return {
      group: group && stripMaintained(group),
      roles: new Map(index.listRoles(groupDid).map((r) => [r.roleId, { ...r }])),
      members: new Map(index.listMembers(groupDid).map((m) => [m.memberDid, { ...m }])),
      channels: new Map(index.listChannels(groupDid).map((c) => [c.id, channelColumns(c)])),
    };
  };
  type Noted = ReturnType<typeof noteGroup>;

  const liveGroup = (groupDid: string) => {
    const group = index.getGroup(groupDid);
    return group && stripMaintained(group);
  };
  const liveChannel = (id: string) => {
    const channel = index.getChannel(id);
    return channel && channelColumns(channel);
  };

  // ----- Groups ----------------------------------------------------------------------------

  /**
   * Applies the board's group-authored records (settings and flairs) to the group and role rows.
   * `noted` is from before `records` were read.
   */
  const applyBoardGroupRecords = async (pass: Pass, groupDid: string, records: SpaceRecord[], noted: Pick<Noted, 'group' | 'roles'>) => {
    const held = noted.group;
    if (!held) return;
    let settings = null;
    const flairs = new Map<string, { color: string; emoji: string }>();
    for (const rec of records) {
      if (rec.ref.repo !== groupDid) continue;
      if (rec.ref.collection === NSID.settings && rec.ref.rkey === SELF) {
        settings = settingsOf(deps, rec.value, groupDid);
        if (!settings) skip(pass, 'settings', 'malformed');
      }
      if (rec.ref.collection === NSID.flair) {
        const flair = flairOf(rec.value);
        if (flair) flairs.set(rec.ref.rkey, flair);
        else skip(pass, 'flair', 'malformed');
      }
    }
    if (settings) {
      const next: GroupInput = {
        ...held,
        listed: settings.listed,
        area: settings.area ? JSON.stringify(settings.area) : '',
        createGroups: settings.createGroups,
        avatarUrl: settings.avatar ? media.url(settings.avatar.id) : held.avatarUrl,
        bannerUrl: settings.banner ? media.url(settings.banner.id) : held.bannerUrl,
      };
      if (!sameRow(next, held)) await writeIfUntouched(pass, held, () => liveGroup(groupDid), () => index.putGroup({ ...next, updatedAt: now() }));
    }
    for (const [roleId, role] of noted.roles) {
      const flair = flairs.get(roleId) ?? { color: '', emoji: '' };
      if (flair.color === role.color && flair.emoji === role.emoji) continue;
      const { id: _id, ...rest } = role;
      await writeIfUntouched(pass, role, () => index.getRole(groupDid, roleId), () => index.putRole({ ...rest, color: flair.color, emoji: flair.emoji }));
    }
  };

  const reconcileGroupPass = async (pass: Pass, groupDid: string) => {
    const noted = noteGroup(groupDid);
    const state = await gateway.readGroup(groupDid);
    for (const did of state?.unreadWriters ?? []) pass.unread.add(did);
    if (!state) {
      if (noted.group) {
        await writeIfUntouched(pass, noted.group, () => liveGroup(groupDid), () => {
          log.info('group gone; removing from index', { group: groupDid });
          return index.deleteGroup(groupDid);
        });
      }
      // Finishes a deletion whose own clean-up did not: the group leaves its community and every
      // app it was added to, and its room in the plan is free again.
      if (deps.communities.communityOf(groupDid) || noted.group) await deps.communities.forgetGroup(groupDid);
      await forgetMarks(groupDid);
      return;
    }
    const at = now();

    // The group row. The board's policy decides who can read; the settings record only repeats it.
    const fromHost = {
      handle: state.handle,
      name: state.displayName,
      description: state.description,
      joinPolicy: state.joinPolicy,
      visibility: state.boardPublic ? 'public' : 'private',
    };
    if (!noted.group) {
      // A group the index did not hold. If it does now, a route is making it: leave its rows to the route.
      await writeIfUntouched(pass, undefined, () => index.getGroup(groupDid), () =>
        index.putGroup({ did: groupDid, ...fromHost, avatarUrl: state.avatarUrl, bannerUrl: '', listed: state.boardPublic, area: '', createGroups: '', createdAt: at, updatedAt: at }),
      );
    } else {
      const held = noted.group;
      const next = { ...held, ...fromHost, avatarUrl: held.avatarUrl || state.avatarUrl };
      if (!sameRow(next, held)) await writeIfUntouched(pass, held, () => liveGroup(groupDid), () => index.putGroup({ ...next, updatedAt: at }));
    }

    // Roles. Flairs are the app's own, kept on the board; `roleInput` carries the held ones over.
    const positions: number[] = [];
    const roleIds = new Set<string>();
    for (const role of state.roles) {
      roleIds.add(role.roleId);
      const held = noted.roles.get(role.roleId);
      const next = roleInput(groupDid, role, held, positions);
      positions.push(next.position);
      if (held && sameRow({ ...next, id: held.id }, held)) continue;
      await writeIfUntouched(pass, held, () => index.getRole(groupDid, role.roleId), () => index.putRole(next));
    }
    for (const [roleId, held] of noted.roles) {
      if (!roleIds.has(roleId)) await writeIfUntouched(pass, held, () => index.getRole(groupDid, roleId), () => index.deleteRole(groupDid, roleId));
    }

    // Members.
    const memberDids = new Set<string>();
    for (const member of state.members) {
      memberDids.add(member.did);
      const held = noted.members.get(member.did);
      // A confirmation that could not be read this time is not taken back.
      const confirmed = held && pass.unread.has(member.did) ? held.confirmed : member.confirmed;
      const next = { groupDid, memberDid: member.did, roles: JSON.stringify(member.roles), joinedAt: member.joinedAt, confirmed };
      if (held && sameRow({ ...next, id: held.id }, held)) continue;
      await writeIfUntouched(pass, held, () => index.getMembership(groupDid, member.did), () => index.putMembership(next));
    }
    for (const [did, held] of noted.members) {
      if (!memberDids.has(did)) await writeIfUntouched(pass, held, () => index.getMembership(groupDid, did), () => index.deleteMembership(groupDid, did));
    }
    // Someone now in the group no longer waits to be let in.
    for (const did of memberDids) {
      if (index.getJoinRequest(groupDid, did)) await index.deleteJoinRequest(groupDid, did);
      if (index.getInvite(groupDid, did)) await index.deleteInvite(groupDid, did);
    }

    // Channels.
    const channelIds = new Set<string>();
    for (const channel of state.channels) {
      const id = spaceUri(channel.space);
      channelIds.add(id);
      const held = noted.channels.get(id);
      const readRoles = JSON.stringify(channel.readRoles);
      if (held) {
        if (held.readRoles !== readRoles) await writeIfUntouched(pass, held, () => liveChannel(id), () => index.putChannel({ ...held, readRoles }));
        continue;
      }
      // A channel the index did not hold: its info record names it.
      let info = null;
      for await (const rec of gateway.readSpace(channel.space, pass.unread)) {
        if (rec.ref.repo === groupDid && rec.ref.collection === NSID.channelInfo && rec.ref.rkey === SELF) info = channelInfoOf(rec.value, at);
      }
      const named = info;
      await writeIfUntouched(pass, undefined, () => liveChannel(id), () =>
        index.putChannel({ id, groupDid, name: named?.name ?? channel.space.skey, description: named?.description ?? '', readRoles, createdAt: named?.createdAt ?? at }),
      );
    }
    for (const [id, held] of noted.channels) {
      if (!channelIds.has(id)) await writeIfUntouched(pass, held, () => liveChannel(id), () => index.deleteChannel(id));
    }

    // Settings and flairs, from the board. Noted again: the rows above have just been written.
    const beforeBoard = noteGroup(groupDid);
    await applyBoardGroupRecords(pass, groupDid, await collect(pass, { authority: groupDid, type: NSID.boardSpace, skey: SELF }), beforeBoard);
  };

  // ----- Spaces ----------------------------------------------------------------------------

  const reconcileBoard = async (pass: Pass, space: SpaceRef) => {
    const groupDid = space.authority;
    const group = index.getGroup(groupDid);
    if (!group) return;
    // The index first, the space second. A post written and indexed while the space is being read
    // is then absent from what was noted and left alone, instead of being taken for a post whose
    // record is gone.
    const indexedPosts = new Map((await index.listPosts(groupDid)).map((p) => [p.uri, p]));
    const indexedComments = new Map((await index.listComments(groupDid)).map((c) => [c.uri, c]));
    const noted = noteGroup(groupDid);
    const records = await collect(pass, space);
    await applyBoardGroupRecords(pass, groupDid, records, noted);
    const takedowns = takedownsIn(space, records);
    // Shut out: nothing new is indexed, and what is there is hidden while they are. A moderator's
    // hide is a label, so it outlasts the block.
    const shut = await shutOutOf(records, groupDid);
    const prefix = `${spaceUri(space)}/`;
    const seen = new Set<string>();
    const at = now();
    // Read after the settings above were applied, so a new area counts for this pass.
    const areaOf = index.getGroup(groupDid) ?? group;
    // The area applies when a record is first indexed; an area changed later does not unpublish old content.
    const mayWrite = (author: string) => areaRefusal(index, areaOf, author) === null;

    // Posts first: comments need their post.
    const posts = new Map<string, { createdAt: number }>();
    for (const rec of records) {
      if (rec.ref.collection !== NSID.post || rec.ref.repo === groupDid) continue;
      const v = asObj(rec.value);
      const content = v && contentOf(deps, v, LIMITS.postTextMax, rec.ref.repo, groupDid);
      const createdAt = v && recordTime(v.createdAt, at);
      if (!v || !content || createdAt === null || createdAt === undefined) {
        skip(pass, 'post', 'malformed');
        continue;
      }
      const existing = indexedPosts.get(rec.uri);
      if (!existing && shut.has(rec.ref.repo)) {
        skip(pass, 'post', 'blocked');
        continue;
      }
      if (!existing && !mayWrite(rec.ref.repo)) {
        skip(pass, 'post', 'outsideArea');
        continue;
      }
      seen.add(rec.uri);
      posts.set(rec.uri, { createdAt });
      const hidden = takedowns.has(rec.uri) || shut.has(rec.ref.repo);
      const { facetList: _f, ...columns } = content;
      // A malformed poll is left out and the post kept. It closes a day after the post was first indexed.
      const pollOf = pollFromRecord(v.poll, existing?.createdAt ?? createdAt);
      const poll = pollOf ? JSON.stringify(pollOf) : '';
      const postColumns = (row: { text: string; facets: string; media: string; embed: string; editedAt: number; hidden: boolean; poll: string }) => ({ ...contentColumns(row), poll: row.poll });
      if (!existing) {
        pass.created = true;
        await index.putPost({ uri: rec.uri, groupDid, authorDid: rec.ref.repo, ...columns, createdAt, editedAt: 0, hidden, poll });
      } else if (existing.text !== columns.text || existing.facets !== columns.facets || existing.media !== columns.media || existing.embed !== columns.embed || !samePoll(existing.poll, poll)) {
        // An edit. If the author made it through the API just now, the route has indexed it already.
        const live = await index.getPost(rec.uri);
        if (!untouched(pass, postColumns(existing), live && postColumns(live))) continue;
        await index.putPost({ uri: rec.uri, groupDid, authorDid: rec.ref.repo, ...columns, createdAt: existing.createdAt, editedAt: at, hidden, poll: samePoll(existing.poll, poll) ? existing.poll : poll });
      } else if (existing.hidden !== hidden) {
        await index.setHidden(rec.uri, hidden);
      }
    }

    // Comments, parents before replies; a reply whose parent is missing waits for a later round.
    const pending = records.filter((r) => r.ref.collection === NSID.comment && r.ref.repo !== groupDid);
    const depthOf = new Map<string, { postUri: string; depth: number }>();
    for (let round = 0; round < LIMITS.commentDepthMax + 2 && pending.length > 0; round++) {
      for (let i = pending.length - 1; i >= 0; i--) {
        const rec = pending[i]!;
        const v = asObj(rec.value);
        const postUri = v && recordUriIn(v.post, prefix, NSID.post);
        const content = v && contentOf(deps, v, LIMITS.commentTextMax, rec.ref.repo, groupDid);
        const createdAt = v && recordTime(v.createdAt, at);
        if (!v || !postUri || !content || createdAt === null || createdAt === undefined || (!posts.has(postUri) && !indexedPosts.has(postUri))) {
          skip(pass, 'comment', 'malformed');
          pending.splice(i, 1);
          continue;
        }
        let parentUri = '';
        let depth = 0;
        if (v.parent !== undefined) {
          const parent = recordUriIn(v.parent, prefix, NSID.comment);
          if (!parent) {
            skip(pass, 'comment', 'malformed');
            pending.splice(i, 1);
            continue;
          }
          const known = depthOf.get(parent) ?? indexedComments.get(parent);
          if (!known) continue; // its parent may come in a later round
          if (known.postUri !== postUri) {
            skip(pass, 'comment', 'malformed');
            pending.splice(i, 1);
            continue;
          }
          parentUri = parent;
          depth = Math.min(known.depth + 1, LIMITS.commentDepthMax);
        }
        pending.splice(i, 1);
        const existing = indexedComments.get(rec.uri);
        if (!existing && shut.has(rec.ref.repo)) {
          skip(pass, 'comment', 'blocked');
          continue;
        }
        if (!existing && !mayWrite(rec.ref.repo)) {
          skip(pass, 'comment', 'outsideArea');
          continue;
        }
        seen.add(rec.uri);
        depthOf.set(rec.uri, { postUri, depth });
        const hidden = takedowns.has(rec.uri) || shut.has(rec.ref.repo);
        const { facetList: _f, ...columns } = content;
        if (!existing) {
          pass.created = true;
          await index.putComment({ uri: rec.uri, postUri, parentUri, groupDid, authorDid: rec.ref.repo, ...columns, depth, createdAt, editedAt: 0, hidden });
        } else if (existing.text !== columns.text || existing.facets !== columns.facets || existing.media !== columns.media || existing.embed !== columns.embed) {
          if (!untouched(pass, contentColumns(existing), contentColumns(await index.getComment(rec.uri)))) continue;
          await index.putComment({ ...existing, ...columns, editedAt: at, hidden });
        } else if (existing.hidden !== hidden) {
          await index.setHidden(rec.uri, hidden);
        }
      }
    }

    // Replies whose parent never came are left out.
    for (let n = 0; n < pending.length; n++) skip(pass, 'comment', 'malformed');

    // What the index held and the space no longer does: records deleted at their author's PDS, or
    // edited by another app into something the app cannot show. Not when their author's repo could
    // not be read: a server that failed is not a person who deleted everything.
    for (const [uri, row] of indexedComments) if (!seen.has(uri) && !pass.unread.has(row.authorDid)) await index.deleteComment(uri);
    for (const [uri, row] of indexedPosts) if (!seen.has(uri) && !pass.unread.has(row.authorDid)) await index.deletePost(uri);
  };

  const reconcileEvents = async (pass: Pass, space: SpaceRef) => {
    const groupDid = space.authority;
    if (!index.getGroup(groupDid)) return;
    // Noted first, as everywhere: an event made through the API while the space is being read must
    // not be taken for one whose record is gone, because deleting an event deletes its RSVPs and
    // tickets, and those exist nowhere else.
    const noted = new Map(index.listEvents(groupDid).map((e) => [e.uri, eventColumns(e)]));
    const liveEvent = (uri: string) => {
      const event = index.getEvent(uri);
      return event && eventColumns(event);
    };
    const records = await collect(pass, space);
    const at = now();
    const present = new Set<string>();
    for (const rec of records) {
      if (rec.ref.repo !== groupDid || rec.ref.collection !== NSID.event) continue;
      const columns = eventOf(deps, rec.value, groupDid, at);
      if (!columns) {
        skip(pass, 'event', 'malformed');
        continue;
      }
      present.add(rec.uri);
      const held = noted.get(rec.uri);
      if (held) {
        const next = { ...held, ...columns, createdAt: held.createdAt };
        if (!sameRow(next, held)) await writeIfUntouched(pass, held, () => liveEvent(rec.uri), () => index.putEvent({ ...next, updatedAt: at }));
      } else {
        await writeIfUntouched(pass, undefined, () => liveEvent(rec.uri), () =>
          index.putEvent({ uri: rec.uri, groupDid, ...columns, shareToken: secrets.randomToken(18), createdBy: '', updatedAt: at }),
        );
      }
    }
    for (const [uri, held] of noted) {
      if (!present.has(uri)) await writeIfUntouched(pass, held, () => liveEvent(uri), () => index.deleteEvent(uri));
    }
  };

  const reconcileChannel = async (pass: Pass, space: SpaceRef) => {
    const groupDid = space.authority;
    if (!index.getGroup(groupDid)) return;
    const channelId = spaceUri(space);
    const mayWrite = (author: string) => {
      const group = index.getGroup(groupDid);
      return !group || areaRefusal(index, group, author) === null;
    };
    if (!index.getChannel(channelId)) {
      // A channel the index does not know yet: the group's state names who may read it.
      await reconcileGroupPass(pass, groupDid);
      if (!index.getChannel(channelId)) return;
    }
    // The index before the space, for the reason given in `reconcileBoard`.
    const indexed = new Map((await index.listChannelMessages(channelId)).map((m) => [m.uri, m]));
    const held = liveChannel(channelId);
    const records = await collect(pass, space);
    const at = now();
    for (const rec of records) {
      if (rec.ref.repo === groupDid && rec.ref.collection === NSID.channelInfo && rec.ref.rkey === SELF) {
        const info = channelInfoOf(rec.value, at);
        if (info && held && (held.name !== info.name || held.description !== info.description)) {
          await writeIfUntouched(pass, held, () => liveChannel(channelId), () => index.putChannel({ ...held, name: info.name, description: info.description }));
        }
      }
    }
    const takedowns = takedownsIn(space, records);
    const shut = await shutOutOf(records, groupDid);
    const prefix = `${channelId}/`;
    const seen = new Set<string>();
    const messages = records
      .filter((r) => r.ref.collection === NSID.message && r.ref.repo !== groupDid)
      .map((r) => ({ rec: r, v: asObj(r.value) }))
      .sort((x, y) => (recordTime(x.v?.createdAt, at) ?? 0) - (recordTime(y.v?.createdAt, at) ?? 0));
    for (const { rec, v } of messages) {
      const content = v && contentOf(deps, v, LIMITS.messageTextMax, rec.ref.repo, groupDid);
      const createdAt = v && recordTime(v.createdAt, at);
      if (!v || !content || createdAt === null || createdAt === undefined) {
        skip(pass, 'message', 'malformed');
        continue;
      }
      const existing = indexed.get(rec.uri);
      if (!existing && shut.has(rec.ref.repo)) {
        skip(pass, 'message', 'blocked');
        continue;
      }
      // As on the board: the area is checked only when a message is first indexed.
      if (!existing && !mayWrite(rec.ref.repo)) {
        skip(pass, 'message', 'outsideArea');
        continue;
      }
      seen.add(rec.uri);
      const replyTo = (v.replyTo !== undefined && recordUriIn(v.replyTo, prefix, NSID.message)) || '';
      const hidden = takedowns.has(rec.uri) || shut.has(rec.ref.repo);
      const { facetList: _f, ...columns } = content;
      if (!existing) {
        pass.created = true;
        await index.putChannelMessage({ uri: rec.uri, channelId, groupDid, authorDid: rec.ref.repo, ...columns, replyTo, createdAt, editedAt: 0, hidden });
      } else if (existing.text !== columns.text || existing.facets !== columns.facets || existing.media !== columns.media || existing.embed !== columns.embed) {
        if (!untouched(pass, contentColumns(existing), contentColumns(await index.getChannelMessage(rec.uri)))) continue;
        const { seq: _s, ...rest } = existing;
        await index.putChannelMessage({ ...rest, ...columns, editedAt: at, hidden });
      } else if (existing.hidden !== hidden) {
        await index.setHidden(rec.uri, hidden);
      }
    }
    for (const [uri, row] of indexed) if (!seen.has(uri) && !pass.unread.has(row.authorDid)) await index.deleteChannelMessage(uri);
  };

  const reconcileSpacePass = async (pass: Pass, space: SpaceRef) => {
    if (!index.getGroup(space.authority)) await reconcileGroupPass(pass, space.authority);
    switch (space.type) {
      case NSID.boardSpace:
        if (space.skey === SELF) await reconcileBoard(pass, space);
        return;
      case NSID.eventsSpace:
        if (space.skey === SELF) await reconcileEvents(pass, space);
        return;
      case NSID.channelSpace:
        await reconcileChannel(pass, space);
        return;
      case NSID.atgrpMembers:
      case NSID.atgrpMeta:
        await reconcileGroupPass(pass, space.authority);
        return;
      default:
        return;
    }
  };

  /**
   * Runs a pass, and again while it had to leave a row to a route that wrote under it, or made one
   * (`Pass.created`). What the last pass left out is logged as counts.
   */
  const settle = async (groupDid: string, run: (pass: Pass) => Promise<void>): Promise<boolean> => {
    let pass: Pass = { raced: false, created: false, skipped: new Map(), unread: new Set() };
    for (let attempt = 0; attempt < MAX_PASSES; attempt++) {
      pass = { raced: false, created: false, skipped: new Map(), unread: new Set() };
      await run(pass);
      if (!pass.raced && !pass.created) break;
    }
    for (const [kind, tally] of pass.skipped) log.info('records left out', { group: groupDid, kind, ...tally });
    if (pass.unread.size > 0) log.info('writers left unread', { group: groupDid, writers: pass.unread.size });
    // Whether everything was read: only then is what was read kept as seen (`withMarks`).
    return pass.unread.size === 0;
  };

  // ----- What was last seen of each space ----------------------------------------------------

  // Every mark, loaded once. `checked` is when a space's revision was last asked and found the
  // same, kept in memory only: an unchanged answer needs no write, and the daily full read writes
  // every mark of a group anyway.
  let marks: Map<string, SyncMarkRow> | null = null;
  let marksLoading: Promise<Map<string, SyncMarkRow>> | null = null;
  const checked = new Map<string, number>();
  const loadMarks = (): Promise<Map<string, SyncMarkRow>> => {
    if (marks) return Promise.resolve(marks);
    marksLoading ??= index
      .listSyncMarks()
      .then((rows) => (marks = new Map(rows.map((r) => [r.key, r]))))
      // A failure is not kept: the next pass asks the database again.
      .finally(() => (marksLoading = null));
    return marksLoading;
  };

  /** A space's revision now, asked after the one last kept while that is fresh enough to ask after. */
  const revisionOf = async (space: SpaceRef): Promise<string> => {
    const key = spaceUri(space);
    const held = (await loadMarks()).get(key);
    const seenAt = Math.max(held?.at ?? 0, checked.get(key) ?? 0);
    const since = held && held.rev !== NO_SPACE && now() - seenAt < MARK_FRESH_MS ? held.rev : null;
    const rev = (await gateway.spaceRevision(space, since)) ?? NO_SPACE;
    if (held && rev === held.rev) checked.set(key, now());
    return rev;
  };

  const unchanged = async (space: SpaceRef, rev: string) => (await loadMarks()).get(spaceUri(space))?.rev === rev;

  /**
   * Reads `spaces` through `read`, with each one's revision taken first (or given: by a notice, or
   * asked just before by the sweep), and keeps those revisions once the read finished. A notice
   * that arrives late can keep an older revision than the one held; the cost is one more read.
   */
  const withMarks = async (groupDid: string, spaces: SpaceRef[], given: ReadonlyMap<string, string>, read: () => Promise<boolean>) => {
    const revs = new Map<string, string>();
    for (const space of spaces) {
      const key = spaceUri(space);
      revs.set(key, given.get(key) ?? (await revisionOf(space)));
    }
    const at = now();
    // A writer left unread is read again at the next sweep, not only once the space moves.
    if (!(await read())) return;
    const kept = await loadMarks();
    if (!index.getGroup(groupDid)) return;
    const rows: SyncMarkRow[] = [];
    for (const [key, rev] of revs) {
      const held = kept.get(key);
      if (held?.rev === rev) continue;
      rows.push({ key, groupDid, rev, at });
    }
    if (rows.length === 0) return;
    await index.putSyncMarks(rows);
    for (const row of rows) kept.set(row.key, row);
  };

  const forgetMarks = async (groupDid: string) => {
    const kept = await loadMarks();
    for (const [key, row] of kept) if (row.groupDid === groupDid) kept.delete(key);
    readAfter.delete(groupDid);
    await index.deleteSyncMarks(groupDid);
  };

  const membersSpace = (groupDid: string): SpaceRef => ({ authority: groupDid, type: NSID.atgrpMembers, skey: SELF });
  const metaSpace = (groupDid: string): SpaceRef => ({ authority: groupDid, type: NSID.atgrpMeta, skey: SELF });

  /** The group's state (its members and meta spaces), with their revisions kept. */
  const runGroup = (groupDid: string, given: ReadonlyMap<string, string> = new Map()) =>
    serial(`group ${groupDid}`, () =>
      withMarks(groupDid, [membersSpace(groupDid), metaSpace(groupDid)], given, () => settle(groupDid, (pass) => reconcileGroupPass(pass, groupDid))),
    );

  /** One space, with its revision kept. The members and meta spaces are the group's state. */
  const runSpace = (space: SpaceRef, rev?: string): Promise<void> => {
    if (space.type === NSID.atgrpMembers || space.type === NSID.atgrpMeta) {
      return runGroup(space.authority, rev === undefined ? new Map() : new Map([[spaceUri(space), rev]]));
    }
    const given = rev === undefined ? new Map<string, string>() : new Map([[spaceUri(space), rev]]);
    return serial(`space ${spaceUri(space)}`, () =>
      withMarks(space.authority, [space], given, () => settle(space.authority, (pass) => reconcileSpacePass(pass, space))),
    );
  };

  // ----- The sweep -------------------------------------------------------------------------

  const failures = new Map<string, { count: number; nextAt: number }>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = true;
  let sweeping: Promise<void> | null = null;
  let listedAt = -Infinity;
  /** How often `shutOutChanged` was called, and how often it had been at each group's last full read. */
  let shutOutChanges = 0;
  const readAfter = new Map<string, number>();

  const spacesOf = (groupDid: string): SpaceRef[] => [
    { authority: groupDid, type: NSID.boardSpace, skey: SELF },
    { authority: groupDid, type: NSID.eventsSpace, skey: SELF },
    ...index.listChannels(groupDid).map((ch) => {
      const skey = ch.id.slice(ch.id.lastIndexOf('/') + 1);
      return { authority: groupDid, type: NSID.channelSpace, skey };
    }),
  ];

  /** Everything of the group, its revisions kept, its notice registrations renewed, and when. */
  const fullRead = async (groupDid: string) => {
    const changesBefore = shutOutChanges;
    await runGroup(groupDid);
    if (!index.getGroup(groupDid)) return;
    const spaces = spacesOf(groupDid);
    for (const space of spaces) await runSpace(space);
    // A registration lapses with its credential; the host then sends `registrationExpired` in place
    // of the next change, which renews it (`sync/index.ts`). Renewing here as well covers a host
    // that has given up on that notice.
    for (const space of [...spaces, membersSpace(groupDid), metaSpace(groupDid)]) {
      await gateway.watchSpace(space).catch((e: unknown) => log.info('watch failed', { space: spaceUri(space), error: errorText(e) }));
    }
    const kept = await loadMarks();
    if (!index.getGroup(groupDid)) return;
    // The first full read of a group is placed at a random point in the cycle, so that the next
    // ones are spread evenly over it rather than all due together.
    const at = kept.has(groupDid) ? now() : now() - Math.floor(Math.random() * fullReadMs);
    const row: SyncMarkRow = { key: groupDid, groupDid, rev: '', at };
    await index.putSyncMarks([row]);
    kept.set(groupDid, row);
    readAfter.set(groupDid, changesBefore);
  };

  /** Only what moved: asks each space's revision and reads those that differ from what was kept. */
  const changedRead = async (groupDid: string) => {
    const state = [membersSpace(groupDid), metaSpace(groupDid)];
    const revs = new Map<string, string>();
    for (const space of state) revs.set(spaceUri(space), await revisionOf(space));
    let moved = false;
    for (const space of state) if (!(await unchanged(space, revs.get(spaceUri(space))!))) moved = true;
    if (moved) await runGroup(groupDid, revs);
    if (!index.getGroup(groupDid)) return;
    for (const space of spacesOf(groupDid)) {
      const rev = await revisionOf(space);
      if (!(await unchanged(space, rev))) await runSpace(space, rev);
    }
  };

  const sweepGroup = async (groupDid: string) => {
    const failure = failures.get(groupDid);
    if (failure && failure.nextAt > now()) return;
    try {
      const last = (await loadMarks()).get(groupDid);
      const shutOutMoved = (readAfter.get(groupDid) ?? 0) < shutOutChanges;
      if (!last || now() - last.at >= fullReadMs || shutOutMoved || !index.getGroup(groupDid)) await fullRead(groupDid);
      else await changedRead(groupDid);
      failures.delete(groupDid);
    } catch (e) {
      const count = (failure?.count ?? 0) + 1;
      const wait = Math.min(BACKOFF_MIN_MS * 2 ** (count - 1), BACKOFF_MAX_MS);
      failures.set(groupDid, { count, nextAt: now() + wait * (0.5 + Math.random() / 2) });
      log.warn('group reconcile failed', { group: groupDid, attempt: count, error: errorText(e) });
    }
  };

  const sweep = async () => {
    try {
      const groups = new Set<string>();
      // The service account's own list finds groups another app added it to; it is a page per 100
      // groups, so it is fetched hourly, and the index's groups are swept in between.
      if (now() - listedAt >= LIST_GROUPS_MS) {
        for (const did of await gateway.listServiceGroups()) groups.add(did);
        listedAt = now();
      }
      // Groups the index knows but the service account is no longer in are checked too, and dropped.
      for (const g of index.allGroups()) groups.add(g.did);
      const queue = [...groups];
      const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
        for (let next = queue.shift(); next !== undefined && !stopped; next = queue.shift()) await sweepGroup(next);
      });
      await Promise.all(workers);
    } catch (e) {
      log.warn('sweep failed', { error: errorText(e) });
    }
  };

  const sweepOnce = (): Promise<void> => {
    sweeping ??= sweep().finally(() => (sweeping = null));
    return sweeping;
  };

  const schedule = (delay: number) => {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      let changes: number;
      // Once more when who is shut out changed meanwhile: the groups already swept are read again.
      do {
        changes = shutOutChanges;
        await sweepOnce();
      } while (changes !== shutOutChanges && !stopped);
      schedule(sweepMs);
    }, delay);
  };

  const reconciler: Reconciler = {
    start() {
      if (!stopped) return;
      stopped = false;
      schedule(5_000);
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
    },
    shutOutChanged() {
      shutOutChanges++;
      // A sweep already running goes round once more by itself.
      if (!sweeping) schedule(0);
    },
    sweepOnce() {
      const was = stopped;
      stopped = false;
      return sweepOnce().finally(() => {
        if (was && !timer) stopped = true;
      });
    },
    reconcileGroup(groupDid) {
      return runGroup(groupDid);
    },
    reconcileSpace(space, rev) {
      return runSpace(space, rev);
    },
  };
  return reconciler;
}

// The columns the index maintains itself (counts and sequence numbers) change without anyone
// writing the row, so rows are noted and compared without them.

function stripMaintained<T extends { memberCount: number; postSeq: number }>(row: T): Omit<T, 'memberCount' | 'postSeq'> {
  const { memberCount: _m, postSeq: _p, ...rest } = row;
  return rest;
}

function channelColumns(row: ChannelRow): Omit<ChannelRow, 'messageSeq' | 'lastMessageAt'> {
  const { messageSeq: _s, lastMessageAt: _l, ...rest } = row;
  return rest;
}

function eventColumns(row: EventRow): Omit<EventRow, 'goingCount'> {
  const { goingCount: _g, ...rest } = row;
  return rest;
}

/** What an edit writes in a post, comment or channel message: the body, and `hidden`, which a moderator may have set since it was noted. */
function contentColumns<T extends { text: string; facets: string; media: string; embed: string; editedAt: number; hidden: boolean }>(row: T | undefined) {
  return row && { text: row.text, facets: row.facets, media: row.media, embed: row.embed, editedAt: row.editedAt, hidden: row.hidden };
}

/** Whether two rows hold the same values. Rows are flat: strings, numbers and booleans. */
function sameRow(a: object | undefined, b: object | undefined): boolean {
  if (!a || !b) return a === b;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => (a as Record<string, unknown>)[key] === (b as Record<string, unknown>)[key]);
}

function errorText(e: unknown): string {
  return e instanceof Error ? `${e.name}: ${e.message}` : String(e);
}

