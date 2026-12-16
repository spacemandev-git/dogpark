/** A community's icon is decoded in the queue every picture the server decodes waits in. */

import { expect, test } from 'bun:test';
import { imageQueue } from '@dogpark/api';
import sharp from 'sharp';
import { processIcon } from './icon.server.ts';

test('an icon waits in the shared picture queue, and is refused when it is full', async () => {
	const png = new Uint8Array(await sharp({ create: { width: 64, height: 64, channels: 4, background: '#88ccaa80' } }).png().toBuffer());
	const release = Promise.withResolvers<void>();
	const held: Promise<void>[] = [];
	while (imageQueue.canAccept()) held.push(imageQueue.run(() => release.promise));
	await expect(processIcon(png)).rejects.toThrow('Lots of pictures are being processed');
	release.resolve();
	await Promise.all(held);
	expect(await processIcon(png)).toMatchObject({ contentType: 'image/png', width: 512, height: 512 });
});
