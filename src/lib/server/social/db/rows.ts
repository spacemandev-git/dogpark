/**
 * The social tables as `@dogpark/index` row shapes: for each table, its name in Postgres,
 * the columns to select, and the function from a selected row to the exact `rows.ts` type. The
 * index and the realtime hub both read through these, so a column is mapped in one place.
 *
 * THE TYPE RULE (the migrations follow it; see 0100_social_groups.sql):
 *
 * | rows.ts field                         | Postgres column     | Postgres.js hands back |
 * | ------------------------------------- | ------------------- | ---------------------- |
 * | `string` (text, JSON as text)          | `text NOT NULL`     | `string`               |
 * | `boolean`                              | `boolean NOT NULL`  | `boolean`              |
 * | `number`: a time in ms, a byte size,   | `double precision`  | `number`, exactly      |
 * |   a duration                           |                     |                        |
 * | `number`: seq, counter, epoch, option, | `integer`           | `number`               |
 * |   position, width, height, capacity    |                     |                        |
 * | `bigint` (`notification.id` only)      | `bigint`            | `string`: mapped with `BigInt()` |
 *
 * The app's client (`createSql`) transforms names (snake_case columns, camelCase keys) and sets no
 * custom types, which is why `bigint` comes back as a string and is the one conversion here. A
 * `bigint` may be passed as a query value as it is (`id <= ${upToId}`).
 *
 * A row ID that rows.ts documents as parts joined with `#` (`<groupDid>#<memberDid>`,
 * `<chatId>#<epoch>#<recipientDid>`, ...) is not a column: the parts are the primary key and the
 * mapper joins them with `compositeId`. So `columns` lists what is stored, and a mapper's output
 * has the `id` the UI expects.
 *
 * Generated columns (`role_ids`, `power_names`, `read_role_ids`, `host_dids`) are for SQL only and
 * are never selected through these lists.
 *
 * Reading:   db`SELECT ${select(db, 'post', 'p')} FROM social_posts p WHERE ...`.map(toPostRow)
 * Writing:   upsertRow(db, 'membership', row)   or   db`${insertInto(db, 'post', row)} RETURNING ...`
 */

import type postgres from 'postgres';
import { compositeId } from '@dogpark/shared';
import type {
	ChannelMessageRow,
	ChannelReadRow,
	ChannelRow,
	ChatKeyRow,
	ChatMemberRow,
	ChatMessageRow,
	ChatRow,
	CommentRow,
	DmIndexRow,
	EventRow,
	GroupInviteRow,
	GroupRow,
	JoinRequestRow,
	MediaRow,
	MembershipRow,
	NotificationRow,
	NotifySettingRow,
	PollVoteRow,
	PostRow,
	PushDeviceRow,
	RoleRow,
	RsvpRow,
	TicketRow,
	UserPrivateRow,
	UserRow
} from '@dogpark/index';
import type { Db } from '../../db/client.ts';

/** A row as Postgres.js returns it, keys already camelCase. */
type Raw = postgres.Row;

/** Each social table by its rows.ts name, with the row type it holds. */
export interface SocialRows {
	user: UserRow;
	user_private: UserPrivateRow;
	group: GroupRow;
	role: RoleRow;
	membership: MembershipRow;
	group_invite: GroupInviteRow;
	join_request: JoinRequestRow;
	post: PostRow;
	comment: CommentRow;
	poll_vote: PollVoteRow;
	channel: ChannelRow;
	channel_message: ChannelMessageRow;
	channel_read: ChannelReadRow;
	event: EventRow;
	rsvp: RsvpRow;
	ticket: TicketRow;
	chat: ChatRow;
	dm_index: DmIndexRow;
	chat_member: ChatMemberRow;
	chat_key: ChatKeyRow;
	chat_message: ChatMessageRow;
	notification: NotificationRow;
	notify_setting: NotifySettingRow;
	push_device: PushDeviceRow;
	media: MediaRow;
}

export type SocialTableName = keyof SocialRows;

/** The stored columns of a row type: every field but a composite `id` the mapper makes. */
type Stored<T> = readonly Exclude<keyof T & string, 'id'>[];

interface TableInfo<K extends SocialTableName> {
	/** The Postgres table. */
	table: string;
	/** Columns to select (camelCase; the client turns them into snake_case), in rows.ts order. */
	columns: readonly string[];
	/** The primary key columns. */
	key: readonly string[];
	toRow: (r: Raw) => SocialRows[K];
}

// ---- Mappers ------------------------------------------------------------------------------------
// Each builds the row type field by field, so a column added to a table later never leaks into a
// row handed to a client, and the compiler checks every field is there.

export const toUserRow = (r: Raw): UserRow => ({
	did: r.did,
	handle: r.handle,
	displayName: r.displayName,
	avatarUrl: r.avatarUrl,
	bio: r.bio,
	e2eePublicKey: r.e2eePublicKey,
	createdAt: r.createdAt,
	updatedAt: r.updatedAt
});

export const toUserPrivateRow = (r: Raw): UserPrivateRow => ({
	did: r.did,
	onboarded: r.onboarded,
	keyBackup: r.keyBackup,
	location: r.location
});

export const toGroupRow = (r: Raw): GroupRow => ({
	did: r.did,
	handle: r.handle,
	name: r.name,
	description: r.description,
	avatarUrl: r.avatarUrl,
	bannerUrl: r.bannerUrl,
	visibility: r.visibility,
	joinPolicy: r.joinPolicy,
	listed: r.listed,
	memberCount: r.memberCount,
	postSeq: r.postSeq,
	createdAt: r.createdAt,
	updatedAt: r.updatedAt,
	area: r.area,
	createGroups: r.createGroups
});

export const toRoleRow = (r: Raw): RoleRow => ({
	id: compositeId(r.groupDid, r.roleId),
	groupDid: r.groupDid,
	roleId: r.roleId,
	name: r.name,
	description: r.description,
	color: r.color,
	emoji: r.emoji,
	powers: r.powers,
	permissions: r.permissions,
	canAssign: r.canAssign,
	isDefault: r.isDefault,
	isBot: r.isBot,
	position: r.position
});

export const toMembershipRow = (r: Raw): MembershipRow => ({
	id: compositeId(r.groupDid, r.memberDid),
	groupDid: r.groupDid,
	memberDid: r.memberDid,
	roles: r.roles,
	joinedAt: r.joinedAt,
	confirmed: r.confirmed
});

export const toGroupInviteRow = (r: Raw): GroupInviteRow => ({
	id: compositeId(r.groupDid, r.memberDid),
	groupDid: r.groupDid,
	memberDid: r.memberDid,
	invitedBy: r.invitedBy,
	message: r.message,
	createdAt: r.createdAt,
	expiresAt: r.expiresAt
});

export const toJoinRequestRow = (r: Raw): JoinRequestRow => ({
	id: compositeId(r.groupDid, r.memberDid),
	groupDid: r.groupDid,
	memberDid: r.memberDid,
	message: r.message,
	createdAt: r.createdAt
});

export const toPostRow = (r: Raw): PostRow => ({
	uri: r.uri,
	groupDid: r.groupDid,
	seq: r.seq,
	authorDid: r.authorDid,
	text: r.text,
	facets: r.facets,
	media: r.media,
	embed: r.embed,
	createdAt: r.createdAt,
	editedAt: r.editedAt,
	commentCount: r.commentCount,
	hidden: r.hidden,
	poll: r.poll,
	pollTally: r.pollTally
});

export const toCommentRow = (r: Raw): CommentRow => ({
	uri: r.uri,
	postUri: r.postUri,
	parentUri: r.parentUri,
	groupDid: r.groupDid,
	authorDid: r.authorDid,
	text: r.text,
	facets: r.facets,
	media: r.media,
	embed: r.embed,
	depth: r.depth,
	createdAt: r.createdAt,
	editedAt: r.editedAt,
	hidden: r.hidden
});

export const toPollVoteRow = (r: Raw): PollVoteRow => ({
	id: compositeId(r.postUri, r.voterDid),
	postUri: r.postUri,
	groupDid: r.groupDid,
	voterDid: r.voterDid,
	option: r.option,
	votedAt: r.votedAt
});

export const toChannelRow = (r: Raw): ChannelRow => ({
	id: r.id,
	groupDid: r.groupDid,
	name: r.name,
	description: r.description,
	readRoles: r.readRoles,
	messageSeq: r.messageSeq,
	lastMessageAt: r.lastMessageAt,
	createdAt: r.createdAt
});

export const toChannelMessageRow = (r: Raw): ChannelMessageRow => ({
	uri: r.uri,
	channelId: r.channelId,
	seq: r.seq,
	groupDid: r.groupDid,
	authorDid: r.authorDid,
	text: r.text,
	facets: r.facets,
	media: r.media,
	embed: r.embed,
	replyTo: r.replyTo,
	createdAt: r.createdAt,
	editedAt: r.editedAt,
	hidden: r.hidden
});

export const toChannelReadRow = (r: Raw): ChannelReadRow => ({
	id: compositeId(r.channelId, r.memberDid),
	memberDid: r.memberDid,
	channelId: r.channelId,
	lastReadSeq: r.lastReadSeq
});

export const toEventRow = (r: Raw): EventRow => ({
	uri: r.uri,
	groupDid: r.groupDid,
	name: r.name,
	description: r.description,
	bannerUrl: r.bannerUrl,
	startsAt: r.startsAt,
	endsAt: r.endsAt,
	timezone: r.timezone,
	location: r.location,
	showAttendees: r.showAttendees,
	shareable: r.shareable,
	requiresApproval: r.requiresApproval,
	capacity: r.capacity,
	hosts: r.hosts,
	shareToken: r.shareToken,
	createdBy: r.createdBy,
	goingCount: r.goingCount,
	createdAt: r.createdAt,
	updatedAt: r.updatedAt,
	cancelled: r.cancelled
});

export const toRsvpRow = (r: Raw): RsvpRow => ({
	id: compositeId(r.eventUri, r.attendeeDid),
	eventUri: r.eventUri,
	attendeeDid: r.attendeeDid,
	status: r.status,
	isGuest: r.isGuest,
	updatedAt: r.updatedAt,
	checkedInAt: r.checkedInAt,
	checkedInBy: r.checkedInBy
});

export const toTicketRow = (r: Raw): TicketRow => ({
	id: compositeId(r.eventUri, r.attendeeDid),
	eventUri: r.eventUri,
	attendeeDid: r.attendeeDid,
	code: r.code,
	issuedAt: r.issuedAt
});

export const toChatRow = (r: Raw): ChatRow => ({
	id: r.id,
	kind: r.kind,
	title: r.title,
	createdBy: r.createdBy,
	createdAt: r.createdAt,
	keyEpoch: r.keyEpoch,
	messageSeq: r.messageSeq,
	lastMessageAt: r.lastMessageAt,
	keyedEpoch: r.keyedEpoch,
	titleEpoch: r.titleEpoch
});

export const toDmIndexRow = (r: Raw): DmIndexRow => ({
	pairKey: r.pairKey,
	chatId: r.chatId
});

export const toChatMemberRow = (r: Raw): ChatMemberRow => ({
	id: compositeId(r.chatId, r.memberDid),
	chatId: r.chatId,
	memberDid: r.memberDid,
	role: r.role,
	addedBy: r.addedBy,
	joinedAt: r.joinedAt,
	joinedSeq: r.joinedSeq,
	lastReadSeq: r.lastReadSeq,
	muted: r.muted
});

export const toChatKeyRow = (r: Raw): ChatKeyRow => ({
	id: compositeId(r.chatId, r.epoch, r.recipientDid),
	chatId: r.chatId,
	recipientDid: r.recipientDid,
	epoch: r.epoch,
	wrappedKey: r.wrappedKey,
	wrappedBy: r.wrappedBy
});

export const toChatMessageRow = (r: Raw): ChatMessageRow => ({
	id: compositeId(r.chatId, r.seq),
	chatId: r.chatId,
	seq: r.seq,
	senderDid: r.senderDid,
	epoch: r.epoch,
	nonce: r.nonce,
	ciphertext: r.ciphertext,
	createdAt: r.createdAt,
	deleted: r.deleted
});

export const toNotificationRow = (r: Raw): NotificationRow => ({
	id: BigInt(r.id),
	recipientDid: r.recipientDid,
	kind: r.kind,
	actorDid: r.actorDid,
	groupDid: r.groupDid,
	subjectUri: r.subjectUri,
	preview: r.preview,
	createdAt: r.createdAt,
	readAt: r.readAt,
	postUri: r.postUri
});

export const toNotifySettingRow = (r: Raw): NotifySettingRow => ({
	id: compositeId(r.did, r.scope, r.target),
	did: r.did,
	scope: r.scope,
	target: r.target,
	settings: r.settings,
	updatedAt: r.updatedAt
});

export const toPushDeviceRow = (r: Raw): PushDeviceRow => ({
	id: r.id,
	did: r.did,
	platform: r.platform,
	token: r.token,
	createdAt: r.createdAt,
	communityId: r.communityId,
	lastSeenAt: r.lastSeenAt
});

export const toMediaRow = (r: Raw): MediaRow => ({
	id: r.id,
	ownerDid: r.ownerDid,
	scopeKind: r.scopeKind,
	scopeId: r.scopeId,
	kind: r.kind,
	mime: r.mime,
	size: r.size,
	width: r.width,
	height: r.height,
	durationMs: r.durationMs,
	name: r.name,
	status: r.status,
	error: r.error,
	encrypted: r.encrypted,
	storageKey: r.storageKey,
	thumbKey: r.thumbKey,
	sha256: r.sha256,
	compressed: r.compressed,
	createdAt: r.createdAt,
	alt: r.alt
});

// ---- The registry -------------------------------------------------------------------------------

function info<K extends SocialTableName>(
	table: string,
	columns: Stored<SocialRows[K]> | readonly (keyof SocialRows[K] & string)[],
	key: readonly string[],
	toRow: (r: Raw) => SocialRows[K]
): TableInfo<K> {
	return { table, columns, key, toRow };
}

/** Every social table: where it lives, what to select, its key, and its mapper. */
export const SOCIAL_TABLES: { readonly [K in SocialTableName]: TableInfo<K> } = {
	user: info<'user'>(
		'social_users',
		['did', 'handle', 'displayName', 'avatarUrl', 'bio', 'e2eePublicKey', 'createdAt', 'updatedAt'],
		['did'],
		toUserRow
	),
	user_private: info<'user_private'>('social_user_private', ['did', 'onboarded', 'keyBackup', 'location'], ['did'], toUserPrivateRow),
	group: info<'group'>(
		'social_groups',
		['did', 'handle', 'name', 'description', 'avatarUrl', 'bannerUrl', 'visibility', 'joinPolicy', 'listed', 'memberCount', 'postSeq', 'createdAt', 'updatedAt', 'area', 'createGroups'],
		['did'],
		toGroupRow
	),
	role: info<'role'>(
		'social_roles',
		['groupDid', 'roleId', 'name', 'description', 'color', 'emoji', 'powers', 'permissions', 'canAssign', 'isDefault', 'isBot', 'position'],
		['groupDid', 'roleId'],
		toRoleRow
	),
	membership: info<'membership'>('social_memberships', ['groupDid', 'memberDid', 'roles', 'joinedAt', 'confirmed'], ['groupDid', 'memberDid'], toMembershipRow),
	group_invite: info<'group_invite'>(
		'social_group_invites',
		['groupDid', 'memberDid', 'invitedBy', 'message', 'createdAt', 'expiresAt'],
		['groupDid', 'memberDid'],
		toGroupInviteRow
	),
	join_request: info<'join_request'>('social_join_requests', ['groupDid', 'memberDid', 'message', 'createdAt'], ['groupDid', 'memberDid'], toJoinRequestRow),
	post: info<'post'>(
		'social_posts',
		['uri', 'groupDid', 'seq', 'authorDid', 'text', 'facets', 'media', 'embed', 'createdAt', 'editedAt', 'commentCount', 'hidden', 'poll', 'pollTally'],
		['uri'],
		toPostRow
	),
	comment: info<'comment'>(
		'social_comments',
		['uri', 'postUri', 'parentUri', 'groupDid', 'authorDid', 'text', 'facets', 'media', 'embed', 'depth', 'createdAt', 'editedAt', 'hidden'],
		['uri'],
		toCommentRow
	),
	poll_vote: info<'poll_vote'>('social_poll_votes', ['postUri', 'groupDid', 'voterDid', 'option', 'votedAt'], ['postUri', 'voterDid'], toPollVoteRow),
	channel: info<'channel'>(
		'social_channels',
		['id', 'groupDid', 'name', 'description', 'readRoles', 'messageSeq', 'lastMessageAt', 'createdAt'],
		['id'],
		toChannelRow
	),
	channel_message: info<'channel_message'>(
		'social_channel_messages',
		['uri', 'channelId', 'seq', 'groupDid', 'authorDid', 'text', 'facets', 'media', 'embed', 'replyTo', 'createdAt', 'editedAt', 'hidden'],
		['uri'],
		toChannelMessageRow
	),
	channel_read: info<'channel_read'>('social_channel_reads', ['memberDid', 'channelId', 'lastReadSeq'], ['channelId', 'memberDid'], toChannelReadRow),
	event: info<'event'>(
		'social_events',
		[
			'uri', 'groupDid', 'name', 'description', 'bannerUrl', 'startsAt', 'endsAt', 'timezone', 'location', 'showAttendees', 'shareable',
			'requiresApproval', 'capacity', 'hosts', 'shareToken', 'createdBy', 'goingCount', 'createdAt', 'updatedAt', 'cancelled'
		],
		['uri'],
		toEventRow
	),
	rsvp: info<'rsvp'>(
		'social_rsvps',
		['eventUri', 'attendeeDid', 'status', 'isGuest', 'updatedAt', 'checkedInAt', 'checkedInBy'],
		['eventUri', 'attendeeDid'],
		toRsvpRow
	),
	ticket: info<'ticket'>('social_tickets', ['eventUri', 'attendeeDid', 'code', 'issuedAt'], ['eventUri', 'attendeeDid'], toTicketRow),
	chat: info<'chat'>(
		'social_chats',
		['id', 'kind', 'title', 'createdBy', 'createdAt', 'keyEpoch', 'messageSeq', 'lastMessageAt', 'keyedEpoch', 'titleEpoch'],
		['id'],
		toChatRow
	),
	dm_index: info<'dm_index'>('social_dm_index', ['pairKey', 'chatId'], ['pairKey'], toDmIndexRow),
	chat_member: info<'chat_member'>(
		'social_chat_members',
		['chatId', 'memberDid', 'role', 'addedBy', 'joinedAt', 'joinedSeq', 'lastReadSeq', 'muted'],
		['chatId', 'memberDid'],
		toChatMemberRow
	),
	chat_key: info<'chat_key'>('social_chat_keys', ['chatId', 'recipientDid', 'epoch', 'wrappedKey', 'wrappedBy'], ['chatId', 'epoch', 'recipientDid'], toChatKeyRow),
	chat_message: info<'chat_message'>(
		'social_chat_messages',
		['chatId', 'seq', 'senderDid', 'epoch', 'nonce', 'ciphertext', 'createdAt', 'deleted'],
		['chatId', 'seq'],
		toChatMessageRow
	),
	// `id` is generated: select it, never write it (insertValues and upsertRow leave it out).
	notification: info<'notification'>(
		'social_notifications',
		['id', 'recipientDid', 'kind', 'actorDid', 'groupDid', 'subjectUri', 'preview', 'createdAt', 'readAt', 'postUri'],
		['id'],
		toNotificationRow
	),
	notify_setting: info<'notify_setting'>('social_notify_settings', ['did', 'scope', 'target', 'settings', 'updatedAt'], ['did', 'scope', 'target'], toNotifySettingRow),
	push_device: info<'push_device'>('social_push_devices', ['id', 'did', 'platform', 'token', 'communityId', 'createdAt', 'lastSeenAt'], ['id'], toPushDeviceRow),
	media: info<'media'>(
		'social_media',
		[
			'id', 'ownerDid', 'scopeKind', 'scopeId', 'kind', 'mime', 'size', 'width', 'height', 'durationMs', 'name', 'status', 'error', 'encrypted',
			'storageKey', 'thumbKey', 'sha256', 'compressed', 'createdAt', 'alt'
		],
		['id'],
		toMediaRow
	)
};

/** The Postgres name of a social table, as an identifier to interpolate: db`FROM ${tableRef(db, 'post')} p`. */
export function tableRef(db: Db, name: SocialTableName): postgres.Fragment {
	return db`${db(SOCIAL_TABLES[name].table)}`;
}

/**
 * The column list to select for a table, optionally qualified by a table alias. The result keys
 * are the plain camelCase column names either way, ready for the table's mapper.
 */
export function select(db: Db, name: SocialTableName, alias?: string): postgres.Fragment {
	const { columns } = SOCIAL_TABLES[name];
	return db`${db(alias ? columns.map((c) => `${alias}.${c}`) : [...columns])}`;
}

/** Columns a write supplies: every selected column except a generated `notification.id`. */
function writable(name: SocialTableName): string[] {
	const { columns } = SOCIAL_TABLES[name];
	return name === 'notification' ? columns.filter((c) => c !== 'id') : [...columns];
}

/** The value arguments of Postgres.js's insert and update helpers, which its types cannot follow here. */
type HelperRows = never;

/**
 * `INSERT INTO <table> (columns) VALUES (...)` for one row or several, taking only the table's
 * stored columns (a composite `id` or any extra field is ignored; with several rows, the columns
 * of the first). Append `ON CONFLICT ...` or `RETURNING ...` as needed:
 * db`${insertInto(db, 'chat_key', keys)} RETURNING ${select(db, 'chat_key')}`.
 */
export function insertInto<K extends SocialTableName>(
	db: Db,
	name: K,
	rows: Partial<SocialRows[K]> | readonly Partial<SocialRows[K]>[]
): postgres.Fragment {
	const list = Array.isArray(rows) ? rows : [rows];
	const first = list[0];
	if (!first) throw new Error(`insertInto: no ${name} rows to insert.`);
	const cols = writable(name).filter((c) => c in first);
	return db`INSERT INTO ${db(SOCIAL_TABLES[name].table)} ${db(list as HelperRows, cols)}`;
}

/**
 * Inserts a row, or updates the existing row with the same key. Columns named in `keep` are
 * written on insert and left as they are on update: the maintained ones (`seq`, counters,
 * `postSeq`) that a writer's input does not carry, or must not overwrite. Returns the stored row.
 */
export async function upsertRow<K extends SocialTableName>(
	db: Db,
	name: K,
	row: Partial<SocialRows[K]>,
	options: { keep?: readonly (keyof SocialRows[K] & string)[] } = {}
): Promise<SocialRows[K]> {
	const t = SOCIAL_TABLES[name];
	const keep = new Set<string>([...t.key, ...(options.keep ?? [])]);
	const cols = writable(name).filter((c) => c in row);
	const update = cols.filter((c) => !keep.has(c));
	const conflict = db`ON CONFLICT (${db([...t.key])}) DO ${update.length > 0 ? db`UPDATE SET ${db(row as HelperRows, update)}` : db`NOTHING`}`;
	const [stored] = await db`
		INSERT INTO ${db(t.table)} ${db(row as HelperRows, cols)}
		${conflict}
		RETURNING ${select(db, name)}
	`;
	if (stored) return t.toRow(stored) as SocialRows[K];
	// DO NOTHING returns no row when the key existed; read it.
	const where = t.key.map((k) => db`${db(k)} = ${(row as unknown as Record<string, string | number>)[k]!}`);
	const [existing] = await db`SELECT ${select(db, name)} FROM ${db(t.table)} WHERE ${where.reduce((a, b) => db`${a} AND ${b}`)}`;
	if (!existing) throw new Error(`upsertRow: no ${name} row after writing it.`);
	return t.toRow(existing) as SocialRows[K];
}

/**
 * Writes only `changes`' columns of the row `key` names, if it is still there: never inserts, and
 * leaves every other column as it stands. For a request that changes a few fields of a row it read
 * before a network call, so what changed meanwhile is not written back over. Answers whether the
 * row was there.
 */
export async function updateRow<K extends SocialTableName>(
	db: Db,
	name: K,
	key: Partial<SocialRows[K]>,
	changes: Partial<SocialRows[K]>
): Promise<boolean> {
	const t = SOCIAL_TABLES[name];
	const where = t.key
		.map((k) => db`${db(k)} = ${(key as unknown as Record<string, string | number>)[k]!}`)
		.reduce((a, b) => db`${a} AND ${b}`);
	const cols = writable(name).filter((c) => c in changes && !t.key.includes(c));
	const found =
		cols.length > 0
			? await db`UPDATE ${db(t.table)} SET ${db(changes as HelperRows, cols)} WHERE ${where} RETURNING 1`
			: await db`SELECT 1 FROM ${db(t.table)} WHERE ${where}`;
	return found.length > 0;
}
