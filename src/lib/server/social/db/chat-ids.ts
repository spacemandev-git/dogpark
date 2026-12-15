/**
 * The rule for a chat's ID, which the hub's `create_chat` enforces and the index's reads of chat
 * rows can rely on. Clients trust a direct message because its ID names its two members (`dmChatId`
 * in `@dogpark/crypto`, worked out on the device), so the server refuses any other ID for
 * one: otherwise either of the two could make a chat the other's app will not open, standing in the
 * way of the real one. And no group chat may take a `dm-` ID.
 */

import { DM_CHAT_PREFIX, dmChatId } from '@dogpark/crypto';

/** What a chat ID may look like at all: letters, digits and `-`, 8 to 64 characters. */
export const CHAT_ID_RE = /^[A-Za-z0-9-]{8,64}$/;

/** The `social_dm_index` key of a pair: the two DIDs, sorted, joined with `#`. */
export function dmPairKey(a: string, b: string): string {
	return [a, b].sort().join('#');
}

/** The one chat ID two people's direct message may have, or null when they cannot have one. */
export function dmChatIdOf(a: string, b: string): string | null {
	try {
		return dmChatId(a, b);
	} catch {
		return null;
	}
}

/**
 * Checks a new chat's ID against its kind and its members (`memberDids`: everyone the creating
 * call names, the creator included). Returns the message to refuse with, or null when it is valid:
 *
 * - the ID has the allowed shape;
 * - `kind` is `dm` or `group`, and the ID starts with `dm-` exactly when `kind` is `dm`;
 * - a `dm` has exactly two different members and its ID is `dmChatId` of them.
 *
 * Member count, title and quota rules for a group chat are the caller's.
 */
export function checkChatId(chatId: string, kind: string, memberDids: readonly string[]): string | null {
	if (!CHAT_ID_RE.test(chatId)) return 'Invalid chat ID.';
	if (kind !== 'dm' && kind !== 'group') return 'A chat is a dm or a group.';
	if (chatId.startsWith(DM_CHAT_PREFIX) !== (kind === 'dm')) return 'Invalid chat ID.';
	if (kind === 'dm') {
		if (memberDids.length !== 2 || memberDids[0] === memberDids[1]) return 'A direct message has exactly two people.';
		if (chatId !== dmChatIdOf(memberDids[0]!, memberDids[1]!)) return 'Invalid chat ID.';
	}
	return null;
}
