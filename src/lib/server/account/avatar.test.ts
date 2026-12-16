/**
 * Who sees an account's picture at `/avatars/<id>` (`publicAvatar`), against a real Postgres:
 * anyone, until the account is suspended or the picture removed, and then nobody, with the same
 * answer as for an account that never had one.
 */

import { afterAll, beforeAll, expect, test } from 'bun:test';
import { imageQueue } from '@dogpark/api';
import sharp from 'sharp';
import { createTestDb, type TestDb } from '../db/testing.ts';
import { processAvatar, publicAvatar, removeAvatar, storeAvatar } from './avatar.ts';

let t: TestDb;
beforeAll(async () => {
	t = await createTestDb('avatar');
});
afterAll(() => t.drop());

const picture = { bytes: Buffer.from('RIFF....WEBP'), contentType: 'image/webp' as const, width: 512, height: 512 };

test("a suspended account's picture is not served, and comes back when it is restored", async () => {
	const [row] = await t.sql<{ id: string }[]>`
		INSERT INTO accounts (did, handle, name) VALUES ('did:plc:pictured', 'pictured.pack.dogpark.test', 'Pictured') RETURNING id
	`;
	const id = row!.id;
	expect(await publicAvatar(t.sql, id)).toBeNull();
	const version = await storeAvatar(t.sql, id, picture);
	expect(await publicAvatar(t.sql, id)).toMatchObject({ accountId: id, version, contentType: 'image/webp' });

	await t.sql`UPDATE accounts SET is_suspended = true, suspended_at = now() WHERE id = ${id}`;
	expect(await publicAvatar(t.sql, id)).toBeNull();
	await t.sql`UPDATE accounts SET is_suspended = false, suspended_at = NULL WHERE id = ${id}`;
	expect(await publicAvatar(t.sql, id)).not.toBeNull();

	await removeAvatar(t.sql, id);
	expect(await publicAvatar(t.sql, id)).toBeNull();
});

test('a picture waits in the queue every decoded picture shares, and is refused when it is full', async () => {
	const png = new Uint8Array(await sharp({ create: { width: 64, height: 48, channels: 3, background: '#88ccaa' } }).png().toBuffer());
	const release = Promise.withResolvers<void>();
	const held: Promise<void>[] = [];
	while (imageQueue.canAccept()) held.push(imageQueue.run(() => release.promise));
	await expect(processAvatar(png)).rejects.toThrow('Lots of photos are being processed');
	release.resolve();
	await Promise.all(held);
	expect(await processAvatar(png)).toMatchObject({ contentType: 'image/webp', width: 512, height: 512 });
});
