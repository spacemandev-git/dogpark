/**
 * Which country an address is in, from a list kept on this server (`data/ip-countries.bin.gz`,
 * made by `scripts/ip-countries.ts` from DB-IP's), so no visitor's address is sent to anyone to
 * ask. It is right about the country nearly always and never certain: a VPN shows its exit's.
 *
 * The file, gzipped: `DPC1`, the month it is of (`2026-12`), how many country codes (1 byte) and
 * the codes (2 letters each), then IPv4 and IPv6. Each of those is how many ranges (a varint), and
 * for each range its length (a varint) and its country (1 byte). Ranges follow one another from
 * address 0. IPv6 is counted in /48s, one site's share, whose numbers a double holds exactly.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { addressKey } from '../address.ts';

/** In the repository and, through the Dockerfile, in the image: both run from the directory above it. */
export const COUNTRY_FILE = resolve('data/ip-countries.bin.gz');
export const COUNTRY_FILE_MAGIC = 'DPC1';

export interface Countries {
	/** The month the list is of, as `2026-12`. */
	month: string;
	/** Two letters (ISO 3166), or null when the list does not say or `address` is not one. */
	of(address: string | null): string | null;
}

/** The list's code for addresses nobody is given, and for gaps. */
const NOBODY = 'ZZ';

export function readCountries(file: Uint8Array): Countries {
	const bytes = gunzipSync(file);
	let at = 0;
	const text = (length: number) => bytes.toString('latin1', at, (at += length));
	const varint = () => {
		let value = 0;
		for (let scale = 1; ; scale *= 128) {
			const byte = bytes[at++];
			if (byte === undefined) throw new Error('the country list is cut short');
			value += (byte & 127) * scale;
			if (byte < 128) return value;
		}
	};
	if (text(4) !== COUNTRY_FILE_MAGIC) throw new Error('not a country list');
	const month = text(7);
	const codes = Array.from({ length: bytes[at++]! }, () => text(2));

	const ranges = () => {
		const count = varint();
		const starts = new Float64Array(count);
		const country = new Uint8Array(count);
		let start = 0;
		for (let i = 0; i < count; i++) {
			starts[i] = start;
			start += varint();
			country[i] = bytes[at++]!;
		}
		return { starts, country };
	};
	const v4 = ranges();
	const v6 = ranges();

	const find = ({ starts, country }: typeof v4, value: number) => {
		let low = 0;
		let high = starts.length - 1;
		while (low < high) {
			const middle = (low + high + 1) >>> 1;
			if (starts[middle]! <= value) low = middle;
			else high = middle - 1;
		}
		const code = codes[country[low]!];
		return !code || code === NOBODY ? null : code;
	};

	return {
		month,
		of(address) {
			const key = addressKey(address);
			if (!key) return null;
			if (key.endsWith('::/64')) {
				const [a, b, c] = key.split(':').map((group) => parseInt(group, 16)) as [number, number, number];
				return find(v6, (a * 65536 + b) * 65536 + c);
			}
			const parts = key.split('.').map(Number);
			if (parts.length !== 4 || parts.some((p) => !(p >= 0 && p <= 255))) return null;
			return find(v4, parts.reduce((sum, part) => sum * 256 + part, 0));
		}
	};
}

export const loadCountries = (path = COUNTRY_FILE): Countries => readCountries(readFileSync(path));
