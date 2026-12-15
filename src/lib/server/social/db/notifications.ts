/**
 * Storing a notification, the one way: the recipient's own settings decide whether it is kept and
 * whether it is pushed, and a person keeps only their newest `NOTIFICATIONS_KEPT`. Both the index
 * (`ServiceIndex.notify`: comments, mentions, events, join requests ...) and the hub (`create_chat`
 * and `add_chat_members` tell the people added) store notifications through here.
 */

import { notifyLevelFor, notifyRuleFor } from '@dogpark/shared';
import type { NotificationInput, NotificationRow } from '@dogpark/index';
import type { Db } from '../../db/client.ts';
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
 * Stores one notification as its recipient's settings say, and returns it, or null when nothing
 * was stored:
 *
 * - The recipient is the actor: nothing (nobody is told of their own doing).
 * - The setting that decides this kind (`notifyRuleFor`: the group's `posts`, `comments`,
 *   `mentions`, `events` or `requests`, or the event's `updates` or `rsvps`) is `off`: nothing.
 * - It is `app`: stored, `push: false`.
 * - It is `push`, or no setting decides this kind (let in, invited, given a role, added to a chat,
 *   a reminder): stored, `push: true`.
 *
 * Then the recipient's oldest rows past `NOTIFICATIONS_KEPT` are deleted (those another
 * transaction holds are left for a later trim). Touches the recipient's
 * `notification` change. The caller hands rows with `push` to the push feed after commit, with
 * `changes.afterCommit`, so a notification that rolled back is never pushed.
 */
export async function addNotification(db: Db, changes: ChangeCollector, item: NotificationInput): Promise<StoredNotification | null> {
	if (item.recipientDid === item.actorDid) return null;
	const rule = notifyRuleFor(item);
	let stored: string | undefined;
	if (rule && rule.target) {
		const [setting] = await db<{ settings: string }[]>`
			SELECT settings FROM social_notify_settings
			 WHERE did = ${item.recipientDid} AND scope = ${rule.scope} AND target = ${rule.target}
		`;
		stored = setting?.settings;
	}
	const level = notifyLevelFor(item, () => stored);
	if (level === 'off') return null;

	const [inserted] = await db`
		INSERT INTO social_notifications
			(recipient_did, kind, actor_did, group_did, subject_uri, preview, created_at, read_at, post_uri)
		VALUES
			(${item.recipientDid}, ${item.kind}, ${item.actorDid}, ${item.groupDid}, ${item.subjectUri}, ${item.preview},
			 ${item.createdAt}::double precision, 0, ${item.postUri ?? ''})
		RETURNING ${select(db, 'notification')}
	`;
	// Rows another transaction is already trimming (or marking read) are skipped, never waited for:
	// two writes that each tell the same people in a different order would otherwise each hold one
	// person's old rows and wait for the other's, a deadlock. Skipped rows go with the next trim.
	await db`
		DELETE FROM social_notifications
		 WHERE id IN (
			SELECT id FROM social_notifications
			 WHERE recipient_did = ${item.recipientDid}
			   AND id < (SELECT id FROM social_notifications WHERE recipient_did = ${item.recipientDid}
			             ORDER BY id DESC OFFSET ${NOTIFICATIONS_KEPT - 1} LIMIT 1)
			   FOR UPDATE SKIP LOCKED)
	`;
	changes.touch({ table: 'notification', did: item.recipientDid });
	return { row: toNotificationRow(inserted!), push: level === 'push' };
}
