/**
 * What the owner's dashboard (/admin) and one community's report read: usage from the daily
 * counts (`stats.ts`), priced by `costs.ts`, plus recent activity and what needs a look.
 *
 * A fixed number of queries whatever the number of communities; none runs per community. Counts
 * only: no post or message text, no list of who did what, no emails. A group is named only when
 * anyone can find it (listed); otherwise it is "a private group". A self-hosted install gets no
 * money at all (`money: null`, `cost: null`): the prices are ours, not theirs.
 */

import type { Limits } from '@dogpark/communities';
import type postgres from 'postgres';
import {
	communityCost,
	domainsUsd,
	HOSTING_USD,
	monthCost,
	NOT_COUNTED,
	PLATFORM_DOMAINS_USD,
	PRICES,
	projectMonth,
	split,
	storageUsd,
	trafficUsd,
	type CostSplit,
	type MonthUsage,
	type Projection
} from './costs.ts';
import { dayOf } from './stats.ts';

const DAY_MS = 86_400_000;
const WARN = 0.8;
export const PAGE_SIZE = 50;

/** What the loader needs of each live community; the app passes `communities().all()` and its limits. */
export interface DashboardCommunity {
	id: string;
	name: string;
	slug: string;
	status: 'provisioning' | 'active' | 'suspended';
	primaryHost: string;
	hosts: readonly string[];
	createdAt: number;
	limits: Pick<Limits, 'members' | 'groups' | 'storageBytes'>;
}

export const SORTS = ['cost', 'name', 'status', 'launched', 'members', 'new', 'active', 'groups', 'posts', 'messages', 'events', 'storage', 'sent', 'last'] as const;
export type SortKey = (typeof SORTS)[number];

export interface CommunityLine {
	id: string;
	name: string;
	host: string;
	status: DashboardCommunity['status'];
	launched: number;
	members: number;
	newAccounts: number;
	active: number;
	groups: number;
	/** Posts and comments, 30 days. */
	posts: number;
	messages: number;
	events: number;
	storageBytes: number;
	storageLimit: number | null;
	/** Media sent this month. */
	sentBytes: number;
	/** Its own estimated cost this month so far; null when self-hosted. */
	cost: number | null;
	/** The last day anyone was seen or anything was made, `YYYY-MM-DD`. */
	lastActive: string | null;
}

/** Usage and cost of what is not a live community, so the table's lines add up to the total. */
export interface OtherLine {
	key: 'chats' | 'other' | 'deleted' | 'hosting' | 'domains';
	label: string;
	storageBytes: number;
	sentBytes: number;
	cost: number | null;
}

export interface Month {
	month: string;
	/** Days of the month we counted. */
	days: number;
	daysInMonth: number;
	storageBytes: number;
	sentBytes: number;
	cost: CostSplit | null;
}

export interface Activity {
	at: number;
	text: string;
	href: string | null;
}

export interface Attention {
	text: string;
	href: string;
	level: 'warn' | 'danger';
}

export interface Dashboard {
	asOf: number;
	/** The first day counted, or null before the first count. */
	countedSince: string | null;
	money: {
		soFar: CostSplit;
		projection: Projection;
		pricesChecked: string;
		notCounted: readonly string[];
	} | null;
	totals: {
		communities: { open: number; making: number; suspended: number };
		accounts: number;
		newAccounts30: number;
		active30: number;
		storageBytes: number;
		sentBytesMonth: number;
	};
	months: Month[];
	table: { rows: CommunityLine[]; total: number; page: number; pages: number; sort: SortKey; dir: 'asc' | 'desc'; q: string };
	others: OtherLine[];
	activity: Activity[];
	attention: Attention[];
}

function monthKey(day: string): string {
	return day.slice(0, 7);
}

function daysIn(month: string): number {
	const [y, m] = month.split('-').map(Number) as [number, number];
	return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** The `YYYY-MM` keys of the last `n` months, oldest first, ending with `now`'s. */
export function lastMonths(now: number, n: number): string[] {
	const d = new Date(now);
	const out: string[] = [];
	for (let i = n - 1; i >= 0; i--) {
		const at = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1));
		out.push(at.toISOString().slice(0, 7));
	}
	return out;
}

function addDays(day: string, n: number): string {
	return dayOf(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS);
}

const STATUS_ORDER = { active: 0, provisioning: 1, suspended: 2 } as const;

function compare(a: CommunityLine, b: CommunityLine, key: SortKey): number {
	switch (key) {
		case 'name':
			return a.name.localeCompare(b.name, 'en');
		case 'status':
			return STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
		case 'launched':
			return a.launched - b.launched;
		case 'members':
			return a.members - b.members;
		case 'new':
			return a.newAccounts - b.newAccounts;
		case 'active':
			return a.active - b.active;
		case 'groups':
			return a.groups - b.groups;
		case 'posts':
			return a.posts - b.posts;
		case 'messages':
			return a.messages - b.messages;
		case 'events':
			return a.events - b.events;
		case 'storage':
			return a.storageBytes - b.storageBytes;
		case 'sent':
			return a.sentBytes - b.sentBytes;
		case 'cost':
			return (a.cost ?? 0) - (b.cost ?? 0) || a.storageBytes + a.sentBytes - (b.storageBytes + b.sentBytes);
		case 'last':
			return (a.lastActive ?? '').localeCompare(b.lastActive ?? '');
	}
}

/** The table's query string, checked: anything unknown falls back to the default. */
export function tableQuery(params: URLSearchParams, selfHosted: boolean): { sort: SortKey; dir: 'asc' | 'desc'; q: string; page: number } {
	const sortParam = params.get('sort') ?? '';
	const fallback: SortKey = selfHosted ? 'storage' : 'cost';
	let sort = (SORTS as readonly string[]).includes(sortParam) ? (sortParam as SortKey) : fallback;
	if (selfHosted && sort === 'cost') sort = 'storage';
	const textual = sort === 'name' || sort === 'status';
	const dirParam = params.get('dir');
	const dir = dirParam === 'asc' || dirParam === 'desc' ? dirParam : textual ? 'asc' : 'desc';
	const q = (params.get('q') ?? '').trim().slice(0, 100);
	const page = Math.max(1, Math.min(Number.parseInt(params.get('page') ?? '1', 10) || 1, 1000));
	return { sort, dir, q, page };
}

interface StatsRow {
	communityId: string;
	newAccounts: number;
	posts: number;
	messages: number;
	events: number;
	sentMonth: number;
	byteDaysMonth: number;
	paidMonth: number;
	wildcardsMonth: number;
	members: number | null;
	groups: number | null;
	storageBytes: number | null;
	active30: number | null;
	lastActive: string | null;
}

interface PlatformMonthRow {
	month: string;
	days: number;
	chatByteDays: number;
	chatSent: number;
	otherByteDays: number;
	otherSent: number;
}

interface CommunityMonthRow {
	month: string;
	byteDays: number;
	sent: number;
	paid: number;
	wildcards: number;
}

/**
 * Per community: the latest snapshot, what happened in the last 30 days, and this month's usage
 * for its cost, from one pass over the stats rows since the earlier of 30 days ago and the month's start.
 */
function statsSince(db: postgres.Sql, from: string, since30: string, monthStart: string) {
	return db<StatsRow[]>`
		SELECT community_id,
		       coalesce(sum(new_accounts) FILTER (WHERE day > ${since30}::date), 0)::int AS new_accounts,
		       coalesce(sum(posts + comments) FILTER (WHERE day > ${since30}::date), 0)::int AS posts,
		       coalesce(sum(messages) FILTER (WHERE day > ${since30}::date), 0)::int AS messages,
		       coalesce(sum(events) FILTER (WHERE day > ${since30}::date), 0)::int AS events,
		       coalesce(sum(sent_bytes) FILTER (WHERE day >= ${monthStart}::date), 0)::float8 AS sent_month,
		       coalesce(sum(storage_bytes) FILTER (WHERE day >= ${monthStart}::date), 0)::float8 AS byte_days_month,
		       coalesce(max(hostnames - free_hostnames) FILTER (WHERE day >= ${monthStart}::date), 0)::int AS paid_month,
		       coalesce(max(wildcards) FILTER (WHERE day >= ${monthStart}::date), 0)::int AS wildcards_month,
		       (array_agg(members ORDER BY day DESC) FILTER (WHERE status NOT IN ('', 'deleted')))[1] AS members,
		       (array_agg(groups ORDER BY day DESC) FILTER (WHERE status NOT IN ('', 'deleted')))[1] AS groups,
		       (array_agg(storage_bytes ORDER BY day DESC) FILTER (WHERE status NOT IN ('', 'deleted')))[1] AS storage_bytes,
		       (array_agg(active_30d ORDER BY day DESC) FILTER (WHERE status NOT IN ('', 'deleted')))[1] AS active30,
		       to_char(max(day) FILTER (WHERE active_day > 0 OR posts + comments + messages + events + groups_made > 0 OR sent_bytes > 0), 'YYYY-MM-DD') AS last_active
		  FROM community_stats
		 WHERE day >= ${from}::date
		 GROUP BY community_id
	`;
}

/** Twelve months of every community's usage added up, each community's certificates at their most in the month. */
function communityMonths(db: postgres.Sql, from: string, communityId: string | null) {
	return db<CommunityMonthRow[]>`
		SELECT to_char(m, 'YYYY-MM') AS month, sum(byte_days)::float8 AS byte_days, sum(sent)::float8 AS sent,
		       sum(paid)::int AS paid, sum(wildcards)::int AS wildcards
		  FROM (
		        SELECT date_trunc('month', day) AS m, community_id, sum(storage_bytes) AS byte_days, sum(sent_bytes) AS sent,
		               max(hostnames - free_hostnames) AS paid, max(wildcards) AS wildcards
		          FROM community_stats
		         WHERE day >= ${from}::date AND (${communityId}::uuid IS NULL OR community_id = ${communityId}::uuid)
		         GROUP BY 1, 2
		       ) per
		 GROUP BY m ORDER BY m
	`;
}

function platformMonths(db: postgres.Sql, from: string) {
	return db<PlatformMonthRow[]>`
		SELECT to_char(date_trunc('month', day), 'YYYY-MM') AS month, count(*)::int AS days,
		       sum(chat_storage_bytes)::float8 AS chat_byte_days, sum(chat_sent_bytes)::float8 AS chat_sent,
		       sum(other_storage_bytes)::float8 AS other_byte_days, sum(other_sent_bytes)::float8 AS other_sent
		  FROM platform_stats WHERE day >= ${from}::date GROUP BY 1 ORDER BY 1
	`;
}

/** How much of the current month has passed since the later of its start and the first count. */
function elapsedDays(now: number, monthStart: string, countedSince: string | null): number {
	if (!countedSince) return 0;
	const from = Math.max(Date.parse(`${monthStart}T00:00:00Z`), Date.parse(`${countedSince}T00:00:00Z`));
	return Math.max(0, (now - from) / DAY_MS);
}

const STATUS_WORD: Record<string, string> = {
	opened: 'opened',
	suspended: 'was suspended',
	restored: 'was restored',
	deleted: 'was deleted'
};

export async function loadDashboard(
	db: postgres.Sql,
	input: {
		live: readonly DashboardCommunity[];
		now?: number;
		selfHosted: boolean;
		query: { sort: SortKey; dir: 'asc' | 'desc'; q: string; page: number };
	}
): Promise<Dashboard> {
	const now = input.now ?? Date.now();
	const today = dayOf(now);
	const monthStart = `${today.slice(0, 7)}-01`;
	const since30 = addDays(today, -30);
	const months = lastMonths(now, 12);
	const firstMonth = `${months[0]}-01`;
	const from = since30 < monthStart ? since30 : monthStart;
	const byId = new Map(input.live.map((c) => [c.id, c]));
	const thirtyDaysAgo = new Date(now - 30 * DAY_MS);

	const [stats, cMonths, pMonths, [latest], [accounts], [first], transitions, groupsMade, groupsDeleted, domains, stuck] = await Promise.all([
		statsSince(db, from, since30, monthStart),
		communityMonths(db, firstMonth, null),
		platformMonths(db, firstMonth),
		db<{ active30d: number; chatStorageBytes: number; otherStorageBytes: number }[]>`
			SELECT active_30d, chat_storage_bytes, other_storage_bytes FROM platform_stats WHERE accounts > 0 ORDER BY day DESC LIMIT 1
		`,
		db<{ total: number; recent: number }[]>`
			SELECT count(*)::int AS total, count(*) FILTER (WHERE created_at >= ${thirtyDaysAgo})::int AS recent FROM accounts
		`,
		db<{ day: string | null }[]>`SELECT to_char(min(day), 'YYYY-MM-DD') AS day FROM platform_stats`,
		db<{ at: Date; kind: string; communityId: string; name: string }[]>`
			SELECT at, kind, community_id, name FROM platform_activity ORDER BY at DESC LIMIT 30
		`,
		// Named only when anyone can find the group.
		db<{ claimedAt: Date; communityId: string; name: string | null }[]>`
			SELECT cg.claimed_at, cg.community_id, CASE WHEN g.listed THEN g.name END AS name
			  FROM community_groups cg LEFT JOIN social_groups g ON g.did = cg.group_did
			 WHERE NOT cg.is_home ORDER BY cg.claimed_at DESC LIMIT 30
		`,
		// The group is gone, so whether anyone could find it is not known: never named.
		db<{ deletedAt: number; communityId: string }[]>`
			SELECT deleted_at, community_id FROM social_group_deletions ORDER BY deleted_at DESC LIMIT 30
		`,
		db<{ communityId: string; host: string; status: string; verifiedAt: Date | null; failingSince: Date | null; certStatus: string }[]>`
			SELECT community_id, host, status, verified_at, failing_since, cert_status FROM community_domains
			 WHERE verified_at IS NOT NULL OR failing_since IS NOT NULL OR status = 'failed' OR cert_status = 'failed'
		`,
		db<{ id: string; provisionError: string; createdAt: Date }[]>`
			SELECT id, provision_error, created_at FROM communities WHERE status = 'provisioning'
		`
	]);

	const countedSince = first?.day ?? null;
	const statsBy = new Map(stats.map((s) => [s.communityId, s]));
	const days = daysIn(today.slice(0, 7));
	const money = !input.selfHosted;

	// The table's lines.
	const lines: CommunityLine[] = input.live.map((c) => {
		const s = statsBy.get(c.id);
		return {
			id: c.id,
			name: c.name,
			host: c.primaryHost,
			status: c.status,
			launched: c.createdAt,
			members: s?.members ?? 0,
			newAccounts: s?.newAccounts ?? 0,
			active: s?.active30 ?? 0,
			groups: s?.groups ?? 0,
			posts: s?.posts ?? 0,
			messages: s?.messages ?? 0,
			events: s?.events ?? 0,
			storageBytes: s?.storageBytes ?? 0,
			storageLimit: c.limits.storageBytes,
			sentBytes: s?.sentMonth ?? 0,
			cost: money && s ? communityCost({ storageByteDays: s.byteDaysMonth, sentBytes: s.sentMonth, paidHostnames: s.paidMonth, wildcards: s.wildcardsMonth }, days) : money ? 0 : null,
			lastActive: s?.lastActive ?? null
		};
	});

	// Deleted communities' rows still count this month, as their own line.
	const deleted = stats.filter((s) => !byId.has(s.communityId));
	const thisMonthP = pMonths.find((m) => m.month === today.slice(0, 7));
	const elapsed = elapsedDays(now, monthStart, countedSince);
	const hostingSoFar = (HOSTING_USD * Math.min(elapsed, days)) / days;
	const others: OtherLine[] = [
		{
			key: 'deleted',
			label: 'Deleted communities',
			storageBytes: 0,
			sentBytes: deleted.reduce((n, s) => n + s.sentMonth, 0),
			cost: money
				? deleted.reduce(
						(n, s) => n + communityCost({ storageByteDays: s.byteDaysMonth, sentBytes: s.sentMonth, paidHostnames: s.paidMonth, wildcards: s.wildcardsMonth }, days),
						0
					)
				: null
		},
		{
			key: 'chats',
			label: 'Private chats',
			storageBytes: latest?.chatStorageBytes ?? 0,
			sentBytes: thisMonthP?.chatSent ?? 0,
			cost: money ? storageUsd(thisMonthP?.chatByteDays ?? 0, days) + trafficUsd(thisMonthP?.chatSent ?? 0) : null
		},
		{
			key: 'other',
			label: 'Profile pictures and groups of no community',
			storageBytes: latest?.otherStorageBytes ?? 0,
			sentBytes: thisMonthP?.otherSent ?? 0,
			cost: money ? storageUsd(thisMonthP?.otherByteDays ?? 0, days) + trafficUsd(thisMonthP?.otherSent ?? 0) : null
		},
		{ key: 'hosting', label: 'Shared hosting (machines and volumes)', storageBytes: 0, sentBytes: 0, cost: money ? hostingSoFar : null },
		{ key: 'domains', label: "Dog Park's own wildcard certificates", storageBytes: 0, sentBytes: 0, cost: money ? (thisMonthP ? PLATFORM_DOMAINS_USD : 0) : null }
	];

	// Twelve months, the platform's lines added to the communities'.
	const monthRows: Month[] = months.map((month) => {
		const c = cMonths.find((r) => r.month === month);
		const p = pMonths.find((r) => r.month === month);
		const usage: MonthUsage = {
			month,
			daysInMonth: daysIn(month),
			daysCounted: p?.days ?? 0,
			storageByteDays: (c?.byteDays ?? 0) + (p?.chatByteDays ?? 0) + (p?.otherByteDays ?? 0),
			sentBytes: (c?.sent ?? 0) + (p?.chatSent ?? 0) + (p?.otherSent ?? 0),
			paidHostnames: c?.paid ?? 0,
			wildcards: c?.wildcards ?? 0
		};
		const current = month === today.slice(0, 7);
		return {
			month,
			days: usage.daysCounted,
			daysInMonth: usage.daysInMonth,
			storageBytes: usage.daysCounted > 0 ? usage.storageByteDays / usage.daysCounted : 0,
			sentBytes: usage.sentBytes,
			cost: money ? monthCost(usage, current ? { elapsedDays: elapsed } : {}) : null
		};
	});
	const currentUsage: MonthUsage = (() => {
		const c = cMonths.find((r) => r.month === today.slice(0, 7));
		const p = thisMonthP;
		return {
			month: today.slice(0, 7),
			daysInMonth: days,
			daysCounted: p?.days ?? 0,
			storageByteDays: (c?.byteDays ?? 0) + (p?.chatByteDays ?? 0) + (p?.otherByteDays ?? 0),
			sentBytes: (c?.sent ?? 0) + (p?.chatSent ?? 0) + (p?.otherSent ?? 0),
			paidHostnames: c?.paid ?? 0,
			wildcards: c?.wildcards ?? 0
		};
	})();

	// Activity, newest first.
	const nameOf = (id: string, fallback = 'a community') => byId.get(id)?.name ?? fallback;
	const hrefOf = (id: string) => (byId.has(id) ? `/admin/communities/${id}` : null);
	const activity: Activity[] = [
		...input.live.map((c) => ({ at: c.createdAt, text: `${c.name} was made`, href: hrefOf(c.id) })),
		...transitions.map((t) => ({ at: t.at.getTime(), text: `${t.name || nameOf(t.communityId, 'A community')} ${STATUS_WORD[t.kind] ?? t.kind}`, href: hrefOf(t.communityId) })),
		...groupsMade.map((g) => ({
			at: g.claimedAt.getTime(),
			text: `${g.name ? `The group “${g.name}”` : 'A private group'} was made in ${nameOf(g.communityId)}`,
			href: hrefOf(g.communityId)
		})),
		...groupsDeleted.map((g) => ({ at: g.deletedAt, text: `A group was deleted in ${nameOf(g.communityId)}`, href: hrefOf(g.communityId) })),
		...domains.flatMap((d) => [
			...(d.verifiedAt ? [{ at: d.verifiedAt.getTime(), text: `${d.host} was verified for ${nameOf(d.communityId)}`, href: hrefOf(d.communityId) }] : []),
			...(d.failingSince ? [{ at: d.failingSince.getTime(), text: `${d.host} stopped pointing at Dog Park (${nameOf(d.communityId)})`, href: hrefOf(d.communityId) }] : [])
		])
	]
		.sort((a, b) => b.at - a.at)
		.slice(0, 30);

	// What needs a look.
	const attention: Attention[] = [];
	for (const s of stuck) {
		const c = byId.get(s.id);
		if (!c) continue;
		const age = now - s.createdAt.getTime();
		if (s.provisionError) attention.push({ level: 'danger', text: `${c.name} could not be made: ${s.provisionError}`, href: `/admin/communities/${c.id}` });
		else if (age > 60 * 60_000) attention.push({ level: 'warn', text: `${c.name} has been setting up for over an hour`, href: `/admin/communities/${c.id}` });
	}
	for (const d of domains) {
		if (d.failingSince || d.status === 'failed' || d.certStatus === 'failed') {
			attention.push({
				level: 'danger',
				text: d.certStatus === 'failed' ? `${d.host} (${nameOf(d.communityId)}): its certificate failed` : `${d.host} (${nameOf(d.communityId)}) is failing its checks`,
				href: `/admin/communities/${d.communityId}`
			});
		}
	}
	for (const line of lines) {
		const c = byId.get(line.id)!;
		const checks: [string, number, number | null][] = [
			['media storage', line.storageBytes, c.limits.storageBytes],
			['members', line.members, c.limits.members],
			['groups', line.groups, c.limits.groups]
		];
		for (const [what, used, limit] of checks) {
			if (limit !== null && limit > 0 && used >= limit * WARN) {
				attention.push({ level: used >= limit ? 'danger' : 'warn', text: `${c.name} is at ${Math.floor((used / limit) * 100)}% of its ${what} limit`, href: `/admin/communities/${c.id}` });
			}
		}
	}

	// What has failed first, then what is getting close.
	attention.sort((a, b) => (a.level === 'danger' ? 0 : 1) - (b.level === 'danger' ? 0 : 1));

	// The table: searched, sorted, one page.
	const q = input.query.q.toLowerCase();
	const found = q ? lines.filter((l) => l.name.toLowerCase().includes(q) || byId.get(l.id)!.hosts.some((h) => h.includes(q))) : lines;
	const sign = input.query.dir === 'asc' ? 1 : -1;
	found.sort((a, b) => sign * compare(a, b, input.query.sort) || a.name.localeCompare(b.name, 'en'));
	const pages = Math.max(1, Math.ceil(found.length / PAGE_SIZE));
	const page = Math.min(input.query.page, pages);

	const storageNow = lines.reduce((n, l) => n + l.storageBytes, 0);
	const soFar = money ? monthCost(currentUsage, { elapsedDays: elapsed }) : null;

	return {
		asOf: now,
		countedSince,
		money:
			money && soFar
				? {
						// The same sum as the table's lines, by kind; they agree but for rounding each line to the cent.
						soFar,
						projection: projectMonth(currentUsage, elapsed),
						pricesChecked: PRICES.checked,
						notCounted: NOT_COUNTED
					}
				: null,
		totals: {
			communities: {
				open: input.live.filter((c) => c.status === 'active').length,
				making: input.live.filter((c) => c.status === 'provisioning').length,
				suspended: input.live.filter((c) => c.status === 'suspended').length
			},
			accounts: accounts?.total ?? 0,
			newAccounts30: accounts?.recent ?? 0,
			active30: latest?.active30d ?? 0,
			storageBytes: storageNow + (latest?.chatStorageBytes ?? 0) + (latest?.otherStorageBytes ?? 0),
			sentBytesMonth: currentUsage.sentBytes
		},
		months: monthRows,
		table: { ...input.query, rows: found.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), total: found.length, page, pages },
		others,
		activity,
		attention
	};
}

export interface CommunityReportData {
	id: string;
	name: string;
	countedSince: string | null;
	figures: {
		members: number;
		groups: number;
		storageBytes: number;
		storageLimit: number | null;
		newAccounts30: number;
		active30: number;
		posts30: number;
		messages30: number;
		events30: number;
		sentMonth: number;
		hostnames: number;
		wildcards: number;
		lastActive: string | null;
	};
	/** This month so far, only what the community adds (no shared hosting); null when self-hosted. */
	cost: CostSplit | null;
	days: { day: string; active: number; newAccounts: number; posts: number; messages: number; sentBytes: number; storageBytes: number }[];
	months: Month[];
}

/** One community's figures with 30-day and 12-month trends: two queries, both on its own rows. */
export async function loadCommunityReport(
	db: postgres.Sql,
	input: { community: Pick<DashboardCommunity, 'id' | 'name' | 'limits'>; now?: number; selfHosted: boolean }
): Promise<CommunityReportData> {
	const now = input.now ?? Date.now();
	const today = dayOf(now);
	const months = lastMonths(now, 12);
	const since = addDays(today, -29);
	const id = input.community.id;
	const [rows, monthly] = await Promise.all([
		db<{ day: string; status: string; members: number; groups: number; storageBytes: number; sentBytes: number; newAccounts: number; activeDay: number; active30d: number; posts: number; comments: number; messages: number; events: number; groupsMade: number; hostnames: number; freeHostnames: number; wildcards: number }[]>`
			SELECT to_char(day, 'YYYY-MM-DD') AS day, status, members, groups, storage_bytes, sent_bytes, new_accounts, active_day, active_30d,
			       posts, comments, messages, events, groups_made, hostnames, free_hostnames, wildcards
			  FROM community_stats
			 WHERE community_id = ${id} AND day >= ${months[0] + '-01'}::date
			 ORDER BY day
		`,
		communityMonths(db, `${months[0]}-01`, id)
	]);
	const recent = rows.filter((r) => r.day >= since);
	const byDay = new Map(recent.map((r) => [r.day, r]));
	const days = Array.from({ length: 30 }, (_, i) => addDays(since, i)).map((day) => {
		const r = byDay.get(day);
		return {
			day,
			active: r?.activeDay ?? 0,
			newAccounts: r?.newAccounts ?? 0,
			posts: (r?.posts ?? 0) + (r?.comments ?? 0),
			messages: r?.messages ?? 0,
			sentBytes: r?.sentBytes ?? 0,
			storageBytes: r?.storageBytes ?? 0
		};
	});
	const snap = [...rows].reverse().find((r) => r.status !== '' && r.status !== 'deleted');
	const last = [...rows].reverse().find((r) => r.activeDay > 0 || r.posts + r.comments + r.messages + r.events + r.groupsMade > 0 || r.sentBytes > 0);
	const sum = (f: (r: (typeof rows)[number]) => number) => recent.reduce((n, r) => n + f(r), 0);
	const money = !input.selfHosted;
	const monthOf = (month: string): Month => {
		const m = monthly.find((r) => r.month === month);
		const dim = daysIn(month);
		const counted = rows.filter((r) => r.day.startsWith(month)).length;
		return {
			month,
			days: counted,
			daysInMonth: dim,
			storageBytes: counted > 0 ? (m?.byteDays ?? 0) / counted : 0,
			sentBytes: m?.sent ?? 0,
			cost: money
				? split({ hosting: 0, domains: domainsUsd(m?.paid ?? 0, m?.wildcards ?? 0), storage: storageUsd(m?.byteDays ?? 0, dim), traffic: trafficUsd(m?.sent ?? 0) })
				: null
		};
	};
	const monthRows = months.map(monthOf);
	return {
		id,
		name: input.community.name,
		countedSince: rows[0]?.day ?? null,
		figures: {
			members: snap?.members ?? 0,
			groups: snap?.groups ?? 0,
			storageBytes: snap?.storageBytes ?? 0,
			storageLimit: input.community.limits.storageBytes,
			newAccounts30: sum((r) => r.newAccounts),
			active30: snap?.active30d ?? 0,
			posts30: sum((r) => r.posts + r.comments),
			messages30: sum((r) => r.messages),
			events30: sum((r) => r.events),
			sentMonth: monthRows.at(-1)?.sentBytes ?? 0,
			hostnames: snap?.hostnames ?? 0,
			wildcards: snap?.wildcards ?? 0,
			lastActive: last?.day ?? null
		},
		cost: monthRows.at(-1)?.cost ?? null,
		days,
		months: monthRows
	};
}
