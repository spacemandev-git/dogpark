/**
 * The owner's dashboard: only the rules that protect money and privacy. Cost arithmetic (free
 * hostnames, storage from the daily average, the projection), the daily job run twice, totals that
 * add up with deleted communities and chats, private group names, and no money when self-hosted.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createCommunities, createProvisioner, type CommunityService } from '@dogpark/communities';
import { FakeGroupHost } from '@dogpark/communities/testing';
import { createTestDb, type TestDb } from '../db/testing.ts';
import { freeHostnames, GB, HOSTING_USD, monthCost, PLATFORM_DOMAINS_USD, PRICES, projectMonth, type MonthUsage } from './costs.ts';
import { loadDashboard, tableQuery, type DashboardCommunity } from './dashboard.ts';
import { recordStats } from './stats.ts';
import { createTrafficCounter } from './traffic.ts';

describe('cost arithmetic', () => {
	test('the free hostnames left after the platform’s go first come, first served', () => {
		const free = PRICES.freeHostnames - PRICES.platformHostnames;
		const hosts = Array.from({ length: free + 2 }, (_, i) => ({ communityId: i < 2 ? 'early' : `c${i}`, host: `h${i}.example`, since: 1000 + i }));
		const got = freeHostnames(hosts.toReversed());
		expect([...got.values()].reduce((a, b) => a + b, 0)).toBe(free);
		expect(got.get('early')).toBe(2);
		expect(got.has(`c${free + 1}`)).toBe(false);
	});

	const month = (over: Partial<MonthUsage>): MonthUsage => ({
		month: '2026-11',
		daysInMonth: 30,
		daysCounted: 30,
		storageByteDays: 0,
		sentBytes: 0,
		paidHostnames: 0,
		wildcards: 0,
		...over
	});

	test('storage is priced from the average of the days, not the latest count', () => {
		// 0 GB for 15 days, then 100 GB for 15: an average of 50 GB.
		const cost = monthCost(month({ storageByteDays: 15 * 100 * GB }));
		expect(cost.storage).toBe(50 * PRICES.storageUsdPerGbMonth);
		expect(cost.hosting).toBe(HOSTING_USD);
		expect(cost.domains).toBe(PLATFORM_DOMAINS_USD);
	});

	test('the projection takes hosting and domains whole, storage at its average and traffic at its rate, and is rough early on', () => {
		const soFar = month({ month: '2026-12', daysInMonth: 31, daysCounted: 10, storageByteDays: 10 * 20 * GB, sentBytes: 10 * GB, paidHostnames: 1, wildcards: 1 });
		const p = projectMonth(soFar, 10);
		expect(p.solid).toBe(true);
		expect(p.cost.hosting).toBe(HOSTING_USD);
		expect(p.cost.domains).toBe(PLATFORM_DOMAINS_USD + PRICES.hostnameUsd + PRICES.wildcardUsd);
		expect(p.cost.storage).toBe(20 * PRICES.storageUsdPerGbMonth);
		expect(p.cost.traffic).toBe(Math.round(31 * PRICES.sentUsdPerGb * 100) / 100);
		expect(projectMonth(soFar, 3).solid).toBe(false);
	});
});

describe('the daily counts and the dashboard', () => {
	let t: TestDb;
	let service: CommunityService;
	const DAY = 86_400_000;
	const now = Date.parse('2026-12-15T12:00:00Z');

	beforeAll(async () => {
		t = await createTestDb('dashboard');
		service = await createCommunities({ db: t.sql, platformHost: 'dogpark.test', platformOrigin: 'https://dogpark.test' });
	});
	afterAll(() => t.drop());

	let n = 0;
	async function community(name: string) {
		const { community } = await service.create({ slug: `dash-${++n}`, name, accent: '#ffc6ff', createdBy: `did:plc:maker${n}` });
		await createProvisioner(service, { host: new FakeGroupHost(), serviceDid: 'did:web:dogpark.test' }).advance(community.id);
		return service.byId(community.id)!;
	}

	const live = (): DashboardCommunity[] =>
		service.all().map((c) => ({ ...c, limits: service.limits.of(c.id) }));

	async function media(id: string, scopeKind: string, scopeId: string, size: number) {
		await t.sql`INSERT INTO social_media (id, scope_kind, scope_id, size, status) VALUES (${id}, ${scopeKind}, ${scopeId}, ${size}, 'ready')`;
	}

	test('run twice it writes the same, keeps what the counters added, and notes a change once; the usage matches the limits’ count', async () => {
		const a = await community('Alpha');
		const group = 'did:plc:alphagroup';
		await service.claimGroup(a.id, group);
		await t.sql`INSERT INTO social_groups (did, name, listed) VALUES (${group}, 'Secret club', false)`;
		await t.sql`INSERT INTO social_memberships (group_did, member_did, roles) VALUES (${a.homeGroupDid!}, 'did:plc:m1', '[]'), (${a.homeGroupDid!}, 'did:plc:m2', '[]')`;
		await media('m-a', 'group', group, 2 * GB);
		await t.sql`INSERT INTO social_posts (uri, group_did, seq, created_at) VALUES ('at://p1', ${group}, 1, ${now - 1000})`;

		await recordStats(t.sql, service.all(), now - DAY);
		const counter = createTrafficCounter({ db: t.sql, communityOf: (g) => service.communityOf(g)?.id ?? null, now: () => now });
		counter.sent({ scopeKind: 'group', scopeId: group }, 3 * GB);
		await counter.flush();

		await service.suspend(a.id);
		await recordStats(t.sql, service.all(), now);
		await recordStats(t.sql, service.all(), now);

		const rows = await t.sql`SELECT * FROM community_stats WHERE community_id = ${a.id} AND day = '2026-12-15'`;
		expect(rows).toHaveLength(1);
		const usage = await service.limits.usage(a.id);
		expect({ members: rows[0]!.members, groups: rows[0]!.groups, storage: rows[0]!.storageBytes }).toEqual({ members: usage.members, groups: usage.groups, storage: usage.storageBytes });
		expect(rows[0]!.sentBytes).toBe(3 * GB);
		expect(rows[0]!.posts).toBe(1);
		const changes = await t.sql`SELECT kind FROM platform_activity WHERE community_id = ${a.id}`;
		expect(changes.map((r) => r.kind)).toEqual(['suspended']);
		await service.restore(a.id);
	});

	test('a private group is never named; a group anyone can find is', async () => {
		const d = await loadDashboard(t.sql, { live: live(), now, selfHosted: false, query: tableQuery(new URLSearchParams(), false) });
		const text = d.activity.map((x) => x.text).join('\n');
		expect(text).not.toContain('Secret club');
		expect(text).toContain('A private group was made in Alpha');

		await t.sql`UPDATE social_groups SET listed = true WHERE did = 'did:plc:alphagroup'`;
		const again = await loadDashboard(t.sql, { live: live(), now, selfHosted: false, query: tableQuery(new URLSearchParams(), false) });
		expect(again.activity.map((x) => x.text).join('\n')).toContain('“Secret club”');
	});

	test('the lines add up to the month’s total, deleted communities and private chats included', async () => {
		const b = await community('Beta');
		await service.claimGroup(b.id, 'did:plc:betagroup');
		await media('m-b', 'group', 'did:plc:betagroup', 5 * GB);
		await media('m-chat', 'chat', 'chat1', 1 * GB);
		await recordStats(t.sql, service.all(), now - 2 * DAY);
		const counter = createTrafficCounter({ db: t.sql, communityOf: (g) => service.communityOf(g)?.id ?? null, now: () => now - 2 * DAY });
		counter.sent({ scopeKind: 'group', scopeId: 'did:plc:betagroup' }, 4 * GB);
		counter.sent({ scopeKind: 'chat', scopeId: 'chat1' }, 2 * GB);
		await counter.stop();
		await service.remove(b.id);
		await recordStats(t.sql, service.all(), now);

		const d = await loadDashboard(t.sql, { live: live(), now, selfHosted: false, query: tableQuery(new URLSearchParams(), false) });
		const deleted = d.others.find((o) => o.key === 'deleted')!;
		const chats = d.others.find((o) => o.key === 'chats')!;
		expect(deleted.sentBytes).toBe(4 * GB);
		expect(deleted.cost).toBeGreaterThan(0);
		expect(chats.sentBytes).toBe(2 * GB);
		expect(chats.cost).toBeGreaterThan(0);
		expect(d.activity.some((x) => x.text === 'Beta was deleted' || x.text.endsWith('was deleted'))).toBe(true);

		const lines = d.table.rows.reduce((s, r) => s + (r.cost ?? 0), 0) + d.others.reduce((s, o) => s + (o.cost ?? 0), 0);
		// Each line is rounded to the cent; the total is not.
		expect(Math.abs(lines - d.money!.soFar.total)).toBeLessThan(0.01 * (d.table.rows.length + d.others.length));
		// The chart's current month is the same figure as the headline.
		expect(d.months.at(-1)!.cost!.total).toBe(d.money!.soFar.total);
	});

	test('self-hosted: usage is shown and no money anywhere', async () => {
		const d = await loadDashboard(t.sql, { live: live(), now, selfHosted: true, query: tableQuery(new URLSearchParams('sort=cost'), true) });
		expect(d.money).toBeNull();
		expect(d.table.sort).toBe('storage');
		expect(d.months.every((m) => m.cost === null)).toBe(true);
		expect(d.table.rows.every((r) => r.cost === null)).toBe(true);
		expect(d.others.every((o) => o.cost === null)).toBe(true);
		expect(d.totals.storageBytes).toBeGreaterThan(0);
	});
});
