<!--
  A community's usage against its limits. Limits with no number say so and draw no bar. From the
  warning share (80%) a bar turns amber with a sentence; a full one says plainly that nothing is
  lost and only new things stop.
-->
<script lang="ts">
	import type { LimitName, Limits, Usage } from '@dogpark/communities';
	import { bytes, limitText } from '../limits.ts';

	let { limits, usage, warningRatio }: { limits: Limits; usage: Usage; warningRatio: number } = $props();

	type Row = { name: LimitName; label: string; used: number; limit: number | null; show: (n: number) => string; full: string };

	const rows: Row[] = $derived([
		{
			name: 'storageBytes',
			label: 'Photos, video and files',
			used: usage.storageBytes,
			limit: limits.storageBytes,
			show: bytes,
			full: 'Storage is full. Nothing is lost and everything stays visible; only new uploads wait until there is room. Ask Dog Park for more.'
		},
		{
			name: 'members',
			label: 'Members',
			used: usage.members,
			limit: limits.members,
			show: (n) => n.toLocaleString('en-US'),
			full: 'No one new can join until there is room. Everyone already in keeps everything. Ask Dog Park for more.'
		},
		{
			name: 'groups',
			label: 'Groups',
			used: usage.groups,
			limit: limits.groups,
			show: (n) => n.toLocaleString('en-US'),
			full: 'No new group can start until there is room. Every group already here keeps going. Ask Dog Park for more.'
		}
	]);
</script>

<ul class="usage">
	{#each rows as row (row.name)}
		{@const share = row.limit ? Math.min(1, row.used / row.limit) : 0}
		{@const state = row.limit === null ? 'none' : row.used >= row.limit ? 'full' : share >= warningRatio ? 'warn' : 'ok'}
		<li class={state}>
			<div class="top">
				<strong>{row.label}</strong>
				<span>{row.limit !== null ? `${row.show(row.used)} of ${row.show(row.limit)}` : `${row.show(row.used)}, no limit`}</span>
			</div>
			{#if row.limit !== null}
				<div
					class="bar"
					role="meter"
					aria-label={row.label}
					aria-valuemin={0}
					aria-valuemax={row.limit}
					aria-valuenow={Math.min(row.used, row.limit)}
					aria-valuetext="{row.show(row.used)} of {row.show(row.limit)}"
				>
					<span style:width="{share * 100}%"></span>
				</div>
			{/if}
			{#if state === 'full'}
				<p class="note">{row.full}</p>
			{:else if state === 'warn'}
				<p class="note">{Math.round(share * 100)}% used. Nothing changes until it is full; then only new {row.name === 'storageBytes' ? 'uploads stop' : row.name === 'members' ? 'joins stop' : 'groups stop'}.</p>
			{/if}
		</li>
	{/each}
	<li class="none">
		<div class="top">
			<strong>Largest single upload</strong>
			<span>{limitText('uploadBytes', limits.uploadBytes)}</span>
		</div>
	</li>
</ul>

<style>
	.usage {
		display: flex;
		flex-direction: column;
		gap: 10px;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	li {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 14px 16px;
		border: 1px solid var(--line);
		border-radius: var(--radius);
	}

	.top {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		gap: 4px 16px;
	}

	.bar {
		height: 10px;
		overflow: hidden;
		border-radius: 999px;
		background: var(--surface-alt);
	}

	.bar span {
		display: block;
		height: 100%;
		border-radius: 999px;
		background: var(--accent-strong);
	}

	.warn {
		background: var(--warn-soft);
		border-color: transparent;
	}

	.warn .bar span {
		background: var(--warn);
	}

	.full {
		background: var(--danger-soft);
		border-color: transparent;
	}

	.full .bar span {
		background: var(--danger);
	}

	.note {
		font-size: 0.925rem;
	}
</style>
