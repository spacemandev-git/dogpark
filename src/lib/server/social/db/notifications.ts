/**
 * Storing a notification, the one way: the recipient's own settings decide whether it is kept and
 * whether it is pushed, and a person keeps only their newest `NOTIFICATIONS_KEPT`. Both the index
 * (`ServiceIndex.notify`: comments, mentions, events, join requests ...) and the hub (`create_chat`
 * and `add_chat_members` tell the people added) store notifications through here, so the checks
 * below cover every caller, present and future.
 */

import { NOTIFY_BOUNDS, NSID, notificationKindsNeeding, notifyLevelFor, notifyRuleFor } from '@dogpark/shared';
import type { NotificationInput, NotificationRow } from '@dogpark/index';
import type postgres from 'postgres';
import type { Db } from '../../db/client.ts';
import { canReadChannelSql, canReadGroupSql, isMemberSql } from './access.ts';
import type { ChangeCollector } from './changes.ts';
import { select, toNotificationRow } from './rows.ts';

/**
 * How many notifications one person keeps. `my_notifications` reads a person's newest, and the
 * index and the "mark read" call walk all of theirs, so without a ceiling one busy (or targeted)
 * account would make each of those slower for good.
 */
export const NOTIFICATIONS_KEPT = 500;

export interface StoredNotification {
	row: NotificationRow;
	/** The recipient wants it on their devices too. Hand `row` to the push feed after commit. */
	push: boolean;
}

/**
 * Whether the notification `n` (its kind, group and subject, as SQL) may reach `me`, and stay in
 * their list: the access `NOTIFICATION_ACCESS` in `@dogpark/shared` names for its kind, as of now.
 * A person who lost the group, the channel or the event stops hearing of it, and stops seeing what
 * they were told of it before.
 */
export function mayReceiveSql(
	db: Db,
	n: { kind: postgres.Fragment; groupDid: postgres.Fragment; subjectUri: postgres.Fragment },
	me: string
): postgres.Fragment {
	const kinds = (access: Parameters<typeof notificationKindsNeeding>[0]) => db`${notificationKindsNeeding(access)}::text[]`;
	// A channel message's URI is its channel's ID and three more parts (`notificationChannel`).
	const channelId = db`array_to_string((string_to_array(${n.subjectUri}, '/'))[1:4], '/')`;
	return db`(CASE
		WHEN ${n.groupDid} = '' OR ${n.kind} = ANY (${kinds('none')}) THEN TRUE
		WHEN ${n.kind} = ANY (${kinds('read')}) AND split_part(${n.subjectUri}, '/', 3) = ${NSID.channelSpace}::text THEN EXISTS (
			SELECT 1 FROM social_channels sx_nc
			 WHERE sx_nc.id = ${channelId} AND sx_nc.group_did = ${n.groupDid} AND ${canReadChannelSql(db, 'sx_nc', me)})
		WHEN ${n.kind} = ANY (${kinds('read')}) THEN ${canReadGroupSql(db, n.groupDid, me)}
		WHEN ${n.kind} = ANY (${kinds('event')}) THEN (${isMemberSql(db, n.groupDid, me)}
			OR EXISTS (SELECT 1 FROM social_rsvps sx_nr WHERE sx_nr.event_uri = ${n.subjectUri} AND sx_nr.attendee_did = ${me}))
		ELSE ${isMemberSql(db, n.groupDid, me)}
	END)`;
}

/**
 * Stores one notification as its recipient's settings say, and returns it, or null when nothing
 * was stored:
 *
 * - The recipient is the actor: nothing (nobody is told of their own doing).
 * - The recipient may not read what it is about (`mayReceiveSql`): nothing.
 * - The setting that decides this kind (`notifyRuleFor`: the group's `posts`, `comments`,
 *   `mentions`, `events` or `requests`, or the event's `updates` or `rsvps`) is `off`: nothing.
 * - A mention, when the actor has already told the recipient of `NOTIFY_BOUNDS.mentionsPerWindow`
 *   mentions in the last `mentionWindowMs`: nothing.
 * - It is `app`: stored, `push: false`.
 * - It is `push`, or no setting decides this kind (let in, invited, given a role, added to a chat,
 *   a reminder): stored, `push: true`.
 *
 * The same notice again (kind, actor, group and subject) while the first is still unread replaces
 * it, and is not pushed again: a join request withdrawn and made again, an event edited twice.
 *
 * Then the recipient's oldest rows past `NOTIFICATIONS_KEPT` are deleted, and past
 * `NOTIFY_BOUNDS.keptPerActor` from this actor and `keptPerGroup` about this group, so that one
 * person or group cannot push out the rest (rows another transaction holds are left for a later
 * trim). Touches the recipient's `notification` change. The caller hands rows with `push` to the
 * push feed after commit, with `changes.afterCommit`, so a notification that rolled back is never
 * pushed.
 */
export async function addNotification(db: Db, changes: ChangeCollector, item: NotificationInput): Promise<StoredNotification | null> {
	if (item.recipientDid === item.actorDid) return null;
	const me = item.recipientDid;
	const [access] = await db<{ ok: boolean }[]>`
		SELECT ${mayReceiveSql(db, { kind: db`${item.kind}::text`, groupDid: db`${item.groupDid}::text`, subjectUri: db`${item.subjectUri}::text` }, me)} AS ok`;
	if (!access?.ok) return null;
	const rule = notifyRuleFor(item);
	let stored: string | undefined;
	if (rule && rule.target) {
		const [setting] = await db<{ settings: string }[]>`
			SELECT settings FROM social_notify_settings
			 WHERE did = ${me} AND scope = ${rule.scope} AND target = ${rule.target}
		`;
		stored = setting?.settings;
	}
	const level = notifyLevelFor(item, () => stored);
	if (level === 'off') return null;
	if (item.kind === 'mention' && item.actorDid) {
		const [recent] = await db<{ n: number }[]>`
			SELECT count(*)::int AS n FROM social_notifications
			 WHERE recipient_did = ${me} AND actor_did = ${item.actorDid} AND kind = 'mention'
			   AND created_at > ${item.createdAt - NOTIFY_BOUNDS.mentionWindowMs}::double precision
		`;
		if (recent!.n >= NOTIFY_BOUNDS.mentionsPerWindow) return null;
	}

	const repeated = await db`
		DELETE FROM social_notifications
		 WHERE recipient_did = ${me} AND kind = ${item.kind} AND actor_did = ${item.actorDid}
		   AND group_did = ${item.groupDid} AND subject_uri = ${item.subjectUri} AND read_at = 0
		RETURNING 1
	`;
	const [inserted] = await db`
		INSERT INTO social_notifications
			(recipient_did, kind, actor_did, group_did, subject_uri, preview, created_at, read_at, post_uri)
		VALUES
			(${me}, ${item.kind}, ${item.actorDid}, ${item.groupDid}, ${item.subjectUri}, ${item.preview},
			 ${item.createdAt}::double precision, 0, ${item.postUri ?? ''})
		RETURNING ${select(db, 'notification')}
	`;
	// Rows another transaction is already trimming (or marking read) are skipped, never waited for:
	// two writes that each tell the same people in a different order would otherwise each hold one
	// person's old rows and wait for the other's, a deadlock. Skipped rows go with the next trim.
	const trim = (among: postgres.Fragment, kept: number) => db`
		DELETE FROM social_notifications
		 WHERE id IN (
			SELECT id FROM social_notifications
			 WHERE recipient_did = ${me} AND ${among}
			   AND id < (SELECT id FROM social_notifications WHERE recipient_did = ${me} AND ${among}
			             ORDER BY id DESC OFFSET ${kept - 1} LIMIT 1)
			   FOR UPDATE SKIP LOCKED)
	`;
	await trim(db`TRUE`, NOTIFICATIONS_KEPT);
	if (item.actorDid) await trim(db`actor_did = ${item.actorDid}`, NOTIFY_BOUNDS.keptPerActor);
	if (item.groupDid) await trim(db`group_did = ${item.groupDid}`, NOTIFY_BOUNDS.keptPerGroup);
	changes.touch({ table: 'notification', did: me });
	return { row: toNotificationRow(inserted!), push: level === 'push' && repeated.length === 0 };
}
