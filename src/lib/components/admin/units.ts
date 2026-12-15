/**
 * Numbers on the owner's dashboard: money, bytes and counts, in one style so two pages agree.
 * Bytes are decimal (1 GB = 10^9 bytes), the unit Fly and Tigris bill in.
 */

export function fmtUsd(usd: number): string {
	return usd.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function fmtCount(n: number): string {
	return n.toLocaleString('en-US');
}

export function fmtBytes(bytes: number): string {
	if (bytes < 1e3) return `${Math.round(bytes)} B`;
	const units: [number, string][] = [
		[1e12, 'TB'],
		[1e9, 'GB'],
		[1e6, 'MB'],
		[1e3, 'KB']
	];
	for (const [size, unit] of units) {
		if (bytes >= size) {
			const v = bytes / size;
			return `${v.toLocaleString('en-US', { maximumFractionDigits: v < 10 ? 1 : 0 })} ${unit}`;
		}
	}
	return `${bytes} B`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `2026-12` -> `Dec 2026`; `short` gives `Dec` (and the year in January). */
export function fmtMonth(month: string, short = false): string {
	const [y, m] = month.split('-').map(Number) as [number, number];
	const name = MONTHS[m - 1] ?? month;
	if (!short) return `${name} ${y}`;
	return m === 1 ? `${name} ’${String(y).slice(2)}` : name;
}

/** `2026-12-14` -> `14 Dec 2026` */
export function fmtDay(day: string | null): string {
	if (!day) return '—';
	const [y, m, d] = day.split('-').map(Number) as [number, number, number];
	return `${d} ${MONTHS[m - 1] ?? ''} ${y}`;
}
