/**
 * A community's icon from whatever its runner uploads: decoded, turned upright, cropped to a 512px
 * square from the centre (an icon is usually a logo, so nothing clever about where to crop), and
 * stripped of metadata. PNG, so a logo keeps its transparency; a photo that would be too large as
 * PNG becomes WebP. Same bounds as account pictures (`account/avatar.ts`).
 */

import { imageQueue } from '@dogpark/api';
import sharp from 'sharp';
import type { IconInput } from '@dogpark/communities';

export const ICON_MAX_UPLOAD = 5 * 1024 * 1024;
const SIZE = 512;
/** `setIcon` refuses anything bigger. */
const STORED_MAX = 512 * 1024;
const ACCEPTED = new Set(['jpeg', 'png', 'webp', 'heif', 'gif']);

export class IconError extends Error {}

export async function processIcon(input: Uint8Array): Promise<IconInput> {
	if (input.byteLength === 0) throw new IconError('Choose an image to upload.');
	if (input.byteLength > ICON_MAX_UPLOAD) throw new IconError('That image is over 5 MB. Choose a smaller one.');
	// Decoding takes memory in proportion to the picture, so it waits its turn with every other picture the server decodes.
	if (!imageQueue.canAccept()) throw new IconError('Lots of pictures are being processed right now. Try again in a minute.');
	return imageQueue.run(() => decode(input));
}

async function decode(input: Uint8Array): Promise<IconInput> {
	const options = { limitInputPixels: 50_000_000, failOn: 'error' as const };
	let format: string | undefined;
	try {
		({ format } = await sharp(input, options).metadata());
	} catch {
		throw new IconError('That file is not an image this site can read. Use a PNG, JPEG or WebP.');
	}
	if (!format || !ACCEPTED.has(format)) throw new IconError('Use a PNG, JPEG or WebP image.');
	try {
		const square = sharp(input, options).rotate().resize(SIZE, SIZE, { fit: 'cover', position: 'centre' });
		let out = await square.clone().png({ compressionLevel: 9, palette: false }).toBuffer();
		let contentType = 'image/png';
		if (out.byteLength > STORED_MAX) out = await square.clone().png({ compressionLevel: 9, palette: true }).toBuffer();
		if (out.byteLength > STORED_MAX) {
			out = await square.clone().webp({ quality: 85 }).toBuffer();
			contentType = 'image/webp';
		}
		return { contentType, bytes: new Uint8Array(out), width: SIZE, height: SIZE };
	} catch {
		throw new IconError('That image could not be read. It may be damaged; try another.');
	}
}
