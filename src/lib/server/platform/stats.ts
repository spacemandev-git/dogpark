/**
 * The daily usage counts behind the owner's dashboard (`migrations/0210_community_stats.sql`):
 * the job that keeps today's rows current, and the counter for accounts made on their way to a
 * community. Counts only: nothing here records who did what.
 *
 * The job is safe to run twice and to miss runs. Each run rewrites today's snapshots, recounts what
 * was made today and yesterday from the rows' own times, and fills yesterday's row if a missed run
 * left it empty. It never touches `sent_bytes` or `new_accounts`, which are added to as they happen.
 */

import type { CommunityStatus } from '@dogpark/communities';
import type postgres from 'postgres';
import type { Db } from '../db/client.ts';
import { freeHostnames } from './costs.ts';

const DAY_MS = 86_400_000;

/** What the job needs of each live community; the app passes `communities().all()`. */
export interface LiveCommunity {
	id: string;
	name: string;
	status: CommunityStatus;
	homeGroupDid: string | null;
	hosts: readonly string[];
}

/** `YYYY-MM-DD` in UTC. */
export function dayOf(ms: number): string {
	return new Date(ms).toISOString().slice(0, 10);
}

function dayStart(day: string): number {
	return Date.parse(`${day}T00:00:00Z`);
}

interface Snapshot {
	members: number;
	groups: number;
	storageBytes: number;
	hostnames: number;
	freeHostnames: number;
	wildcards: number;
}

interface Made {
	posts: number;
	comments: number;
	messages: number;
	events: number;
	groupsMade: number;
}

interface Active {
	day: number;
	month: number;
}

const zeroMade: Made = { posts: 0, comments: 0, messages: 0, events: 0, groupsMade: 0 };

/** Counts made in [from, to) per community, from the social rows' epoch-millisecond times. */
async function madeBetween(db: Db, from: number, to: number): Promise<Map<string, Made>> {
	const rows = await db<{ communityId: string; kind: string; n: number }[]>`
		SELECT cg.community_id, x.kind, count(*)::int AS n
		  FROM (
		        SELECT 'posts' AS kind, group_did FROM social_posts WHERE created_at >= ${from} AND created_at < ${to}
		        UNION ALL SELECT 'comments', group_did FROM social_comments WHERE created_at >= ${from} AND created_at < ${to}
		        UNION ALL SELECT 'messages', group_did FROM social_channel_messages WHERE created_at >= ${from} AND created_at < ${to}
		        UNION ALL SELECT 'events', group_did FROM social_events WHERE created_at >= ${from} AND created_at < ${to}
		       ) x
		  JOIN community_groups cg ON cg.group_did = x.group_did
		 GROUP BY 1, 2
		UNION ALL
		SELECT community_id, 'groupsMade', count(*)::int
		  FROM community_groups
		 WHERE NOT is_home AND claimed_at >= ${new Date(from)} AND claimed_at < ${new Date(to)}
		 GROUP BY 1
	`;
	const out = new Map<string, Made>();
	for (const r of rows) {
		const m = out.get(r.communityId) ?? { ...zeroMade };
		m[r.kind as keyof Made] = r.n;
		out.set(r.communityId, m);
	}
	return out;
}

/**
 * People with a session on each community's hosts, seen since `dayFrom` and in the 30 days to `to`.
 * Sessions end at sign-out and expiry, so this is a floor; today's count is kept at its highest.
 */
async function activeBetween(db: Db, hostIds: { hosts: string[]; ids: string[] }, dayFrom: number, to: number): Promise<{ byCommunity: Map<string, Active>; platform: Active }> {
	const since = new Date(to - 30 * DAY_MS);
	const from = new Date(dayFrom);
	const until = new Date(to);
	const [rows, [all]] = await Promise.all([
		db<{ id: string; day: number; month: number }[]>`
			SELECT h.id,
			       count(DISTINCT s.account_id) FILTER (WHERE s.last_seen_at >= ${from})::int AS day,
			       count(DISTINCT s.account_id)::int AS month
			  FROM sessions s
			  JOIN unnest(${hostIds.hosts}::text[], ${hostIds.ids}::uuid[]) AS h(host, id) ON h.host = split_part(s.host, ':', 1)
			 WHERE s.last_seen_at >= ${since} AND s.last_seen_at < ${until}
			 GROUP BY h.id
		`,
		db<Active[]>`
			SELECT count(DISTINCT id) FILTER (WHERE seen >= ${from})::int AS day, count(DISTINCT id)::int AS month
			  FROM (
			        SELECT account_id AS id, last_seen_at AS seen FROM sessions WHERE last_seen_at >= ${since} AND last_seen_at < ${until}
			        UNION ALL
			        SELECT id, last_login_at FROM accounts WHERE last_login_at >= ${since} AND last_login_at < ${until}
			       ) x
		`
	]);
	return { byCommunity: new Map(rows.map((r) => [r.id, { day: r.day, month: r.month }])), platform: all ?? { day: 0, month: 0 } };
}

/** Members, groups, storage and certificates now, by the definitions of `Communities.limits.usage`. */
async function snapshots(db: Db, live: readonly LiveCommunity[]): Promise<{ byCommunity: Map<string, Snapshot>; chatBytes: number; otherBytes: number }> {
	const homes = live.filter((c) => c.homeGroupDid).map((c) => c.homeGroupDid as string);
	const [members, groups, media, domains] = await Promise.all([
		// The rule of `countMembers`: everyone in the home group but holders of a bot role.
		db<{ groupDid: string; n: number }[]>`
			SELECT m.group_did, count(*)::int AS n
			  FROM social_memberships m
			 WHERE m.group_did = ANY(${homes}::text[])
			   AND NOT (m.role_ids && ARRAY(SELECT r.role_id FROM social_roles r WHERE r.group_did = m.group_did AND r.is_bot))
			 GROUP BY 1
		`,
		db<{ communityId: string; n: number }[]>`
			SELECT community_id, count(*) FILTER (WHERE NOT is_home)::int AS n FROM community_groups GROUP BY 1
		`,
		// The rule of `countStorage`: group media not marked failed. Chat files and the rest (profile
		// pictures, groups of no community here) get their own lines so the totals add up.
		db<{ communityId: string | null; kind: string; bytes: number }[]>`
			SELECT cg.community_id,
			       CASE WHEN cg.community_id IS NOT NULL THEN 'community' WHEN sm.scope_kind = 'chat' THEN 'chat' ELSE 'other' END AS kind,
			       coalesce(sum(sm.size), 0)::float8 AS bytes
			  FROM social_media sm
			  LEFT JOIN community_groups cg ON sm.scope_kind = 'group' AND cg.group_did = sm.scope_id
			 WHERE sm.status <> 'failed'
			 GROUP BY 1, 2
		`,
		// A certificate is on the app from when it is asked for until the domain is removed.
		db<{ communityId: string; host: string; createdAt: Date; wildcardRequested: boolean }[]>`
			SELECT community_id, host, created_at, wildcard_requested FROM community_domains WHERE cert_status <> 'none'
		`
	]);
	const memberCount = new Map(members.map((r) => [r.groupDid, r.n]));
	const groupCount = new Map(groups.map((r) => [r.communityId, r.n]));
	const stored = new Map<string, number>();
	let chatBytes = 0;
	let otherBytes = 0;
	for (const r of media) {
		if (r.kind === 'community' && r.communityId) stored.set(r.communityId, r.bytes);
		else if (r.kind === 'chat') chatBytes += r.bytes;
		else otherBytes += r.bytes;
	}
	const free = freeHostnames(domains.map((d) => ({ communityId: d.communityId, host: d.host, since: d.createdAt.getTime() })));
	const byCommunity = new Map<string, Snapshot>();
	for (const c of live) {
		const mine = domains.filter((d) => d.communityId === c.id);
		byCommunity.set(c.id, {
			members: c.homeGroupDid ? (memberCount.get(c.homeGroupDid) ?? 0) : 0,
			groups: groupCount.get(c.id) ?? 0,
			storageBytes: stored.get(c.id) ?? 0,
			hostnames: mine.length,
			freeHostnames: free.get(c.id) ?? 0,
			wildcards: mine.filter((d) => d.wildcardRequested).length
		});
	}
	return { byCommunity, chatBytes, otherBytes };
}

type Transition = 'opened' | 'suspended' | 'restored' | 'deleted';

/** What changed between the last status the job wrote and the live one. '' is a row only the counters wrote. */
export function transition(before: string, now: CommunityStatus | 'deleted'): Transition | null {
	if (before === '' || before === 'deleted' || before === now) return null;
	if (now === 'deleted') return 'deleted';
	if (now === 'suspended') return 'suspended';
	if (before === 'suspended') return 'restored';
	if (before === 'provisioning' && now === 'active') return 'opened';
	return null;
}

/** One run of the job. `now` is passed in so a test can run "yesterday" and "today". */
export async function recordStats(db: postgres.Sql, live: readonly LiveCommunity[], now = Date.now()): Promise<void> {
	const today = dayOf(now);
	const yesterday = dayOf(now - DAY_MS);
	const todayFrom = dayStart(today);
	const yesterdayFrom = dayStart(yesterday);
	const hostIds = { hosts: [] as string[], ids: [] as string[] };
	for (const c of live) for (const h of c.hosts) {
		hostIds.hosts.push(h.toLowerCase());
		hostIds.ids.push(c.id);
	}

	await db.begin(async (tx) => {
		// Two runs at once (a reload, a run by hand) would only repeat each other; one waits.
		await tx`SELECT pg_advisory_xact_lock(hashtext('platform-stats'))`;

		const [snap, madeToday, madeYesterday, activeToday, activeYesterday, last, [accounts]] = await Promise.all([
			snapshots(tx, live),
			madeBetween(tx, todayFrom, todayFrom + DAY_MS),
			madeBetween(tx, yesterdayFrom, todayFrom),
			activeBetween(tx, hostIds, todayFrom, now),
			activeBetween(tx, hostIds, yesterdayFrom, todayFrom),
			// The last status written for each community, to notice what changed since.
			tx<{ communityId: string; status: string }[]>`
				SELECT DISTINCT ON (community_id) community_id, status
				  FROM community_stats
				 WHERE day >= ${dayOf(now - 40 * DAY_MS)}::date AND status <> ''
				 ORDER BY community_id, day DESC
			`,
			tx<{ total: number; today: number; yesterday: number }[]>`
				SELECT count(*)::int AS total,
				       count(*) FILTER (WHERE created_at >= ${new Date(todayFrom)})::int AS today,
				       count(*) FILTER (WHERE created_at >= ${new Date(yesterdayFrom)} AND created_at < ${new Date(todayFrom)})::int AS yesterday
				  FROM accounts
			`
		]);

		// Notice what changed, before today's rows overwrite the status.
		const liveIds = new Set(live.map((c) => c.id));
		const lastStatus = new Map(last.map((r) => [r.communityId, r.status]));
		const changes: { kind: Transition; id: string; name: string }[] = [];
		for (const c of live) {
			const kind = transition(lastStatus.get(c.id) ?? '', c.status);
			if (kind) changes.push({ kind, id: c.id, name: c.name });
		}
		const gone = last.filter((r) => !liveIds.has(r.communityId) && transition(r.status, 'deleted') === 'deleted').map((r) => r.communityId);
		if (gone.length > 0) {
			const names = await tx<{ communityId: string; name: string }[]>`
				SELECT DISTINCT ON (community_id) community_id, name FROM platform_activity
				 WHERE community_id = ANY(${gone}::uuid[]) AND name <> '' ORDER BY community_id, at DESC
			`;
			const nameOf = new Map(names.map((r) => [r.communityId, r.name]));
			for (const id of gone) changes.push({ kind: 'deleted', id, name: nameOf.get(id) ?? '' });
			await tx`
				INSERT INTO community_stats (day, community_id, status)
				SELECT ${today}::date, id, 'deleted' FROM unnest(${gone}::uuid[]) AS id
				ON CONFLICT (day, community_id) DO UPDATE SET status = 'deleted', updated_at = now()
			`;
		}
		if (changes.length > 0) {
			await tx`
				INSERT INTO platform_activity (at, kind, community_id, name)
				SELECT ${new Date(now)}, kind, id, name
				  FROM unnest(${changes.map((c) => c.kind)}::text[], ${changes.map((c) => c.id)}::uuid[], ${changes.map((c) => c.name)}::text[]) AS x(kind, id, name)
			`;
		}

		if (live.length > 0) {
			const rows = live.map((c) => {
				const s = snap.byCommunity.get(c.id)!;
				const t = madeToday.get(c.id) ?? zeroMade;
				const y = madeYesterday.get(c.id) ?? zeroMade;
				const at = activeToday.byCommunity.get(c.id) ?? { day: 0, month: 0 };
				const ay = activeYesterday.byCommunity.get(c.id) ?? { day: 0, month: 0 };
				return { c, s, t, y, at, ay };
			});
			const col = <T>(fn: (r: (typeof rows)[number]) => T): T[] => rows.map(fn);
			const ids = col((r) => r.c.id);

			// Today: every snapshot rewritten; active counts kept at their highest, as sessions end.
			await tx`
				INSERT INTO community_stats (day, community_id, status, members, groups, storage_bytes, active_day, active_30d,
				                             posts, comments, messages, events, groups_made, hostnames, free_hostnames, wildcards)
				SELECT ${today}::date, * FROM unnest(
					${ids}::uuid[], ${col((r) => r.c.status)}::text[], ${col((r) => r.s.members)}::int[], ${col((r) => r.s.groups)}::int[],
					${col((r) => r.s.storageBytes)}::float8[], ${col((r) => r.at.day)}::int[], ${col((r) => r.at.month)}::int[],
					${col((r) => r.t.posts)}::int[], ${col((r) => r.t.comments)}::int[], ${col((r) => r.t.messages)}::int[],
					${col((r) => r.t.events)}::int[], ${col((r) => r.t.groupsMade)}::int[], ${col((r) => r.s.hostnames)}::int[],
					${col((r) => r.s.freeHostnames)}::int[], ${col((r) => r.s.wildcards)}::int[]
				)
				ON CONFLICT (day, community_id) DO UPDATE SET
					status = EXCLUDED.status, members = EXCLUDED.members, groups = EXCLUDED.groups,
					storage_bytes = EXCLUDED.storage_bytes,
					active_day = GREATEST(community_stats.active_day, EXCLUDED.active_day),
					active_30d = GREATEST(community_stats.active_30d, EXCLUDED.active_30d),
					posts = EXCLUDED.posts, comments = EXCLUDED.comments, messages = EXCLUDED.messages,
					events = EXCLUDED.events, groups_made = EXCLUDED.groups_made,
					hostnames = EXCLUDED.hostnames, free_hostnames = EXCLUDED.free_hostnames, wildcards = EXCLUDED.wildcards,
					updated_at = now()
			`;
			// Yesterday: what was made is recounted exactly. Snapshots are only filled when a missed run
			// left no row (or only the counters' row); a row the job already wrote keeps its own.
			await tx`
				INSERT INTO community_stats (day, community_id, status, members, groups, storage_bytes, active_day, active_30d,
				                             posts, comments, messages, events, groups_made, hostnames, free_hostnames, wildcards)
				SELECT ${yesterday}::date, * FROM unnest(
					${ids}::uuid[], ${col((r) => r.c.status)}::text[], ${col((r) => r.s.members)}::int[], ${col((r) => r.s.groups)}::int[],
					${col((r) => r.s.storageBytes)}::float8[], ${col((r) => r.ay.day)}::int[], ${col((r) => r.ay.month)}::int[],
					${col((r) => r.y.posts)}::int[], ${col((r) => r.y.comments)}::int[], ${col((r) => r.y.messages)}::int[],
					${col((r) => r.y.events)}::int[], ${col((r) => r.y.groupsMade)}::int[], ${col((r) => r.s.hostnames)}::int[],
					${col((r) => r.s.freeHostnames)}::int[], ${col((r) => r.s.wildcards)}::int[]
				)
				ON CONFLICT (day, community_id) DO UPDATE SET
					status = CASE WHEN community_stats.status = '' THEN EXCLUDED.status ELSE community_stats.status END,
					members = CASE WHEN community_stats.status = '' THEN EXCLUDED.members ELSE community_stats.members END,
					groups = CASE WHEN community_stats.status = '' THEN EXCLUDED.groups ELSE community_stats.groups END,
					storage_bytes = CASE WHEN community_stats.status = '' THEN EXCLUDED.storage_bytes ELSE community_stats.storage_bytes END,
					hostnames = CASE WHEN community_stats.status = '' THEN EXCLUDED.hostnames ELSE community_stats.hostnames END,
					free_hostnames = CASE WHEN community_stats.status = '' THEN EXCLUDED.free_hostnames ELSE community_stats.free_hostnames END,
					wildcards = CASE WHEN community_stats.status = '' THEN EXCLUDED.wildcards ELSE community_stats.wildcards END,
					active_day = GREATEST(community_stats.active_day, EXCLUDED.active_day),
					active_30d = GREATEST(community_stats.active_30d, EXCLUDED.active_30d),
					posts = EXCLUDED.posts, comments = EXCLUDED.comments, messages = EXCLUDED.messages,
					events = EXCLUDED.events, groups_made = EXCLUDED.groups_made,
					updated_at = now()
			`;
		}

		const open = live.filter((c) => c.status === 'active').length;
		const making = live.filter((c) => c.status === 'provisioning').length;
		const suspended = live.filter((c) => c.status === 'suspended').length;
		const total = accounts?.total ?? 0;
		await tx`
			INSERT INTO platform_stats (day, accounts, new_accounts, active_day, active_30d, communities_open, communities_making,
			                            communities_suspended, chat_storage_bytes, other_storage_bytes)
			VALUES (${today}, ${total}, ${accounts?.today ?? 0}, ${activeToday.platform.day}, ${activeToday.platform.month},
			        ${open}, ${making}, ${suspended}, ${snap.chatBytes}, ${snap.otherBytes})
			ON CONFLICT (day) DO UPDATE SET
				accounts = EXCLUDED.accounts, new_accounts = EXCLUDED.new_accounts,
				active_day = GREATEST(platform_stats.active_day, EXCLUDED.active_day),
				active_30d = GREATEST(platform_stats.active_30d, EXCLUDED.active_30d),
				communities_open = EXCLUDED.communities_open, communities_making = EXCLUDED.communities_making,
				communities_suspended = EXCLUDED.communities_suspended,
				chat_storage_bytes = EXCLUDED.chat_storage_bytes, other_storage_bytes = EXCLUDED.other_storage_bytes,
				updated_at = now()
		`;
		// Yesterday's row, if a missed run left none (or only the traffic counter's).
		await tx`
			INSERT INTO platform_stats (day, accounts, new_accounts, active_day, active_30d, communities_open, communities_making,
			                            communities_suspended, chat_storage_bytes, other_storage_bytes)
			VALUES (${yesterday}, ${total - (accounts?.today ?? 0)}, ${accounts?.yesterday ?? 0}, ${activeYesterday.platform.day},
			        ${activeYesterday.platform.month}, ${open}, ${making}, ${suspended}, ${snap.chatBytes}, ${snap.otherBytes})
			ON CONFLICT (day) DO UPDATE SET
				new_accounts = EXCLUDED.new_accounts,
				active_day = GREATEST(platform_stats.active_day, EXCLUDED.active_day),
				accounts = CASE WHEN platform_stats.accounts = 0 THEN EXCLUDED.accounts ELSE platform_stats.accounts END,
				chat_storage_bytes = CASE WHEN platform_stats.accounts = 0 THEN EXCLUDED.chat_storage_bytes ELSE platform_stats.chat_storage_bytes END,
				other_storage_bytes = CASE WHEN platform_stats.accounts = 0 THEN EXCLUDED.other_storage_bytes ELSE platform_stats.other_storage_bytes END,
				communities_open = CASE WHEN platform_stats.accounts = 0 THEN EXCLUDED.communities_open ELSE platform_stats.communities_open END,
				communities_making = CASE WHEN platform_stats.accounts = 0 THEN EXCLUDED.communities_making ELSE platform_stats.communities_making END,
				communities_suspended = CASE WHEN platform_stats.accounts = 0 THEN EXCLUDED.communities_suspended ELSE platform_stats.communities_suspended END
		`;
	});
}

/**
 * An account was just made by a sign-in heading to a community's host: one more for that
 * community today. Only the count is kept, never who. Never throws: a sign-in must not fail for it.
 */
export async function countNewAccount(db: Db, communityId: string, now = Date.now()): Promise<void> {
	try {
		await db`
			INSERT INTO community_stats (day, community_id, new_accounts) VALUES (${dayOf(now)}, ${communityId}, 1)
			ON CONFLICT (day, community_id) DO UPDATE SET new_accounts = community_stats.new_accounts + 1
		`;
	} catch (error) {
		console.warn('[stats] could not count a new account:', error instanceof Error ? error.message : String(error));
	}
}
