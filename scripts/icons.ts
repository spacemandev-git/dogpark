/**
 * Cuts Dog Park's dog out of its drawing (scripts/brand/dog.png) into the transparent mark the
 * server draws the platform's icons from (`src/lib/components/pwa/dog-mark.png`). Communities' icons
 * are drawn at request time from their own picture or initials (`icons.server.ts`); only the dog is
 * made ahead. Run `bun scripts/icons.ts` after changing the drawing, and commit what it writes.
 *
 * The drawing sits on a flat beige ground. The dog is cut out by flooding that ground in from the
 * edges (the dog has a dark outline all round, so the flood stops at it).
 */
import sharp from 'sharp';

const here = (path: string) => new URL(path, import.meta.url).pathname;
const SOURCE = here('./brand/dog.png');
const OUT = here('../src/lib/components/pwa/dog-mark.png');

/** The drawing's ground. The server puts the dog back on it for opaque icons. */
const GROUND = { r: 234, g: 224, b: 214 };
/** How far (summed over channels) a pixel may be from the ground and still be ground. */
const TOLERANCE = 24;
/** Height of the mark: the largest icon (512) needs no more. */
const HEIGHT = 480;

const { data, info } = await sharp(SOURCE).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const { width: w, height: h } = info;
const ground = (i: number) => Math.abs(data[i * 3]! - GROUND.r) + Math.abs(data[i * 3 + 1]! - GROUND.g) + Math.abs(data[i * 3 + 2]! - GROUND.b) <= TOLERANCE;
const outside = new Uint8Array(w * h);
const stack: number[] = [];
for (let x = 0; x < w; x++) stack.push(x, (h - 1) * w + x);
for (let y = 0; y < h; y++) stack.push(y * w, y * w + w - 1);
while (stack.length) {
	const i = stack.pop()!;
	if (outside[i] || !ground(i)) continue;
	outside[i] = 1;
	const x = i % w;
	if (x > 0) stack.push(i - 1);
	if (x < w - 1) stack.push(i + 1);
	if (i >= w) stack.push(i - w);
	if (i < w * (h - 1)) stack.push(i + w);
}
const rgba = Buffer.alloc(w * h * 4);
let minX = w, minY = h, maxX = 0, maxY = 0;
for (let i = 0; i < w * h; i++) {
	rgba[i * 4] = data[i * 3]!;
	rgba[i * 4 + 1] = data[i * 3 + 1]!;
	rgba[i * 4 + 2] = data[i * 3 + 2]!;
	if (outside[i]) continue;
	const x = i % w, y = (i / w) | 0;
	// Half-transparent along the edge, so the beige fringe of the outline does not show on dark grounds.
	const edge = (x > 0 && outside[i - 1]) || (x < w - 1 && outside[i + 1]) || (y > 0 && outside[i - w]) || (y < h - 1 && outside[i + w]);
	rgba[i * 4 + 3] = edge ? 128 : 255;
	minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
}
await sharp(rgba, { raw: { width: w, height: h, channels: 4 } })
	.extract({ left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1 })
	.resize({ height: HEIGHT, kernel: 'lanczos3' })
	.png({ compressionLevel: 9, palette: true, quality: 90 })
	.toFile(OUT);
console.log('wrote', OUT);
