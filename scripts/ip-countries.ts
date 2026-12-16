/**
 * Brings the list of which country each address is in up to date (`data/ip-countries.bin.gz`, read
 * by `src/lib/server/signup/country.ts`). Commit the file it writes; a few times a year is enough.
 *
 *   bun scripts/ip-countries.ts              this month's list
 *   bun scripts/ip-countries.ts 2026-12      that month's
 *   bun scripts/ip-countries.ts --file x.csv.gz 2026-12    one already downloaded
 *
 * The source is DB-IP's free "IP to Country Lite" (https://db-ip.com), CC BY 4.0: pages that use
 * it link to them (`/signup` and `/privacy` do).
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { COUNTRY_FILE, COUNTRY_FILE_MAGIC, readCountries } from '../src/lib/server/signup/country.ts';

/** An address as a number: IPv4 whole, IPv6 as its /48. */
function numberOf(address: string): { v6: boolean; value: number } {
	if (!address.includes(':')) return { v6: false, value: address.split('.').reduce((sum, part) => sum * 256 + Number(part), 0) };
	const [head = '', tail = ''] = address.split('::');
	const left = head ? head.split(':') : [];
	const right = tail ? tail.split(':') : [];
	const groups = address.includes('::') ? [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right] : left;
	const [a, b, c] = groups.map((group) => parseInt(group, 16)) as [number, number, number];
	return { v6: true, value: (a * 65536 + b) * 65536 + c };
}

/** The packed file for a CSV of `first address,last address,country`, ascending within IPv4 and within IPv6. */
export function packCountries(csv: string, month: string): Uint8Array {
	const codes: string[] = ['ZZ'];
	const index = new Map([['ZZ', 0]]);
	const families = { v4: [] as Array<[length: number, code: number]>, v6: [] as Array<[length: number, code: number]> };
	const next = { v4: 0, v6: 0 };
	const add = (family: 'v4' | 'v6', length: number, code: number) => {
		const last = families[family].at(-1);
		if (last?.[1] === code) last[0] += length;
		else families[family].push([length, code]);
		next[family] += length;
	};
	for (const line of csv.split('\n')) {
		if (!line) continue;
		const [first, last, country] = line.split(',');
		if (!first || !last || !/^[A-Z]{2}$/.test(country ?? '')) throw new Error(`cannot read the line "${line}"`);
		const from = numberOf(first);
		const to = numberOf(last);
		const family = from.v6 ? 'v6' : 'v4';
		if (from.value > next[family]) add(family, from.value - next[family], 0);
		// Several countries within one /48 are the first one's.
		if (to.value < next[family]) continue;
		let code = index.get(country!);
		if (code === undefined) index.set(country!, (code = codes.push(country!) - 1));
		add(family, to.value + 1 - next[family], code);
	}
	if (codes.length > 255) throw new Error('more countries than the file has room for');

	const out: number[] = [...Buffer.from(`${COUNTRY_FILE_MAGIC}${month}`), codes.length, ...Buffer.from(codes.join(''))];
	const varint = (value: number) => {
		for (; value >= 128; value = Math.floor(value / 128)) out.push((value % 128) + 128);
		out.push(value);
	};
	for (const ranges of [families.v4, families.v6]) {
		// What follows the last range is nobody's.
		ranges.push([1, 0]);
		varint(ranges.length);
		for (const [length, code] of ranges) {
			varint(length);
			out.push(code);
		}
	}
	return gzipSync(Uint8Array.from(out), { level: 9 });
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	const from = args[0] === '--file' ? args.splice(0, 2)[1] : undefined;
	const month = args[0] ?? new Date().toISOString().slice(0, 7);
	if (!/^\d{4}-\d{2}$/.test(month)) throw new Error('Give the month as 2026-12.');
	let gz: Uint8Array;
	if (from) gz = readFileSync(from);
	else {
		const res = await fetch(`https://download.db-ip.com/free/dbip-country-lite-${month}.csv.gz`);
		if (!res.ok) throw new Error(`DB-IP answered ${res.status} for ${month}. Its list for a new month appears on the first.`);
		gz = await res.bytes();
	}
	const file = packCountries(gunzipSync(gz).toString('latin1'), month);
	// Well-known addresses, so a list in a new shape is noticed here and not by people signing up.
	const list = readCountries(file);
	if (list.of('8.8.8.8') !== 'US' || list.of('2a02:c7c::1') !== 'GB' || list.of('127.0.0.1') !== null) throw new Error('The list does not know addresses it should. Nothing was written.');
	writeFileSync(COUNTRY_FILE, file);
	console.log(`${COUNTRY_FILE}: ${month}, ${(file.length / 1e6).toFixed(1)} MB`);
}
