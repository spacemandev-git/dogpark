<!--
	Every community in one table, sorted and searched through the query string (plain links and a
	GET form, so it works without JavaScript), one page at a time. The lines that are not a
	community (private chats, deleted communities, shared hosting) sit under it so the costs add up
	to the month's total. On a phone the table scrolls inside its own box, the name column staying put.
-->
<script lang="ts">
	import Pager from './Pager.svelte';
	import { fmtDateTime } from './format.ts';
	import { fmtBytes, fmtCount, fmtDay, fmtUsd } from './units.ts';

	type SortKey = 'cost' | 'name' | 'status' | 'launched' | 'members' | 'new' | 'active' | 'groups' | 'posts' | 'messages' | 'events' | 'storage' | 'sent' | 'last';

	interface Line {
		id: string;
		name: string;
		host: string;
		status: 'provisioning' | 'active' | 'suspended';
		launched: number;
		members: number;
		newAccounts: number;
		active: number;
		groups: number;
		posts: number;
		messages: number;
		events: number;
		storageBytes: number;
		storageLimit: number | null;
		sentBytes: number;
		cost: number | null;
		lastActive: string | null;
	}

	interface Props {
		table: { rows: Line[]; total: number; page: number; pages: number; sort: SortKey; dir: 'asc' | 'desc'; q: string };
		others: { key: string; label: string; storageBytes: number; sentBytes: number; cost: number | null }[];
		/** The month's total so far; null hides every money column (self-hosted). */
		total: number | null;
		/** Where the links point: `/admin`. */
		path: string;
	}

	let { table, others, total, path }: Props = $props();

	const money = $derived(total !== null);

	const COLUMNS: { key: SortKey; label: string; num: boolean; money?: boolean }[] = [
		{ key: 'name', label: 'Community', num: false },
		{ key: 'cost', label: 'Its cost this month', num: true, money: true },
		{ key: 'storage', label: 'Media stored', num: true },
		{ key: 'sent', label: 'Media sent this month', num: true },
		{ key: 'members', label: 'Members', num: true },
		{ key: 'new', label: 'New accounts, 30 days', num: true },
		{ key: 'active', label: 'Active, 30 days', num: true },
		{ key: 'groups', label: 'Groups', num: true },
		{ key: 'posts', label: 'Posts and comments, 30 days', num: true },
		{ key: 'messages', label: 'Channel messages, 30 days', num: true },
		{ key: 'events', label: 'Events made, 30 days', num: true },
		{ key: 'last', label: 'Last activity', num: false },
		{ key: 'status', label: 'Status', num: false },
		{ key: 'launched', label: 'Made', num: false }
	];
	const columns = $derived(COLUMNS.filter((c) => money || !c.money));

	const STATUS_LABEL = { provisioning: 'Being made', active: 'Open', suspended: 'Suspended' } as const;

	function href(params: { sort?: SortKey; dir?: string; page?: number }): string {
		const p = new URLSearchParams();
		if (table.q) p.set('q', table.q);
		p.set('sort', params.sort ?? table.sort);
		p.set('dir', params.dir ?? table.dir);
		if ((params.page ?? 1) > 1) p.set('page', String(params.page));
		return `${path}?${p}#communities`;
	}

	/** The column's own link: the other direction when it is the one sorted on, else its natural one. */
	function sortHref(key: SortKey): string {
		if (key === table.sort) return href({ sort: key, dir: table.dir === 'asc' ? 'desc' : 'asc' });
		return href({ sort: key, dir: key === 'name' || key === 'status' ? 'asc' : 'desc' });
	}

	function ariaSort(key: SortKey): 'ascending' | 'descending' | undefined {
		if (key !== table.sort) return undefined;
		return table.dir === 'asc' ? 'ascending' : 'descending';
	}

	function share(line: Line): string | null {
		if (!line.storageLimit) return null;
		return `${Math.round((line.storageBytes / line.storageLimit) * 100)}% of its limit`;
	}
</script>

<div class="stack" style="--gap: 12px">
	<form method="GET" action="{path}#communities" class="row search" role="search">
		<input type="hidden" name="sort" value={table.sort} />
		<input type="hidden" name="dir" value={table.dir} />
		<label class="field grow">
			<span class="label">Find a community</span>
			<input class="input" type="search" name="q" defaultValue={table.q} placeholder="Name or address" autocomplete="off" />
		</label>
		<button class="btn" type="submit">Search</button>
		{#if table.q}<a class="btn ghost" href={href({})}>Show all</a>{/if}
	</form>

	<div class="table-wrap" role="region" aria-labelledby="communities-caption" tabindex="-1">
		<table class="table">
			<caption id="communities-caption" class="sr-only">
				Communities, sorted by {COLUMNS.find((c) => c.key === table.sort)?.label.toLowerCase()}, {table.dir === 'asc' ? 'lowest first' : 'highest first'}
			</caption>
			<thead>
				<tr>
					{#each columns as col (col.key)}
						<th scope="col" class={{ num: col.num, first: col.key === 'name' }} aria-sort={ariaSort(col.key)}>
							<a href={sortHref(col.key)}>
								{col.label}
								{#if col.key === table.sort}<span aria-hidden="true">{table.dir === 'asc' ? '↑' : '↓'}</span>{/if}
							</a>
						</th>
					{/each}
				</tr>
			</thead>
			<tbody>
				{#if table.rows.length === 0}
					<tr><td colspan={columns.length} class="muted">{table.q ? 'No community matches.' : 'No communities yet.'}</td></tr>
				{/if}
				{#each table.rows as line (line.id)}
					<tr>
						<th scope="row" class="first">
							<a href="/admin/communities/{line.id}">{line.name}</a>
							<span class="mono muted small host">{line.host}</span>
						</th>
						{#if money}<td class="num"><strong>{fmtUsd(line.cost ?? 0)}</strong></td>{/if}
						<td class="num">
							{fmtBytes(line.storageBytes)}
							{#if share(line)}<span class="muted small block">{share(line)}</span>{/if}
						</td>
						<td class="num">{fmtBytes(line.sentBytes)}</td>
						<td class="num">{fmtCount(line.members)}</td>
						<td class="num">{fmtCount(line.newAccounts)}</td>
						<td class="num">{fmtCount(line.active)}</td>
						<td class="num">{fmtCount(line.groups)}</td>
						<td class="num">{fmtCount(line.posts)}</td>
						<td class="num">{fmtCount(line.messages)}</td>
						<td class="num">{fmtCount(line.events)}</td>
						<td>{fmtDay(line.lastActive)}</td>
						<td><span class={['pill', { ok: line.status === 'active', danger: line.status === 'suspended' }]}>{STATUS_LABEL[line.status]}</span></td>
						<td>{fmtDateTime(new Date(line.launched)).slice(0, 10)}</td>
					</tr>
				{/each}
			</tbody>
			<tfoot>
				{#each others as o (o.key)}
					<tr class="other">
						<th scope="row" class="first">{o.label}</th>
						{#if money}<td class="num">{fmtUsd(o.cost ?? 0)}</td>{/if}
						<td class="num">{o.storageBytes > 0 ? fmtBytes(o.storageBytes) : ''}</td>
						<td class="num">{o.sentBytes > 0 ? fmtBytes(o.sentBytes) : ''}</td>
						<td colspan={columns.length - (money ? 4 : 3)}></td>
					</tr>
				{/each}
				{#if total !== null}
					<tr class="sum">
						<th scope="row" class="first">Every community and line above, this month so far</th>
						<td class="num"><strong>{fmtUsd(total)}</strong></td>
						<td colspan={columns.length - 2}></td>
					</tr>
				{/if}
			</tfoot>
		</table>
	</div>

	{#if table.pages > 1}
		<Pager
			page={table.page}
			pages={table.pages}
			total={table.total}
			noun="communities"
			prevHref={table.page > 1 ? href({ page: table.page - 1 }) : null}
			nextHref={table.page < table.pages ? href({ page: table.page + 1 }) : null}
		/>
	{:else}
		<p class="muted small">{fmtCount(table.total)} {table.total === 1 ? 'community' : 'communities'}</p>
	{/if}
</div>

<style>
	.search {
		align-items: flex-end;
	}

	.grow {
		flex: 1 1 16rem;
	}

	.table-wrap {
		max-width: 100%;
	}

	.table {
		min-width: max-content;
	}

	td {
		white-space: nowrap;
	}

	thead th {
		max-width: 7.5rem;
		white-space: normal;
		line-height: 1.25;
	}

	th a {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		min-height: 44px;
		color: inherit;
		text-decoration: none;
	}

	th a:hover {
		text-decoration: underline;
	}

	thead th {
		vertical-align: bottom;
		padding-top: 4px;
		padding-bottom: 4px;
	}

	thead th[aria-sort] {
		color: var(--ink);
	}

	.num {
		text-align: right;
		font-variant-numeric: tabular-nums;
	}

	thead .num a {
		justify-content: flex-end;
	}

	.first {
		position: sticky;
		left: 0;
		z-index: 1;
		min-width: 10rem;
		max-width: 13rem;
		white-space: normal;
		background: var(--surface);
		border-right: 1px solid var(--line);
	}

	tbody .first {
		color: var(--ink);
		font-size: 0.95rem;
		font-weight: 600;
	}

	tbody .first a {
		display: inline-block;
		min-height: 24px;
	}

	.host,
	.block {
		display: block;
		font-weight: 400;
	}

	.host {
		overflow-wrap: anywhere;
	}

	tfoot th,
	tfoot td {
		background: var(--surface-alt);
		font-size: 0.9rem;
		color: var(--ink);
	}

	tfoot .first {
		background: var(--surface-alt);
		font-weight: 600;
	}

	tfoot tr:first-child > * {
		border-top: 2px solid var(--line);
	}

	.sum th,
	.sum td {
		font-weight: 700;
	}
</style>
