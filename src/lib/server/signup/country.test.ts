/** The packed country list: what the script writes is what the lookup reads, gaps and all. */

import { expect, test } from 'bun:test';
import { packCountries } from '../../../../scripts/ip-countries.ts';
import { loadCountries, readCountries } from './country.ts';

test('an address is in the country of the range it falls in, and in none where the list has a gap', () => {
	const list = readCountries(
		packCountries(
			[
				'1.0.0.0,1.0.0.255,AU',
				'1.0.1.0,1.0.1.255,US',
				'1.0.3.0,1.0.3.255,US',
				'2001:db8:1::,2001:db8:1:ffff:ffff:ffff:ffff:ffff,US',
				// Two countries in one /48: the first has it.
				'2001:db8:2::,2001:db8:2:7fff:ffff:ffff:ffff:ffff,IN',
				'2001:db8:2:8000::,2001:db8:2:ffff:ffff:ffff:ffff:ffff,US'
			].join('\n'),
			'2026-12'
		)
	);
	expect(list.month).toBe('2026-12');
	const where = {
		'0.255.255.255': null,
		'1.0.0.0': 'AU',
		'1.0.0.255': 'AU',
		'1.0.1.0': 'US',
		'1.0.2.9': null,
		'1.0.3.255': 'US',
		'1.0.4.0': null,
		'255.255.255.255': null,
		'::ffff:1.0.0.7': 'AU',
		'2001:db8:0:ffff::1': null,
		'2001:db8:1:2::3': 'US',
		'2001:db8:2:9000::': 'IN',
		'2001:db8:3::': null,
		'1.0.0': null,
		'not an address': null
	};
	expect(Object.fromEntries(Object.keys(where).map((a) => [a, list.of(a)]))).toEqual(where);
	expect(list.of(null)).toBeNull();
});

test('the list in the repository knows American and British addresses, and nobody on a private one', () => {
	const list = loadCountries();
	expect(['8.8.8.8', '2601:240::1', '212.58.244.1', '10.0.0.1', '127.0.0.1', '::1'].map(list.of)).toEqual(['US', 'US', 'GB', null, null, null]);
});
