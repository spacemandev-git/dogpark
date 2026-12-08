/**
 * Content sniffing: what a file really is, from its first bytes. Uploads are trusted only as far as
 * this agrees with what the client declared, so a script renamed to `.jpg` never gets stored as one.
 */

/** Bytes to read from the start of a file before calling `sniffMime`. */
export const SNIFF_BYTES = 4100;

const ascii = (bytes: Uint8Array, start: number, end: number): string => {
  let out = '';
  for (let i = start; i < Math.min(end, bytes.length); i++) out += String.fromCharCode(bytes[i]!);
  return out;
};

const startsWith = (bytes: Uint8Array, sig: readonly number[], offset = 0): boolean =>
  sig.every((b, i) => bytes[offset + i] === b);

/**
 * The MIME type the bytes carry, or null when nothing recognisable is there (plain text has no
 * signature: see `looksLikeText`).
 */
export function sniffMime(bytes: Uint8Array): string | null {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (ascii(bytes, 0, 6) === 'GIF87a' || ascii(bytes, 0, 6) === 'GIF89a') return 'image/gif';
  if (ascii(bytes, 0, 4) === 'RIFF') {
    const form = ascii(bytes, 8, 12);
    if (form === 'WEBP') return 'image/webp';
    if (form === 'WAVE') return 'audio/wav';
    return null;
  }
  if (ascii(bytes, 4, 8) === 'ftyp') return sniffIsoBmff(bytes);
  if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) {
    // EBML: the DocType element names the flavour.
    const head = ascii(bytes, 0, 64);
    if (head.includes('webm')) return 'video/webm';
    if (head.includes('matroska')) return 'video/x-matroska';
    return null;
  }
  if (ascii(bytes, 0, 4) === 'OggS') return 'audio/ogg';
  if (ascii(bytes, 0, 3) === 'ID3') return 'audio/mpeg';
  if (bytes[0] === 0xff && bytes[1] !== undefined) {
    const b1 = bytes[1];
    // ADTS AAC: sync word 0xFFF, layer bits 00.
    if ((b1 & 0xf6) === 0xf0) return 'audio/aac';
    // MPEG audio frame sync: 11 set bits, layer bits not 00.
    if ((b1 & 0xe0) === 0xe0 && (b1 & 0x06) !== 0) return 'audio/mpeg';
  }
  if (ascii(bytes, 0, 5) === '%PDF-') return 'application/pdf';
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) return sniffZip(bytes);
  return null;
}

function sniffIsoBmff(bytes: Uint8Array): string | null {
  const boxSize = ((bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!) >>> 0;
  const end = Math.min(boxSize || 64, 64, bytes.length);
  const brands = [ascii(bytes, 8, 12)];
  for (let i = 16; i + 4 <= end; i += 4) brands.push(ascii(bytes, i, i + 4));
  const has = (...names: string[]) => brands.some((b) => names.includes(b));
  const major = brands[0]!;
  // The major brand decides first: an iPhone HEIC lists `mif1` and `heic`, a phone MP4 may list `isom`.
  if (['avif', 'avis'].includes(major)) return 'image/avif';
  if (['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1'].includes(major)) {
    return has('avif', 'avis') && !has('heic', 'heix') ? 'image/avif' : 'image/heic';
  }
  if (major === 'qt  ') return 'video/quicktime';
  if (['M4A ', 'M4B ', 'M4P '].includes(major)) return 'audio/mp4';
  if (major.startsWith('3gp') || major.startsWith('3g2')) return 'video/3gpp';
  if (has('isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'avc1', 'dash', 'M4V ', 'MSNV', 'NDAS', 'mmp4')) {
    return 'video/mp4';
  }
  if (has('qt  ')) return 'video/quicktime';
  return null;
}

function sniffZip(bytes: Uint8Array): string {
  // OOXML files are zips whose first entries name their part tree.
  const head = ascii(bytes, 0, bytes.length);
  if (head.includes('word/')) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (head.includes('xl/')) return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  if (head.includes('ppt/')) return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  return 'application/zip';
}

/** Valid UTF-8 with no NUL bytes and no markup at the start. Plain text and CSV have no signature. */
export function looksLikeText(bytes: Uint8Array, complete: boolean): boolean {
  if (bytes.includes(0)) return false;
  // A cut in the middle of a multi-byte character at the end of the sample is fine.
  let sample = bytes;
  if (!complete) {
    let cut = sample.length;
    for (let i = sample.length - 1; i >= Math.max(0, sample.length - 4); i--) {
      const b = sample[i]!;
      if ((b & 0xc0) === 0x80) continue;
      if (b >= 0xc0) cut = i;
      break;
    }
    sample = sample.subarray(0, cut);
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(sample);
    return !/^\s*<(?:!doctype|html|svg|script|\?xml)/i.test(text);
  } catch {
    return false;
  }
}

/** Groups of types that are the same thing under different names, so a mislabel inside one is harmless. */
const FAMILIES: readonly (readonly string[])[] = [
  ['image/jpeg', 'image/jpg', 'image/pjpeg'],
  ['image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence'],
  ['video/mp4', 'video/quicktime', 'video/3gpp', 'video/x-m4v', 'audio/mp4', 'audio/x-m4a', 'audio/m4a'],
  ['video/webm', 'audio/webm', 'video/x-matroska'],
  ['audio/mpeg', 'audio/mp3'],
  ['audio/wav', 'audio/x-wav', 'audio/wave'],
  ['audio/ogg', 'application/ogg', 'video/ogg'],
  ['audio/aac', 'audio/x-aac'],
  [
    'application/zip',
    'application/x-zip-compressed',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ],
  ['text/plain', 'text/csv'],
];

export const baseMime = (mime: string): string => mime.split(';')[0]!.trim().toLowerCase();

/** Clients that do not know a type send one of these. It declares nothing, so the sniffed type stands. */
export const isUndeclared = (mime: string): boolean => {
  const base = baseMime(mime);
  return base === '' || base === 'application/octet-stream' || base === 'binary/octet-stream';
};

export function sameFamily(declared: string, actual: string): boolean {
  const a = baseMime(declared);
  const b = baseMime(actual);
  if (a === b) return true;
  return FAMILIES.some((family) => family.includes(a) && family.includes(b));
}
