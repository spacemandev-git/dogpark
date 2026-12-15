<!-- /admin: the owner's dashboard. What Dog Park costs, which community drives it, and what happened lately. -->
<script lang="ts">
	import CommunityTable from '#lib/components/admin/CommunityTable.svelte';
	import CostChart from '#lib/components/admin/CostChart.svelte';
	import { fmtDateTime } from '#lib/components/admin/format.ts';
	import { fmtBytes, fmtCount, fmtDay, fmtMonth, fmtUsd } from '#lib/components/admin/units.ts';
	import AuditList from './AuditList.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const d = $derived(data.dashboard);
	const money = $derived(d.money);
	const c = $derived(d.totals.communities);
	const costed = $derived(
		d.months
			.filter((m) => m.cost !== null && m.days > 0)
			.map((m) => ({ month: m.month, cost: m.cost!, partial: m.month === d.months.at(-1)?.month }))
	);
	const thisMonth = $derived(fmtMonth(d.months.at(-1)?.month ?? ''));
</script>

<svelte:head>
	<title>Admin · Dog Park</title>
</svelte:head>

<div class="stack" style="--gap: 4px">
	<h1>Admin</h1>
	<p class="muted small">
		{#if d.countedSince}
			Counted daily since {fmtDay(d.countedSince)}, updated hourly. Shown {fmtDateTime(new Date(d.asOf))}.
		{:else}
			Nothing counted yet: the first count runs within a few minutes of the server starting.
		{/if}
	</p>
</div>

<ul class="tiles">
	{#if money}
		<li class="panel">
			<span class="muted small">Estimated cost, {thisMonth} so far</span>
			<strong>{fmtUsd(money.soFar.total)}</strong>
		</li>
		<li class="panel">
			<span class="muted small">Projected for all of {thisMonth}</span>
			{#if money.projection.solid}
				<strong>{fmtUsd(money.projection.cost.total)}</strong>
			{:else}
				<strong class="rough">about {fmtUsd(money.projection.cost.total)}</strong>
				<span class="muted small">A rough guess: only {money.projection.basisDays < 1 ? 'part of a day' : `${Math.floor(money.projection.basisDays)} day${Math.floor(money.projection.basisDays) === 1 ? '' : 's'}`} counted this month</span>
			{/if}
		</li>
	{/if}
	<li class="panel">
		<span class="muted small">Communities</span>
		<strong>{fmtCount(c.open + c.making + c.suspended)}</strong>
		<span class="muted small">{fmtCount(c.open)} open · {fmtCount(c.making)} being made · {fmtCount(c.suspended)} suspended</span>
	</li>
	<li class="panel">
		<span class="muted small">People with accounts</span>
		<strong>{fmtCount(d.totals.accounts)}</strong>
		<span class="muted small">{fmtCount(d.totals.newAccounts30)} new in 30 days</span>
	</li>
	<li class="panel">
		<span class="muted small">Active in 30 days</span>
		<strong>{fmtCount(d.totals.active30)}</strong>
	</li>
	<li class="panel">
		<span class="muted small">Media stored</span>
		<strong>{fmtBytes(d.totals.storageBytes)}</strong>
	</li>
	<li class="panel">
		<span class="muted small">Media sent, {thisMonth}</span>
		<strong>{fmtBytes(d.totals.sentBytesMonth)}</strong>
	</li>
</ul>

{#if money}
	<p class="muted small note">
		These are estimates from our own counts at Fly's list prices (checked {fmtDay(money.pricesChecked)}); Fly's invoice is what is
		actually charged. Not counted: {money.notCounted.join(', ')}.
	</p>
{/if}

{#if d.attention.length > 0}
	<section class="stack" style="--gap: 8px" aria-labelledby="attention">
		<h2 id="attention">Needs a look</h2>
		<ul class="list">
			{#each d.attention.slice(0, 20) as a, i (i)}
				<li class={['alert', { danger: a.level === 'danger' }]}><a href={a.href}>{a.text}</a></li>
			{/each}
		</ul>
		{#if d.attention.length > 20}<p class="muted small">And {fmtCount(d.attention.length - 20)} more.</p>{/if}
	</section>
{/if}

{#if money}
	<section class="stack" style="--gap: 8px" aria-labelledby="by-month">
		<h2 id="by-month">Cost by month</h2>
		{#if costed.length > 0}
			<div class="panel">
				<CostChart months={costed} />
			</div>
			{#if money.projection}
				<p class="muted small">
					Projected for {thisMonth}: hosting {fmtUsd(money.projection.cost.hosting)}, certificates and domains {fmtUsd(money.projection.cost.domains)},
					storage {fmtUsd(money.projection.cost.storage)}, traffic {fmtUsd(money.projection.cost.traffic)}{money.projection.solid ? '' : ' (a rough guess this early)'}.
				</p>
			{/if}
		{:else}
			<p class="muted">No month counted yet.</p>
		{/if}
	</section>
{/if}

<section class="stack" style="--gap: 8px" aria-labelledby="communities" id="communities-section">
	<h2 id="communities">Communities</h2>
	<p class="muted small">
		{#if money}A community's cost is only what it adds: its storage, its media traffic, and its own domain and wildcard. Shared hosting is its own line.{/if}
		Accounts count to a community when they were made by a sign-in on its way there.
	</p>
	<CommunityTable table={d.table} others={d.others} total={money ? money.soFar.total : null} path="/admin" />
</section>

<section class="stack" style="--gap: 8px" aria-labelledby="activity">
	<h2 id="activity">Recent activity</h2>
	{#if d.activity.length === 0}
		<p class="muted">Nothing yet.</p>
	{:else}
		<ul class="list activity">
			{#each d.activity as a, i (i)}
				<li>
					<span>{#if a.href}<a href={a.href}>{a.text}</a>{:else}{a.text}{/if}</span>
					<span class="muted small nowrap">{fmtDateTime(new Date(a.at))}</span>
				</li>
			{/each}
		</ul>
	{/if}
</section>

<section class="stack" style="--gap: 8px" aria-labelledby="actions">
	<h2 id="actions">Latest admin actions</h2>
	<AuditList rows={data.recent} />
	<p><a href="/admin/audit">The whole audit log</a></p>
</section>

<style>
	.tiles {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(11rem, 1fr));
		gap: 12px;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.tiles li {
		display: grid;
		gap: 2px;
		align-content: start;
	}

	.tiles strong {
		font-size: 1.6rem;
		font-variant-numeric: tabular-nums;
	}

	.tiles .rough {
		color: var(--ink-soft);
	}

	.note {
		max-width: 48rem;
	}

	.list {
		display: grid;
		gap: 8px;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.activity li {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		gap: 2px 16px;
		padding: 10px 0;
		border-bottom: 1px solid var(--line);
	}

	.nowrap {
		white-space: nowrap;
	}
</style>
