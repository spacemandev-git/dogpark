/**
 * The installable app's icons, drawn per host at request time: a community's own picture, or its
 * initials on its accent color when it has none; Dog Park's dog on the platform. Drawn with sharp
 * and kept in memory (a bounded number), keyed by everything that changes the picture, so a new
 * icon or accent is drawn fresh and an old one ages out.
 */

import sharp from 'sharp';
import { contrastRatio, paletteFor } from '@dogpark/shared/theme';
import { drawableInitials, initialsSvg } from './glyphs.ts';

export type IconKind = 'any-192' | 'any-512' | 'maskable-192' | 'maskable-512' | 'apple' | 'favicon' | 'badge';

/** What an icon is drawn from: the platform, or a community (its picture loaded only when needed). */
export type IconSource =
	| { kind: 'platform' }
	| {
			kind: 'community';
			id: string;
			name: string;
			slug: string;
			accent: string;
			iconVersion: number;
			loadIcon: () => Promise<Uint8Array | null>;
	  };

/** The dog's own ground, from its drawing. */
const GROUND = '#EAE0D6';

const SIZES: Record<IconKind, number> = {
	'any-192': 192,
	'any-512': 512,
	'maskable-192': 192,
	'maskable-512': 512,
	apple: 180,
	favicon: 48,
	badge: 96
};

/** The dog, loaded the first time the platform's icon is drawn (a build asset, inlined by Vite). */
let dog: Promise<Buffer> | null = null;
function dogBytes(): Promise<Buffer> {
	dog ??= import('./dog-mark.png?inline').then(({ default: url }: { default: string }) => Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
	return dog;
}

/** The ink for initials on the accent: white where it reads, otherwise a deep shade of the accent's hue. */
export function initialsInk(accent: string): string {
	if (contrastRatio('#FFFFFF', accent) >= 3) return '#FFFFFF';
	const deep = paletteFor(accent, 'light').ink;
	return contrastRatio(deep, accent) >= 4.5 ? deep : '#000000';
}

/** `inner` (a picture) centred on a square of `size` filled with `background`, at `share` of its width. */
async function onSquare(inner: Buffer, size: number, share: number, background: string): Promise<Buffer> {
	const side = Math.round(size * share);
	const fitted = await sharp(inner).resize(side, side, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
	const offset = Math.round((size - side) / 2);
	return sharp({ create: { width: size, height: size, channels: 4, background } })
		.composite([{ input: fitted, left: offset, top: offset }])
		.png()
		.toBuffer();
}

/** Android draws only a badge's alpha, in one color: a white shape on transparency. */
async function badgeFrom(png: Buffer, size: number): Promise<Buffer> {
	const { data, info } = await sharp(png).resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
	for (let i = 0; i < info.width * info.height; i++) {
		const light = 0.299 * data[i * 4]! + 0.587 * data[i * 4 + 1]! + 0.114 * data[i * 4 + 2]!;
		// The dark parts (outline, eyes) drop out, so the shape still reads at 24 dp.
		const alpha = light < 110 ? 0 : data[i * 4 + 3]!;
		data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = 255;
		data[i * 4 + 3] = alpha;
	}
	return sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
}

async function draw(source: IconSource, kind: IconKind): Promise<Buffer> {
	const size = SIZES[kind];
	if (source.kind === 'platform') {
		const dog = await dogBytes();
		if (kind === 'badge') return badgeFrom(dog, size);
		if (kind === 'favicon') return onSquare(dog, size, 1, 'rgba(0,0,0,0)');
		// A maskable icon may be cut to a circle 80% wide, so the dog stays inside it, ears included.
		return onSquare(dog, size, kind.startsWith('maskable') ? 0.6 : 0.84, GROUND);
	}
	const initials = drawableInitials(source.name, source.slug);
	const ink = initialsInk(source.accent);
	if (kind === 'badge') {
		const svg = initialsSvg(initials, size, 'none', '#FFFFFF', initials.length > 1 ? 0.42 : 0.56);
		return sharp(Buffer.from(svg)).png().toBuffer();
	}
	const own = source.iconVersion > 0 ? await source.loadIcon() : null;
	const maskable = kind.startsWith('maskable');
	if (own) {
		const square = await sharp(own).resize(size, size, { fit: 'cover' }).png().toBuffer();
		return maskable ? onSquare(square, size, 0.72, source.accent) : sharp(square).flatten({ background: source.accent }).png().toBuffer();
	}
	// Two letters are smaller than one; a maskable icon keeps them well inside the safe circle.
	const share = (initials.length > 1 ? 0.34 : 0.44) * (maskable ? 0.8 : 1);
	return sharp(Buffer.from(initialsSvg(initials, size, source.accent, ink, share))).png().toBuffer();
}

/** An ICO file holding the given PNGs (each at most 256 px), which every browser reads. */
export function icoOf(pngs: { size: number; bytes: Buffer }[]): Buffer {
	const header = Buffer.alloc(6 + 16 * pngs.length);
	header.writeUInt16LE(0, 0);
	header.writeUInt16LE(1, 2);
	header.writeUInt16LE(pngs.length, 4);
	let offset = header.length;
	pngs.forEach(({ size, bytes }, i) => {
		const at = 6 + i * 16;
		header.writeUInt8(size >= 256 ? 0 : size, at);
		header.writeUInt8(size >= 256 ? 0 : size, at + 1);
		header.writeUInt16LE(1, at + 4);
		header.writeUInt16LE(32, at + 6);
		header.writeUInt32LE(bytes.length, at + 8);
		header.writeUInt32LE(offset, at + 12);
		offset += bytes.length;
	});
	return Buffer.concat([header, ...pngs.map((p) => p.bytes)]);
}

// ----- The cache ---------------------------------------------------------------------------------

/** Enough for every icon of a few dozen communities; each is a few KB. */
const MAX_CACHED = 300;
const cache = new Map<string, Promise<Buffer>>();

function keyOf(source: IconSource, kind: IconKind): string {
	return source.kind === 'platform' ? `platform:${kind}` : `${source.id}:${source.iconVersion}:${source.accent}:${source.name}:${kind}`;
}

/** The icon as PNG bytes, drawn once and then served from memory. */
export function iconPng(source: IconSource, kind: IconKind): Promise<Buffer> {
	const key = keyOf(source, kind);
	const held = cache.get(key);
	if (held) {
		// Most recently used last, so the oldest is the first to go.
		cache.delete(key);
		cache.set(key, held);
		return held;
	}
	const drawing = draw(source, kind);
	cache.set(key, drawing);
	// A failed drawing is not kept: the next request tries again.
	drawing.catch(() => cache.delete(key));
	while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!);
	return drawing;
}

/** The favicon: 32 and 48 px in one ICO. */
export async function faviconIco(source: IconSource): Promise<Buffer> {
	const png48 = await iconPng(source, 'favicon');
	const png32 = await sharp(png48).resize(32, 32).png().toBuffer();
	return icoOf([
		{ size: 32, bytes: png32 },
		{ size: 48, bytes: png48 }
	]);
}

/** How long a response may be kept: for ever when it names the current version, briefly otherwise. */
export function iconCacheControl(requested: string | null, current: string | number): string {
	return requested !== null && requested === String(current) ? 'public, max-age=31536000, immutable' : 'public, max-age=3600';
}
