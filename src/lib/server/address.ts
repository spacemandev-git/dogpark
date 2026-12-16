/** What a visitor's address is counted under, wherever the app limits how much one address may do. */

const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/**
 * What an address is counted under: an IPv4 address as it is, an IPv6 address as its /64 (one
 * subscriber's), an IPv4 address written as IPv6 (`::ffff:a.b.c.d`) as that IPv4 address. Null
 * for none. Text that is neither is counted as itself, so it is still capped.
 */
export function addressKey(address: string | null | undefined): string | null {
	if (!address) return null;
	let a = address.trim().toLowerCase();
	if (a.startsWith('[') && a.endsWith(']')) a = a.slice(1, -1);
	const zone = a.indexOf('%');
	if (zone >= 0) a = a.slice(0, zone);
	if (a === '') return null;
	const mapped = /^(?:0{0,4}:){0,5}:?ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a);
	if (mapped) return mapped[1]!;
	if (IPV4_RE.test(a)) return a;
	const prefix = ipv6Prefix(a);
	return prefix ?? a;
}

/** The first four groups of an IPv6 address, written short, or null if `a` is not one. */
function ipv6Prefix(a: string): string | null {
	if (!a.includes(':') || !/^[0-9a-f:.]+$/.test(a)) return null;
	const halves = a.split('::');
	if (halves.length > 2) return null;
	const groupsOf = (text: string): string[] | null => {
		if (text === '') return [];
		const groups = text.split(':');
		const last = groups.at(-1)!;
		// A trailing dotted IPv4 part stands for the last two groups.
		if (IPV4_RE.test(last)) {
			const [b0, b1, b2, b3] = last.split('.').map(Number) as [number, number, number, number];
			groups.splice(-1, 1, ((b0 << 8) | b1).toString(16), ((b2 << 8) | b3).toString(16));
		}
		return groups.every((g) => /^[0-9a-f]{1,4}$/.test(g)) ? groups : null;
	};
	const head = groupsOf(halves[0]!);
	const tail = halves.length === 2 ? groupsOf(halves[1]!) : [];
	if (!head || !tail) return null;
	let groups: string[];
	if (halves.length === 2) {
		if (head.length + tail.length > 7) return null;
		groups = [...head, ...Array<string>(8 - head.length - tail.length).fill('0'), ...tail];
	} else {
		if (head.length !== 8) return null;
		groups = head;
	}
	return `${groups
		.slice(0, 4)
		.map((g) => parseInt(g, 16).toString(16))
		.join(':')}::/64`;
}
