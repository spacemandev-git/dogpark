/**
 * Dates on the admin pages: UTC in a fixed format, so the server's and the browser's rendering
 * agree and two admins in different places read the same time.
 */

function toDate(value: Date | string | null | undefined): Date | null {
	if (!value) return null;
	const date = value instanceof Date ? value : new Date(value);
	return Number.isNaN(date.getTime()) ? null : date;
}

/** `2026-12-10 14:03 UTC` */
export function fmtDateTime(value: Date | string | null | undefined): string {
	const date = toDate(value);
	return date ? `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC` : '—';
}
