/**
 * Account pictures: whatever a person uploads is decoded, turned upright, cropped to a 512px
 * square, stripped of metadata (sharp drops EXIF, GPS included, unless asked to keep it) and
 * stored as WebP in `account_avatars`. `accounts.avatar_version` goes up on every change, so
 * `/avatars/<id>?v=<version>` can be cached forever.
 */

import { imageQueue } from '@dogpark/api';
import sharp from 'sharp';
import { inTransaction, type Db } from '../db/client.ts';

export const AVATAR_MAX_BYTES = 5 * 1024 * 1024;
export const AVATAR_SIZE = 512;
/** What sharp in this build can actually decode. HEIC (HEVC) is not among them; AVIF is. */
const ACCEPTED_FORMATS = new Set(['jpeg', 'png', 'webp', 'heif']);

export class AvatarError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'AvatarError';
	}
}

export interface ProcessedAvatar {
	bytes: Buffer;
	contentType: 'image/webp';
	width: number;
	height: number;
}

/** Decodes and normalises an upload. Throws `AvatarError` with a message fit to show. */
export async function processAvatar(input: Uint8Array): Promise<ProcessedAvatar> {
	if (input.byteLength === 0) throw new AvatarError('Choose a photo to upload.');
	if (input.byteLength > AVATAR_MAX_BYTES) throw new AvatarError('That photo is over 5 MB. Choose a smaller one.');
	// Decoding takes memory in proportion to the picture, so it waits its turn with every other picture the server decodes.
	if (!imageQueue.canAccept()) throw new AvatarError('Lots of photos are being processed right now. Try again in a minute.');
	return imageQueue.run(() => decode(input));
}

async function decode(input: Uint8Array): Promise<ProcessedAvatar> {
	// Bounded so a small file that claims enormous dimensions cannot eat the server's memory.
	const options = { limitInputPixels: 50_000_000, failOn: 'error' as const };
	let format: string | undefined;
	try {
		({ format } = await sharp(input, options).metadata());
	} catch {
		throw new AvatarError('That file is not an image this site can read. Use a JPEG, PNG or WebP.');
	}
	if (!format || !ACCEPTED_FORMATS.has(format)) {
		throw new AvatarError('Use a JPEG, PNG or WebP photo.');
	}

	try {
		const { data, info } = await sharp(input, options)
			.rotate()
			.resize(AVATAR_SIZE, AVATAR_SIZE, { fit: 'cover', position: 'attention' })
			.webp({ quality: 82 })
			.toBuffer({ resolveWithObject: true });
		return { bytes: data, contentType: 'image/webp', width: info.width, height: info.height };
	} catch {
		throw new AvatarError('That photo could not be read. It may be damaged; try another.');
	}
}

/** Stores an account's picture, replacing any earlier one, and returns the new version. */
export async function storeAvatar(db: Db, accountId: string, avatar: ProcessedAvatar): Promise<number> {
	return inTransaction(db, async (tx) => {
		await tx`
			INSERT INTO account_avatars (account_id, content_type, bytes, width, height, updated_at)
			VALUES (${accountId}, ${avatar.contentType}, ${avatar.bytes}, ${avatar.width}, ${avatar.height}, now())
			ON CONFLICT (account_id) DO UPDATE SET
				content_type = excluded.content_type,
				bytes = excluded.bytes,
				width = excluded.width,
				height = excluded.height,
				updated_at = now()
		`;
		const [row] = await tx<{ avatarVersion: number }[]>`
			UPDATE accounts SET
				-- Never a number this account has used before, even after a removal reset it to 0.
				avatar_version = GREATEST(avatar_version, avatar_version_max) + 1,
				avatar_version_max = GREATEST(avatar_version, avatar_version_max) + 1,
				updated_at = now()
			WHERE id = ${accountId}
			RETURNING avatar_version
		`;
		if (!row) throw new Error('That account no longer exists.');
		return row.avatarVersion;
	});
}

/**
 * Removes an account's picture and sets the version to 0, which means "no avatar" everywhere.
 * A later upload continues from `avatar_version_max`, so it never reuses a number
 * that a browser may still hold an immutable copy of.
 */
export async function removeAvatar(db: Db, accountId: string): Promise<void> {
	await inTransaction(db, async (tx) => {
		await tx`DELETE FROM account_avatars WHERE account_id = ${accountId}`;
		await tx`UPDATE accounts SET avatar_version = 0, updated_at = now() WHERE id = ${accountId}`;
	});
}

export interface StoredAvatar {
	contentType: string;
	bytes: Uint8Array;
	updatedAt: Date;
}

export async function getAvatar(db: Db, accountId: string): Promise<StoredAvatar | null> {
	const [row] = await db<StoredAvatar[]>`
		SELECT content_type, bytes, updated_at FROM account_avatars WHERE account_id = ${accountId}
	`;
	return row ?? null;
}

/**
 * The picture `/avatars/<id>` serves: none for an account that is suspended, has no picture, or
 * does not exist, which all answer the same 404 so the address says nothing about which it is.
 */
export async function publicAvatar(db: Db, accountId: string): Promise<(StoredAvatar & { accountId: string; version: number }) | null> {
	const [row] = await db<(StoredAvatar & { accountId: string; version: number })[]>`
		SELECT a.id AS account_id, a.avatar_version AS version, p.content_type, p.bytes, p.updated_at
		FROM accounts a JOIN account_avatars p ON p.account_id = a.id
		WHERE a.id = ${accountId} AND NOT a.is_suspended AND a.avatar_version > 0
	`;
	return row ?? null;
}
