/**
 * Makes every Dog Park icon from the one drawing of the dog (scripts/dog.png): the web app's logo,
 * favicons, install icons and notification badge, and the phone apps' launcher icons. Run with
 * `bun scripts/icons.ts` from apps/web after changing the drawing, and commit what it writes.
 *
 * The drawing sits on a flat beige ground. The dog is cut out by flooding that ground in from the
 * edges (the dog has a dark outline all round, so the flood stops at it), which gives a transparent
 * dog for the logo and favicon and lets every square icon put it back on the same beige.
 */
import sharp from 'sharp';

const here = (path: string) => new URL(path, import.meta.url).pathname;
const SOURCE = here('./dog.png');
const STATIC = here('../static/');
const ASSETS = here('../src/lib/assets/');
const IOS = here('../../mobile/App_Resources/iOS/Assets.xcassets/AppIcon.appiconset/');
const ANDROID = here('../../mobile/App_Resources/Android/src/main/res/');

/** The drawing's ground, which every opaque icon uses as its background. */
export const GROUND = { r: 234, g: 224, b: 214 };
/** How far (summed over channels) a pixel may be from the ground and still be ground. */
const TOLERANCE = 24;

async function cutOut(): Promise<sharp.Sharp> {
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
    // Half-transparent along the edge, so the beige fringe of the outline does not show on dark backgrounds.
    const edge = (x > 0 && outside[i - 1]) || (x < w - 1 && outside[i + 1]) || (y > 0 && outside[i - w]) || (y < h - 1 && outside[i + w]);
    rgba[i * 4 + 3] = edge ? 128 : 255;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  return sharp(rgba, { raw: { width: w, height: h, channels: 4 } }).extract({ left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1 });
}

const dog = await sharp(await (await cutOut()).png().toBuffer());
const dogPng = await dog.toBuffer();
const meta = await sharp(dogPng).metadata();
const aspect = meta.width! / meta.height!;

/** The dog `fraction` of `size` tall, centred in a square of `size`, over `background` (transparent if none). */
async function square(size: number, fraction: number, background?: typeof GROUND): Promise<sharp.Sharp> {
  const height = Math.round(size * fraction);
  const width = Math.round(height * aspect);
  const fitted = await sharp(dogPng).resize(width, height, { kernel: 'lanczos3' }).toBuffer();
  const canvas = sharp({ create: { width: size, height: size, channels: 4, background: background ? { ...background, alpha: 1 } : { r: 0, g: 0, b: 0, alpha: 0 } } });
  const out = canvas.composite([{ input: fitted, left: Math.round((size - width) / 2), top: Math.round((size - height) / 2) }]).png();
  // Re-read so callers can chain `flatten` and the like onto the finished square.
  return sharp(await out.toBuffer());
}

/**
 * The notification badge: Android draws only its alpha, in one colour. A solid silhouette of the
 * head with the eyes, nose, mouth and collar left out still reads as a dog at 24 dp.
 */
async function badge(size: number): Promise<Buffer> {
  const { data, info } = await (await square(size, 0.94)).raw().toBuffer({ resolveWithObject: true });
  for (let i = 0; i < info.width * info.height; i++) {
    const [r, g, b, a] = [data[i * 4]!, data[i * 4 + 1]!, data[i * 4 + 2]!, data[i * 4 + 3]!];
    const light = 0.299 * r + 0.587 * g + 0.114 * b;
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = 255;
    data[i * 4 + 3] = light < 110 ? 0 : a;
  }
  return sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
}

const write = async (image: sharp.Sharp | Buffer, path: string) => {
  await (Buffer.isBuffer(image) ? sharp(image) : image).toFile(path);
  console.log('wrote', path.replace(here('../../../'), ''));
};

// ----- Web --------------------------------------------------------------------------------------

// Install icons are opaque and full-bleed: platforms round the corners themselves.
await write(await square(512, 0.84, GROUND), `${STATIC}icon-512.png`);
await write(await square(192, 0.84, GROUND), `${STATIC}icon-192.png`);
await write(await square(180, 0.8, GROUND), `${STATIC}apple-touch-icon.png`);
// A maskable icon may be cut to a circle 80% wide, so the dog stays inside it, ear tips included.
await write(await square(512, 0.58, GROUND), `${STATIC}icon-maskable-512.png`);
await write(await square(192, 0.58, GROUND), `${STATIC}icon-maskable-192.png`);
// The tab icon is the dog alone, which reads on light and dark browser chrome.
await write(await square(32, 1), `${STATIC}favicon-32.png`);
await write(await square(48, 1), `${STATIC}favicon-48.png`);
await write(await badge(96), `${STATIC}badge-96.png`);
// The logo in the app's header, at up to 3x its largest size (48 px).
await write((await square(160, 1)).webp({ quality: 90, alphaQuality: 100 }), `${ASSETS}logo.webp`);

// ----- Phone apps -------------------------------------------------------------------------------

// iOS refuses an app icon with an alpha channel.
for (const [name, px] of [
  ['icon-20', 20], ['icon-20@2x', 40], ['icon-20@3x', 60], ['icon-29', 29], ['icon-29@2x', 58], ['icon-29@3x', 87],
  ['icon-40', 40], ['icon-40@2x', 80], ['icon-40@3x', 120], ['icon-60@2x', 120], ['icon-60@3x', 180],
  ['icon-76', 76], ['icon-76@2x', 152], ['icon-83.5@2x', 167], ['icon-1024', 1024],
] as const) {
  await write((await square(px, 0.8, GROUND)).flatten({ background: GROUND }).removeAlpha(), `${IOS}${name}.png`);
}

// Android: a square icon for launchers before 8.0, and the adaptive icon's foreground layer, 108 dp
// of which a mask keeps the middle 66 dp or so; its background is `ic_launcher_background`.
for (const [density, scale] of [['mdpi', 1], ['hdpi', 1.5], ['xhdpi', 2], ['xxhdpi', 3], ['xxxhdpi', 4]] as const) {
  await write(await square(48 * scale, 0.82, GROUND), `${ANDROID}mipmap-${density}/ic_launcher.png`);
  await write(await square(108 * scale, 0.52), `${ANDROID}drawable-${density}/ic_launcher_foreground.png`);
}
