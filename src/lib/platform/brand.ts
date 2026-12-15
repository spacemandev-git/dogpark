/** A community's mark when it has no icon of its own: its initials on its colour. */

export function initials(name: string): string {
	const words = name.trim().split(/\s+/).filter(Boolean);
	const letters = words.length > 1 ? [words[0]!, words[1]!].map((w) => [...w][0]) : [...(words[0] ?? '?')].slice(0, 1);
	return letters.join('').toUpperCase();
}

/** Dark or light text for a `#rrggbb` background, whichever contrasts more. */
export function inkOn(hex: string): string {
	const n = /^#[0-9a-f]{6}$/i.test(hex) ? parseInt(hex.slice(1), 16) : 0xcccccc;
	const lin = (c: number) => {
		const v = c / 255;
		return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
	};
	const l = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
	// Against #2b2733 (L about 0.02) and white (L 1).
	return (l + 0.05) / 0.07 >= 1.05 / (l + 0.05) ? '#2b2733' : '#ffffff';
}
