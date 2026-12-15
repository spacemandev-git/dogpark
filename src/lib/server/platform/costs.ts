/**
 * What running Dog Park costs, estimated from our own counts: the one price table, and the
 * arithmetic the owner's dashboard (/admin) uses. Fly's invoice is what is actually charged.
 * docs/deploy.md ("What it costs") points here rather than keeping a second copy.
 *
 * A self-hosted install never shows these: the prices are ours, not theirs.
 */

/** Fly's list prices, per month unless named otherwise. */
export const PRICES = {
	checked: '2026-12-15',
	/** The machines and volumes every month costs, whatever the usage. */
	hosting: [
		{ name: 'dogpark-web, shared-cpu-2x 2 GB', usd: 13.39 },
		{ name: 'dogpark-db, shared-cpu-1x 1 GB + 5 GB volume', usd: 7.45 },
		{ name: 'dogpark-pds, shared-cpu-1x 1 GB + 5 GB volume', usd: 7.45 },
		{ name: 'dogpark-groups, shared-cpu-1x 512 MB + 5 GB volume', usd: 4.44 }
	],
	/** `*.dogpark.space`, `*.pack.dogpark.space`, `*.groups.dogpark.space`. */
	platformWildcards: 3,
	wildcardUsd: 1,
	/** Single-hostname certificates: the organisation's first ten are free. */
	freeHostnames: 10,
	/** dogpark.space, www, pds, groups. */
	platformHostnames: 4,
	hostnameUsd: 0.1,
	/** Tigris, per GB-month, from the average of the daily counts. */
	storageUsdPerGbMonth: 0.02,
	/** Fly's outbound traffic in North America, per GB. Every media view streams through our server. */
	sentUsdPerGb: 0.02
} as const;

/** Bytes in a billed GB. Fly and Tigris bill decimal gigabytes. */
export const GB = 1e9;

/** What the estimate leaves out, for the page to say. */
export const NOT_COUNTED = ['page and API traffic (only media is counted)', 'backups and snapshots', 'database growth past its volume'];

export const HOSTING_USD = round(PRICES.hosting.reduce((sum, item) => sum + item.usd, 0));
export const PLATFORM_DOMAINS_USD = PRICES.platformWildcards * PRICES.wildcardUsd;

export interface CostSplit {
	hosting: number;
	domains: number;
	storage: number;
	traffic: number;
	total: number;
}

/** Cents are as fine as an estimate needs. */
function round(usd: number): number {
	return Math.round(usd * 100) / 100;
}

export function split(parts: Omit<CostSplit, 'total'>): CostSplit {
	const hosting = round(parts.hosting);
	const domains = round(parts.domains);
	const storage = round(parts.storage);
	const traffic = round(parts.traffic);
	return { hosting, domains, storage, traffic, total: round(hosting + domains + storage + traffic) };
}

/**
 * Storage for a month: the sum over its days of the bytes stored that day, over the month's days.
 * A month half over with no files for the first half costs half, and a day with no count costs
 * nothing (a missed count under-states rather than guesses).
 */
export function storageUsd(byteDays: number, daysInMonth: number): number {
	return (byteDays / daysInMonth / GB) * PRICES.storageUsdPerGbMonth;
}

export function trafficUsd(bytes: number): number {
	return (bytes / GB) * PRICES.sentUsdPerGb;
}

/** Certificates and wildcards are charged for the month they are on the app, not by the day. */
export function domainsUsd(paidHostnames: number, wildcards: number): number {
	return paidHostnames * PRICES.hostnameUsd + wildcards * PRICES.wildcardUsd;
}

/**
 * How many of each community's certificate hostnames fall within the organisation's free ones.
 * The platform's own come first; the rest are free first come, first served by when the
 * certificate was asked for, so a community keeps its free one for as long as it keeps the domain,
 * and the one that tipped the count over the free ones is the one that pays.
 */
export function freeHostnames(hostnames: readonly { communityId: string; host: string; since: number }[]): Map<string, number> {
	let left = Math.max(0, PRICES.freeHostnames - PRICES.platformHostnames);
	const out = new Map<string, number>();
	const ordered = [...hostnames].sort((a, b) => a.since - b.since || (a.host < b.host ? -1 : a.host > b.host ? 1 : 0));
	for (const h of ordered) {
		if (left === 0) break;
		left -= 1;
		out.set(h.communityId, (out.get(h.communityId) ?? 0) + 1);
	}
	return out;
}

/** One month's counts, added up across every community and the lines that belong to none. */
export interface MonthUsage {
	/** `YYYY-MM`. */
	month: string;
	daysInMonth: number;
	/** Days with a platform count in this month: the share of the month we were running and counting. */
	daysCounted: number;
	storageByteDays: number;
	sentBytes: number;
	/** Hostnames past the free ones, each community's most in the month, added up. */
	paidHostnames: number;
	/** Communities' wildcards, each community's most in the month, added up. */
	wildcards: number;
}

/**
 * A whole past month, or the current one so far. Hosting is shared and counted by the days we ran
 * (a month we started half way through costs half); the platform's own wildcards are charged whole.
 */
export function monthCost(m: MonthUsage, options: { elapsedDays?: number } = {}): CostSplit {
	const ran = options.elapsedDays ?? m.daysCounted;
	return split({
		hosting: (HOSTING_USD * Math.min(ran, m.daysInMonth)) / m.daysInMonth,
		domains: m.daysCounted > 0 ? PLATFORM_DOMAINS_USD + domainsUsd(m.paidHostnames, m.wildcards) : 0,
		storage: storageUsd(m.storageByteDays, m.daysInMonth),
		traffic: trafficUsd(m.sentBytes)
	});
}

/** Fewer days than this and a projection is a guess, and the page says so. */
export const SOLID_AFTER_DAYS = 7;

export interface Projection {
	cost: CostSplit;
	/** False in the first days of a month, or of the counts: shown as a rough guess, not a figure. */
	solid: boolean;
	/** Days the projection is drawn from. */
	basisDays: number;
}

/**
 * The whole current month, from the part so far: hosting and domains for the full month, storage
 * at the average so far, traffic at the daily rate so far. `elapsedDays` is how much of the month
 * has passed since the later of its start and the first count, in fractional days.
 */
export function projectMonth(m: MonthUsage, elapsedDays: number): Projection {
	const basis = Math.max(elapsedDays, 0);
	const averageBytes = m.daysCounted > 0 ? m.storageByteDays / m.daysCounted : 0;
	const cost = split({
		hosting: HOSTING_USD,
		domains: PLATFORM_DOMAINS_USD + domainsUsd(m.paidHostnames, m.wildcards),
		storage: storageUsd(averageBytes * m.daysInMonth, m.daysInMonth),
		traffic: basis > 0 ? trafficUsd((m.sentBytes / basis) * m.daysInMonth) : 0
	});
	return { cost, solid: basis >= SOLID_AFTER_DAYS, basisDays: basis };
}

/**
 * One community's cost this month: only what it adds (storage, traffic, its domain and wildcard).
 * Shared hosting is not spread over communities.
 */
export function communityCost(c: { storageByteDays: number; sentBytes: number; paidHostnames: number; wildcards: number }, daysInMonth: number): number {
	return round(storageUsd(c.storageByteDays, daysInMonth) + trafficUsd(c.sentBytes) + domainsUsd(c.paidHostnames, c.wildcards));
}
