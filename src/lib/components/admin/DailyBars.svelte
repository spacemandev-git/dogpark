<!--
	One measure over the last 30 days as small columns, with its total and peak in words. The
	figures are in the report's table; this is the shape of them.
-->
<script lang="ts">
	interface Props {
		title: string;
		days: { day: string; value: number }[];
		format: (value: number) => string;
		/** How the headline sums the days: added up (a flow) or the average day (a level). */
		summary?: 'total' | 'average';
	}

	let { title, days, format, summary = 'total' }: Props = $props();

	let width = $state(280);
	const height = 64;
	const max = $derived(Math.max(0, ...days.map((d) => d.value)));
	const slot = $derived(width / Math.max(1, days.length));
	const barW = $derived(Math.max(2, Math.min(12, slot - 2)));
	const sum = $derived(days.reduce((n, d) => n + d.value, 0));
	const headline = $derived(summary === 'total' ? sum : Math.round(sum / Math.max(1, days.length)));
	const peak = $derived(days.reduce<{ day: string; value: number } | null>((best, d) => (!best || d.value > best.value ? d : best), null));

	function bar(value: number): { y: number; h: number } {
		if (max <= 0 || value <= 0) return { y: height - 1, h: 1 };
		const h = Math.max(2, (value / max) * (height - 4));
		return { y: height - h, h };
	}
</script>

<figure class="daily">
	<figcaption>
		<span class="muted small">{title}</span>
		<strong>{format(headline)}{summary === 'average' ? ' a day on average' : ''}</strong>
	</figcaption>
	<div class="plot" bind:clientWidth={width}>
		<svg {width} {height} aria-hidden="true">
			<line x1="0" x2={width} y1={height - 0.5} y2={height - 0.5} class="base" />
			{#each days as d, i (d.day)}
				{@const b = bar(d.value)}
				<rect x={i * slot + (slot - barW) / 2} y={b.y} width={barW} height={b.h} rx={Math.min(2, barW / 2)} class={{ empty: d.value <= 0 }}>
					<title>{d.day}: {format(d.value)}</title>
				</rect>
			{/each}
		</svg>
	</div>
	<p class="muted small">
		{#if peak && peak.value > 0}Highest {format(peak.value)} on {peak.day}{:else}Nothing in 30 days{/if}
	</p>
</figure>

<style>
	.daily {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 6px;
		min-width: 0;
		margin: 0;
		--bar: #257de0;
	}

	@media (prefers-color-scheme: dark) {
		.daily {
			--bar: #338ced;
		}
	}

	figcaption {
		display: grid;
		gap: 2px;
	}

	figcaption strong {
		font-size: 1.25rem;
		font-variant-numeric: tabular-nums;
	}

	/* The SVG takes its width from the box, never the other way round. */
	.plot {
		min-width: 0;
		overflow: hidden;
	}

	svg {
		display: block;
	}

	rect {
		fill: var(--bar);
	}

	rect.empty {
		fill: var(--line);
	}

	.base {
		stroke: var(--line);
	}
</style>
