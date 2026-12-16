/**
 * Posts and comments on a group's board, and channels with their messages. Each write goes to the
 * author's own repo through the gateway first, then to the index, then notifications go out.
 * A record's group is always its URI's authority; a URI from a client is used only after the index
 * confirms the record exists.
 */

import { notifyMany } from '../domain/background.ts';
import {
  checkPollOptions,
  LIMITS,
  NOTIFY_BOUNDS,
  NSID,
  parsePoll,
  POLL_DURATION_MS,
  pollOpen,
  pollRecord,
  parseRecordUri,
  parseSpaceUri,
  readNotifySettings,
  SELF,
  spaceUri,
  tid,
  isRoleId,
  type ChannelInfoRecord,
  type CommentRecord,
  type MessageRecord,
  type NotificationKind,
  type Poll,
  type PostRecord,
  type SpaceRecordRef,
  type SpaceRef,
} from '@dogpark/shared';
import type { ChannelRow, CommentRow, GroupRow, NotificationInput, PostRow } from '@dogpark/index';
import { Hono } from 'hono';
import type { AppEnv, AuthMiddleware, Deps } from '../context.ts';
import { ApiError, forbidden, invalid, notFound } from '../errors.ts';
import { areaRefusal, canUseChannel, isMember, requireGroup, requireMember, requirePower } from '../domain/access.ts';
import { contentColumns, contentRecordFields, dropMedia, excerpt, readContent, type Content } from '../domain/content.ts';
import { readJson, readQuery, type Fields } from '../http/validate.ts';

const BOARD = (groupDid: string): SpaceRef => ({ authority: groupDid, type: NSID.boardSpace, skey: SELF });

/** Parses a record URI from a client and checks it names the expected kind of record. */
export function readRecordUri(value: string, collection: string, spaceType: string): SpaceRecordRef {
  const ref = parseRecordUri(value);
  if (!ref || ref.collection !== collection || ref.type !== spaceType) throw notFound('That item');
  return ref;
}

/**
 * The poll of a new post, if the body asks for one. The text is its question, so it must have
 * some. It closes `POLL_DURATION_MS` after `at`.
 */
function readPoll(body: Fields, text: string, at: number): Poll | null {
  if (!body.has('poll') || body.isNull('poll')) return null;
  const raw = body.object('poll');
  if (!raw) throw invalid('A poll needs a list of options.');
  const checked = checkPollOptions(raw.options);
  if ('error' in checked) throw invalid(checked.error);
  if (!text.trim()) throw invalid('Write the question for your poll first.');
  return { options: checked.options, endsAt: at + POLL_DURATION_MS };
}

export function contentRoutes(deps: Deps, auth: AuthMiddleware): Hono<AppEnv> {
  const { index, gateway, now } = deps;
  const app = new Hono<AppEnv>();

  /** Notifications for one write: each person once, the most specific reason winning. */
  const notifyFor = async (
    base: Omit<NotificationInput, 'recipientDid' | 'kind'>,
    targets: { did: string | undefined; kind: NotificationKind }[],
  ) => {
    const seen = new Set<string>();
    const items: NotificationInput[] = [];
    for (const target of targets) {
      if (!target.did || seen.has(target.did) || target.did === base.actorDid) continue;
      seen.add(target.did);
      items.push({ ...base, recipientDid: target.did, kind: target.kind });
    }
    await notifyMany(deps, items);
  };

  /**
   * Members whose group setting asks to hear of every new post. Posts are off by default, so this
   * is usually few people. Accounts with no user row (the service account) are left out.
   */
  const postFollowers = (groupDid: string): string[] =>
    index
      .listNotifySettingsOn('group', groupDid)
      .filter((setting) => readNotifySettings('group', setting.settings).posts !== 'off' && isMember(index, groupDid, setting.did) && index.getUser(setting.did) !== undefined)
      .map((setting) => setting.did);

  /** Who a mention on a group's board may name: anyone signed in for a public group, members otherwise. */
  const boardReader = (group: GroupRow) => (did: string) =>
    group.visibility === 'public' ? index.getUser(did) !== undefined : isMember(index, group.did, did);

  /**
   * Whom a board's mentions tell, of those named: the group's members, and its community's. A public
   * group's mention of anyone else still shows as a link but tells nobody, since anyone can start a
   * public group and it must not be a way to reach strangers. At most `mentionsPerItem` people.
   */
  const toldOfMentions = (groupDid: string, mentions: readonly string[]): string[] => {
    const home = deps.communities.communityOf(groupDid)?.homeGroupDid;
    return mentions
      .filter((did) => isMember(index, groupDid, did) || (!!home && isMember(index, home, did)))
      .slice(0, NOTIFY_BOUNDS.mentionsPerItem);
  };

  /**
   * After the gateway took a new record: the author may have been removed, or lost the channel,
   * while it was on its way. Their record is taken back and the write refused, so it is never
   * indexed (nor found again by the reconciler).
   */
  const refuseIfGone = async (allowed: () => boolean, actor: string, uri: string, message: string) => {
    if (allowed()) return;
    const ref = parseRecordUri(uri);
    if (ref) await gateway.deleteRecord({ actor, ref }).catch((error: unknown) => deps.log.warn('content: could not take back a write by someone removed', { error: String(error) }));
    throw forbidden(message);
  };
  const NO_LONGER_MEMBER = 'You are no longer a member of this group.';

  const postRow = async (uri: string): Promise<PostRow> => {
    readRecordUri(uri, NSID.post, NSID.boardSpace);
    const row = await index.getPost(uri);
    if (!row) throw notFound('That post');
    return row;
  };

  const commentRow = async (uri: string): Promise<CommentRow> => {
    readRecordUri(uri, NSID.comment, NSID.boardSpace);
    const row = await index.getComment(uri);
    if (!row) throw notFound('That comment');
    return row;
  };

  const requireAuthor = (ref: SpaceRecordRef, authorDid: string, actor: string) => {
    if (ref.repo !== actor || authorDid !== actor) throw forbidden('Only the author can change this.');
  };

  /**
   * New posts, comments and channel messages are refused outside the group's area. Edits and
   * deletions are not: someone who has moved away still owns what they wrote.
   */
  const checkArea = (group: GroupRow, did: string) => {
    const message = areaRefusal(index, group, did);
    if (message) throw new ApiError('OutsideArea', message);
  };

  // ----- Posts ----------------------------------------------------------------------------------

  const postContent = (body: Fields, group: GroupRow, actor: string): Content =>
    readContent(deps, body, { textMax: LIMITS.postTextMax, ownerDid: actor, groupDid: group.did, canMention: boardReader(group) });

  app.post('/api/posts', auth.requireOnboarded, async (c) => {
    const body = await readJson(c);
    const actor = c.var.viewer.did;
    const group = requireGroup(index, body.did('groupDid'));
    requireMember(index, group.did, actor);
    checkArea(group, actor);
    const content = postContent(body, group, actor);
    const at = now();
    const poll = readPoll(body, content.text, at);
    const record: PostRecord = {
      $type: NSID.post,
      ...contentRecordFields(content),
      ...(poll ? { poll: pollRecord(poll) } : {}),
      createdAt: new Date(at).toISOString(),
    };
    const written = await gateway.putRecord({ actor, space: BOARD(group.did), collection: NSID.post, rkey: tid(at), record: { ...record } });
    await refuseIfGone(() => isMember(index, group.did, actor), actor, written.uri, NO_LONGER_MEMBER);
    await index.putPost({
      uri: written.uri,
      groupDid: group.did,
      authorDid: actor,
      ...contentColumns(content),
      createdAt: at,
      editedAt: 0,
      hidden: false,
      poll: poll ? JSON.stringify(poll) : '',
    });
    await notifyFor(
      { actorDid: actor, groupDid: group.did, subjectUri: written.uri, preview: excerpt(content.text), createdAt: at },
      [
        // A mention first, so someone both mentioned and following every post hears of it once, as the mention.
        ...toldOfMentions(group.did, content.mentions).map((did) => ({ did, kind: 'mention' as const })),
        ...postFollowers(group.did).map((did) => ({ did, kind: 'post' as const })),
      ],
    );
    return c.json({ uri: written.uri });
  });

  app.patch('/api/posts', auth.requireOnboarded, async (c) => {
    const body = await readJson(c);
    const actor = c.var.viewer.did;
    const uri = body.string('uri', { max: 1024 });
    const row = await postRow(uri);
    const ref = parseRecordUri(uri)!;
    requireAuthor(ref, row.authorDid, actor);
    const group = requireGroup(index, ref.authority);
    requireMember(index, group.did, actor);
    const content = postContent(body, group, actor);
    const before = new Set(JSON.parse(row.facets || '[]').flatMap((f: { features?: { did?: string }[] }) => (f.features ?? []).map((x) => x.did)));
    // A poll cannot change: votes name its options by position. It stays, with the question edited.
    const poll = parsePoll(row.poll);
    if (poll && !content.text.trim()) throw invalid('A poll needs its question.');
    const record: PostRecord = {
      $type: NSID.post,
      ...contentRecordFields(content),
      ...(poll ? { poll: pollRecord(poll) } : {}),
      createdAt: new Date(row.createdAt).toISOString(),
    };
    await gateway.putRecord({ actor, space: BOARD(group.did), collection: NSID.post, rkey: ref.rkey, record: { ...record } });
    const at = now();
    // The body only: a moderator may have hidden the post while the edit was on its way.
    await index.updatePost(uri, { ...contentColumns(content), editedAt: at });
    await dropMedia(deps, actor, group.did, row.media, content.media);
    await notifyFor(
      { actorDid: actor, groupDid: group.did, subjectUri: uri, preview: excerpt(content.text), createdAt: at },
      toldOfMentions(group.did, content.mentions.filter((did) => !before.has(did))).map((did) => ({ did, kind: 'mention' as const })),
    );
    return c.json({ ok: true as const });
  });

  app.delete('/api/posts', auth.requireOnboarded, async (c) => {
    const uri = readQuery(c).string('uri', { max: 1024 });
    const actor = c.var.viewer.did;
    const row = await postRow(uri);
    const ref = parseRecordUri(uri)!;
    requireAuthor(ref, row.authorDid, actor);
    await gateway.deleteRecord({ actor, ref });
    await index.deletePost(uri);
    // The post's own files go with it. Comments under it leave the index, but their records and
    // files are their authors', who did not delete them.
    await dropMedia(deps, actor, row.groupDid, row.media);
    return c.json({ ok: true as const });
  });

  app.post('/api/posts/vote', auth.requireOnboarded, async (c) => {
    const body = await readJson(c);
    const actor = c.var.viewer.did;
    const uri = body.string('uri', { max: 1024 });
    const option = body.isNull('option') ? null : body.int('option', { min: 0, max: LIMITS.pollOptionsMax - 1 });
    const row = await postRow(uri);
    const group = requireGroup(index, parseRecordUri(uri)!.authority);
    if (row.groupDid !== group.did) throw notFound('That post');
    requireMember(index, group.did, actor);
    const poll = parsePoll(row.poll);
    if (!poll) throw invalid('That post is not a poll.');
    if (row.hidden) throw forbidden('This post has been hidden by the moderators.');
    const at = now();
    if (!pollOpen(poll, at)) throw new ApiError('Conflict', 'This poll has closed.');
    if (option !== null && option >= poll.options.length) throw invalid('That poll has no such option.');
    await index.setPollVote(uri, actor, option, at);
    return c.json({ ok: true as const });
  });

  // ----- Comments -------------------------------------------------------------------------------

  app.post('/api/comments', auth.requireOnboarded, async (c) => {
    const body = await readJson(c);
    const actor = c.var.viewer.did;
    const postUri = body.string('postUri', { max: 1024 });
    const post = await postRow(postUri);
    const group = requireGroup(index, parseRecordUri(postUri)!.authority);
    if (post.groupDid !== group.did) throw notFound('That post');
    requireMember(index, group.did, actor);
    if (post.hidden) throw forbidden('This post has been hidden by the moderators.');
    checkArea(group, actor);

    // Replies nest at most `commentDepthMax` levels; a reply deeper than that attaches to the
    // deepest ancestor that still has room.
    let parent: CommentRow | undefined;
    const parentUri = body.optString('parentUri', { max: 1024 });
    if (parentUri) {
      parent = await commentRow(parentUri);
      if (parent.postUri !== postUri) throw invalid('That reply belongs to a different post.');
      while (parent && parent.depth >= LIMITS.commentDepthMax - 1) {
        parent = parent.parentUri ? await index.getComment(parent.parentUri) : undefined;
      }
    }
    const depth = parent ? parent.depth + 1 : 0;

    const content = readContent(deps, body, { textMax: LIMITS.commentTextMax, ownerDid: actor, groupDid: group.did, canMention: boardReader(group) });
    const at = now();
    const record: CommentRecord = {
      $type: NSID.comment,
      ...contentRecordFields(content),
      post: postUri,
      ...(parent ? { parent: parent.uri } : {}),
      createdAt: new Date(at).toISOString(),
    };
    const written = await gateway.putRecord({ actor, space: BOARD(group.did), collection: NSID.comment, rkey: tid(at), record: { ...record } });
    await refuseIfGone(() => isMember(index, group.did, actor), actor, written.uri, NO_LONGER_MEMBER);
    await index.putComment({
      uri: written.uri,
      postUri,
      parentUri: parent?.uri ?? '',
      groupDid: group.did,
      authorDid: actor,
      ...contentColumns(content),
      depth,
      createdAt: at,
      editedAt: 0,
      hidden: false,
    });
    // The comment's own URI says nothing of its post, and a client cannot look one comment up.
    await notifyFor({ actorDid: actor, groupDid: group.did, subjectUri: written.uri, postUri, preview: excerpt(content.text), createdAt: at }, [
      { did: parent?.authorDid, kind: 'reply' },
      { did: post.authorDid, kind: 'comment' },
      ...toldOfMentions(group.did, content.mentions).map((did) => ({ did, kind: 'mention' as const })),
    ]);
    return c.json({ uri: written.uri });
  });

  app.patch('/api/comments', auth.requireOnboarded, async (c) => {
    const body = await readJson(c);
    const actor = c.var.viewer.did;
    const uri = body.string('uri', { max: 1024 });
    const row = await commentRow(uri);
    const ref = parseRecordUri(uri)!;
    requireAuthor(ref, row.authorDid, actor);
    const group = requireGroup(index, ref.authority);
    requireMember(index, group.did, actor);
    const content = readContent(deps, body, { textMax: LIMITS.commentTextMax, ownerDid: actor, groupDid: group.did, canMention: boardReader(group) });
    const record: CommentRecord = {
      $type: NSID.comment,
      ...contentRecordFields(content),
      post: row.postUri,
      ...(row.parentUri ? { parent: row.parentUri } : {}),
      createdAt: new Date(row.createdAt).toISOString(),
    };
    await gateway.putRecord({ actor, space: BOARD(group.did), collection: NSID.comment, rkey: ref.rkey, record: { ...record } });
    // The body only, as for a post.
    await index.updateComment(uri, { ...contentColumns(content), editedAt: now() });
    await dropMedia(deps, actor, group.did, row.media, content.media);
    return c.json({ ok: true as const });
  });

  app.delete('/api/comments', auth.requireOnboarded, async (c) => {
    const uri = readQuery(c).string('uri', { max: 1024 });
    const actor = c.var.viewer.did;
    const row = await commentRow(uri);
    const ref = parseRecordUri(uri)!;
    requireAuthor(ref, row.authorDid, actor);
    await gateway.deleteRecord({ actor, ref });
    await index.deleteComment(uri);
    await dropMedia(deps, actor, row.groupDid, row.media);
    return c.json({ ok: true as const });
  });

  // ----- Channels -------------------------------------------------------------------------------

  const channelRow = (channelId: string): { channel: ChannelRow; space: SpaceRef } => {
    const space = parseSpaceUri(channelId);
    if (!space || 'rkey' in space || space.type !== NSID.channelSpace) throw notFound('That channel');
    const channel = index.getChannel(spaceUri(space));
    if (!channel || channel.groupDid !== space.authority) throw notFound('That channel');
    return { channel, space };
  };

  const readRolesOf = (body: Fields, groupDid: string): string[] | undefined => {
    const roles = body.optStringArray('readRoles', { maxItems: 50, maxLength: 64 });
    for (const roleId of roles ?? []) {
      if (!isRoleId(roleId) || !index.getRole(groupDid, roleId)) throw invalid(`There is no role "${roleId}" in this group.`);
    }
    return roles;
  };

  app.post('/api/channels', auth.requireOnboarded, async (c) => {
    const body = await readJson(c);
    const actor = c.var.viewer.did;
    const group = requireGroup(index, body.did('groupDid'));
    requirePower(index, group.did, actor, 'manageChannels');
    const name = body.string('name', { max: LIMITS.channelNameMax });
    const description = body.optString('description', { max: LIMITS.groupDescriptionMax }) ?? '';
    const readRoles = readRolesOf(body, group.did) ?? [];
    const at = now();
    const info: ChannelInfoRecord = { $type: NSID.channelInfo, name, ...(description ? { description } : {}), createdAt: new Date(at).toISOString() };
    const space = await gateway.createChannel({ actor, groupDid: group.did, skey: tid(at), info, readRoles });
    const channelId = spaceUri(space);
    await index.putChannel({ id: channelId, groupDid: group.did, name, description, readRoles: JSON.stringify(readRoles), createdAt: at });
    return c.json({ channelId });
  });

  app.patch('/api/channels', auth.requireOnboarded, async (c) => {
    const body = await readJson(c);
    const actor = c.var.viewer.did;
    const { channel, space } = channelRow(body.string('channelId', { max: 1024 }));
    requirePower(index, channel.groupDid, actor, 'manageChannels');
    const name = body.optString('name', { max: LIMITS.channelNameMax, min: 1 });
    const description = body.has('description') ? (body.optString('description', { max: LIMITS.groupDescriptionMax }) ?? '') : undefined;
    const readRoles = readRolesOf(body, channel.groupDid);
    // Who may read a channel is decided by those who can: otherwise clearing its roles opens it to oneself.
    if (readRoles && !canUseChannel(index, channel, actor)) throw forbidden('Only people who can read this channel can change who reads it.');
    const next = {
      name: name ?? channel.name,
      description: description ?? channel.description,
    };
    const infoChanged = name !== undefined || description !== undefined;
    const info: ChannelInfoRecord = {
      $type: NSID.channelInfo,
      name: next.name,
      ...(next.description ? { description: next.description } : {}),
      createdAt: new Date(channel.createdAt).toISOString(),
    };
    await gateway.updateChannel({ actor, space, ...(infoChanged ? { info } : {}), ...(readRoles ? { readRoles } : {}) });
    // Only what this request changed: another admin's change made meanwhile (its roles, say) stands.
    await index.updateChannel(channel.id, {
      ...(name !== undefined ? { name } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(readRoles ? { readRoles: JSON.stringify(readRoles) } : {}),
    });
    return c.json({ ok: true as const });
  });

  app.delete('/api/channels', auth.requireOnboarded, async (c) => {
    const actor = c.var.viewer.did;
    const { channel, space } = channelRow(readQuery(c).string('channelId', { max: 1024 }));
    requirePower(index, channel.groupDid, actor, 'manageChannels');
    // Listed first: deleting the channel deletes its messages, and with them the names of their files.
    const messages = await index.listChannelMessages(channel.id);
    await gateway.deleteChannel({ actor, space });
    await index.deleteChannel(channel.id);
    for (const message of messages) await dropMedia(deps, message.authorDid, message.groupDid, message.media);
    return c.json({ ok: true as const });
  });

  app.post('/api/channels/messages', auth.requireOnboarded, async (c) => {
    const body = await readJson(c);
    const actor = c.var.viewer.did;
    const { channel, space } = channelRow(body.string('channelId', { max: 1024 }));
    if (!canUseChannel(index, channel, actor)) throw forbidden('You cannot post in that channel.');
    checkArea(requireGroup(index, channel.groupDid), actor);
    const replyTo = body.optString('replyTo', { max: 1024 });
    let replyAuthor: string | undefined;
    if (replyTo) {
      readRecordUri(replyTo, NSID.message, NSID.channelSpace);
      const original = await index.getChannelMessage(replyTo);
      if (!original || original.channelId !== channel.id) throw invalid('That reply points at a message in another channel.');
      replyAuthor = original.authorDid;
    }
    const content = readContent(deps, body, {
      textMax: LIMITS.messageTextMax,
      ownerDid: actor,
      groupDid: channel.groupDid,
      canMention: (did) => canUseChannel(index, channel, did),
    });
    const at = now();
    const record: MessageRecord = { $type: NSID.message, ...contentRecordFields(content), ...(replyTo ? { replyTo } : {}), createdAt: new Date(at).toISOString() };
    const written = await gateway.putRecord({ actor, space, collection: NSID.message, rkey: tid(at), record: { ...record } });
    await refuseIfGone(
      () => {
        const current = index.getChannel(channel.id);
        return current !== undefined && canUseChannel(index, current, actor);
      },
      actor,
      written.uri,
      'You can no longer post in that channel.',
    );
    await index.putChannelMessage({
      uri: written.uri,
      channelId: channel.id,
      groupDid: channel.groupDid,
      authorDid: actor,
      ...contentColumns(content),
      replyTo: replyTo ?? '',
      createdAt: at,
      editedAt: 0,
      hidden: false,
    });
    await notifyFor({ actorDid: actor, groupDid: channel.groupDid, subjectUri: written.uri, preview: excerpt(content.text), createdAt: at }, [
      { did: replyAuthor, kind: 'reply' },
      ...content.mentions.slice(0, NOTIFY_BOUNDS.mentionsPerItem).map((did) => ({ did, kind: 'mention' as const })),
    ]);
    return c.json({ uri: written.uri });
  });

  app.delete('/api/channels/messages', auth.requireOnboarded, async (c) => {
    const uri = readQuery(c).string('uri', { max: 1024 });
    const actor = c.var.viewer.did;
    const ref = readRecordUri(uri, NSID.message, NSID.channelSpace);
    const row = await index.getChannelMessage(uri);
    if (!row) throw notFound('That message');
    requireAuthor(ref, row.authorDid, actor);
    await gateway.deleteRecord({ actor, ref });
    await index.deleteChannelMessage(uri);
    await dropMedia(deps, actor, row.groupDid, row.media);
    return c.json({ ok: true as const });
  });

  return app;
}
