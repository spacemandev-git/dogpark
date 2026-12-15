<!--
	One community's usage and what it adds to the bill: the figures now, the last 30 days, and 12
	months of cost. Its data comes from `loadCommunityReport` (src/lib/server/platform/dashboard.ts).
	Counts only. Without `report.cost` (a self-hosted install) no money is shown.
-->
<script lang="ts">
	import type { CommunityReportData } from '#lib/server/platform/dashboard.ts';
	import CostChart from './CostChart.svelte';
	import DailyBars from './DailyBars.svelte';
	import { fmtBytes, fmtCount, fmtDay, fmtMonth, fmtUsd } from './units.ts';

	let { report }: { report: CommunityReportData } = $props();

	const f = $derived(report.figures);
	const storageShare = $derived(f.storageLimit ? Math.round((f.storageBytes / f.storageLimit) * 100) : null);
	const tiles = $derived([
		{ label: 'Members', value: fmtCount(f.members) },
		{ label: 'Groups', value: fmtCount(f.groups) },
		{ label: 'Active, 30 days', value: fmtCount(f.active30) },
		{ label: 'New accounts, 30 days', value: fmtCount(f.newAccounts30) },
		{ label: 'Posts and comments, 30 days', value: fmtCount(f.posts30) },
		{ label: 'Channel messages, 30 days', value: fmtCount(f.messages30) },
		{ label: 'Events made, 30 days', value: fmtCount(f.events30) },
		{
			label: 'Media stored',
			value: fmtBytes(f.storageBytes),
			note: storageShare !== null && f.storageLimit ? `${storageShare}% of its limit` : 'No limit'
		},
		{ label: 'Media sent this month', value: fmtBytes(f.sentMonth) }
	]);
	const costed = $derived(report.months.filter((m) => m.cost !== null).map((m, i, all) => ({ month: m.month, cost: m.cost!, partial: i === all.length - 1 })));
</script>

<section class="stack report" aria-labelledby="report-{report.id}">
	<div class="stack" style="--gap: 4px">
		<h2 id="report-{report.id}">Usage and cost</h2>
		<p class="muted small">
			{#if report.countedSince}
				Counted daily since {fmtDay(report.countedSince)}. Last activity {fmtDay(f.lastActive)}.
			{:else}
				Nothing counted yet: the counts start within the hour.
			{/if}
		</p>
	</div>

	{#if report.cost}
		<div class="panel stack" style="--gap: 8px">
			<p><span class="muted">What {report.name} adds this month so far</span> <strong class="big">{fmtUsd(report.cost.total)}</strong></p>
			<p class="muted small">
				Storage {fmtUsd(report.cost.storage)} · traffic {fmtUsd(report.cost.traffic)} · its domain and wildcard {fmtUsd(report.cost.domains)}
				({fmtCount(f.hostnames)} certificate{f.hostnames === 1 ? '' : 's'}, {fmtCount(f.wildcards)} wildcard{f.wildcards === 1 ? '' : 's'}).
				Shared hosting is not split over communities. An estimate from our own counts; Fly's invoice is what is charged.
			</p>
		</div>
	{/if}

	<ul class="tiles">
		{#each tiles as t (t.label)}
			<li class="panel">
				<span class="muted small">{t.label}</span>
				<strong>{t.value}</strong>
				{#if t.note}<span class="muted small">{t.note}</span>{/if}
			</li>
		{/each}
	</ul>

	<div class="stack" style="--gap: 8px">
		<h3>The last 30 days</h3>
		<div class="trends">
			<div class="panel"><DailyBars title="People active each day" days={report.days.map((d) => ({ day: d.day, value: d.active }))} format={fmtCount} summary="average" /></div>
			<div class="panel"><DailyBars title="New accounts" days={report.days.map((d) => ({ day: d.day, value: d.newAccounts }))} format={fmtCount} /></div>
			<div class="panel"><DailyBars title="Posts and comments" days={report.days.map((d) => ({ day: d.day, value: d.posts }))} format={fmtCount} /></div>
			<div class="panel"><DailyBars title="Media sent" days={report.days.map((d) => ({ day: d.day, value: d.sentBytes }))} format={fmtBytes} /></div>
		</div>
	</div>

	<div class="stack" style="--gap: 8px">
		<h3>Twelve months</h3>
		{#if costed.length > 0}
			<div class="panel">
				<CostChart months={costed} kinds={['domains', 'storage', 'traffic']} label="What {report.name} added each month" />
			</div>
		{/if}
		<div class="table-wrap">
			<table class="table">
				<caption class="sr-only">{report.name} by month</caption>
				<thead>
					<tr>
						<th scope="col">Month</th>
						<th scope="col" class="num">Media stored, average</th>
						<th scope="col" class="num">Media sent</th>
						{#if report.cost}<th scope="col" class="num">Its cost</th>{/if}
					</tr>
				</thead>
				<tbody>
					{#each report.months.filter((m) => m.days > 0) as m (m.month)}
						<tr>
							<th scope="row">{fmtMonth(m.month)}</th>
							<td class="num">{fmtBytes(m.storageBytes)}</td>
							<td class="num">{fmtBytes(m.sentBytes)}</td>
							{#if m.cost}<td class="num">{fmtUsd(m.cost.total)}</td>{/if}
						</tr>
					{:else}
						<tr><td colspan="4" class="muted">No months counted yet.</td></tr>
					{/each}
				</tbody>
			</table>
		</div>
	</div>
</section>

<style>
	.big {
		font-size: 1.5rem;
		font-variant-numeric: tabular-nums;
	}

	.tiles {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(10rem, 1fr));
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
		font-size: 1.35rem;
		font-variant-numeric: tabular-nums;
	}

	.trends {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(14rem, 100%), 1fr));
		gap: 12px;
	}

	.num {
		text-align: right;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
</style>
