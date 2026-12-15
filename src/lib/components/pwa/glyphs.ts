/**
 * A small stroke alphabet (A–Z, 0–9) for the initials on a community's icon when it has no picture.
 * Drawn as SVG paths, so the server needs no font: the production image has none, and text in an
 * SVG would come out as empty boxes there. Each glyph sits in a 60 × 100 box and is stroked with
 * round ends, like the app's line icons.
 */

const O = 'M30 0C12 0 4 20 4 50C4 80 12 100 30 100C48 100 56 80 56 50C56 20 48 0 30 0Z';
const P = 'M8 100V0H32C48 0 56 10 56 26C56 42 48 52 32 52H8';

export const GLYPHS: Readonly<Record<string, string>> = {
	A: 'M4 100L30 0L56 100M13 66H47',
	B: 'M8 100V0H30C46 0 52 10 52 24C52 38 44 46 30 46H8M30 46C48 46 56 56 56 72C56 90 46 100 30 100H8',
	C: 'M56 20C50 7 41 0 30 0C14 0 4 18 4 50C4 82 14 100 30 100C41 100 50 93 56 80',
	D: 'M8 0V100H24C44 100 56 82 56 50C56 18 44 0 24 0Z',
	E: 'M54 0H8V100H54M8 50H46',
	F: 'M54 0H8V100M8 50H46',
	G: 'M56 20C50 7 41 0 30 0C14 0 4 18 4 50C4 82 14 100 30 100C46 100 56 86 56 60H34',
	H: 'M6 0V100M54 0V100M6 50H54',
	I: 'M30 0V100M14 0H46M14 100H46',
	J: 'M50 0V72C50 90 42 100 28 100C16 100 8 92 6 80',
	K: 'M8 0V100M54 0L8 62M24 44L56 100',
	L: 'M8 0V100H54',
	M: 'M4 100V0L30 60L56 0V100',
	N: 'M6 100V0L54 100V0',
	O,
	P,
	Q: `${O}M36 74L58 102`,
	R: `${P}M30 52L56 100`,
	S: 'M54 16C49 5 41 0 30 0C16 0 6 8 6 24C6 56 56 42 56 74C56 92 46 100 30 100C17 100 9 94 4 82',
	T: 'M2 0H58M30 0V100',
	U: 'M6 0V66C6 88 16 100 30 100C44 100 54 88 54 66V0',
	V: 'M2 0L30 100L58 0',
	W: 'M0 0L14 100L30 40L46 100L60 0',
	X: 'M4 0L56 100M56 0L4 100',
	Y: 'M2 0L30 52L58 0M30 52V100',
	Z: 'M4 0H56L4 100H56',
	'0': O,
	'1': 'M16 18L34 0V100M16 100H52',
	'2': 'M6 22C8 8 18 0 30 0C46 0 54 10 54 26C54 46 4 70 4 100H56',
	'3': 'M6 10C12 4 20 0 30 0C44 0 52 10 52 24C52 38 42 46 26 46C44 46 56 56 56 72C56 90 44 100 28 100C18 100 10 96 4 88',
	'4': 'M44 100V0L4 70H58',
	'5': 'M52 0H10L6 46C14 40 22 38 30 38C46 38 56 50 56 68C56 88 44 100 28 100C18 100 10 96 4 88',
	'6': 'M50 6C44 2 38 0 32 0C14 0 4 22 4 56C4 86 14 100 30 100C46 100 56 88 56 70C56 52 46 40 30 40C18 40 8 48 4 60',
	'7': 'M4 0H56L22 100',
	'8': 'M30 46C16 46 8 38 8 24C8 9 17 0 30 0C43 0 52 9 52 24C52 38 44 46 30 46C14 46 4 56 4 72C4 90 15 100 30 100C45 100 56 90 56 72C56 56 46 46 30 46Z',
	'9': 'M10 94C16 98 22 100 28 100C46 100 56 78 56 44C56 14 46 0 30 0C14 0 4 12 4 30C4 48 14 60 30 60C42 60 52 52 56 40'
};

/**
 * Up to two characters the alphabet can draw, for a community's icon: the initials of its name,
 * or, for a name in a script the alphabet does not have, of its address (`slug`, always a–z, 0–9).
 */
export function drawableInitials(name: string, slug: string): string {
	const pick = (words: string[]) => {
		const usable = words.map((w) => w.toUpperCase().normalize('NFD').replace(/[^A-Z0-9]/g, '')).filter(Boolean);
		if (usable.length === 0) return '';
		if (usable.length === 1) return usable[0]![0]!;
		return usable[0]![0]! + usable[usable.length - 1]![0]!;
	};
	return pick(name.split(/\s+/)) || pick(slug.split('-')) || 'C';
}

/** The initials as SVG, centred in a square of `size`, their height `capShare` of it. */
export function initialsSvg(text: string, size: number, background: string, ink: string, capShare: number): string {
	const glyphs = [...text].filter((c) => GLYPHS[c]);
	const gap = 26;
	const width = glyphs.length * 60 + (glyphs.length - 1) * gap;
	const scale = (size * capShare) / 100;
	const x = (size - width * scale) / 2;
	const y = (size - 100 * scale) / 2;
	const paths = glyphs.map((c, i) => `<path transform="translate(${i * (60 + gap)} 0)" d="${GLYPHS[c]}"/>`).join('');
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
		`<rect width="${size}" height="${size}" fill="${background}"/>` +
		`<g transform="translate(${x} ${y}) scale(${scale})" fill="none" stroke="${ink}" stroke-width="12" stroke-linecap="round" stroke-linejoin="round">${paths}</g>` +
		`</svg>`
	);
}
