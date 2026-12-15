<!--
	Estimated cost by month, stacked by kind (hosting, certificates and domains, storage, traffic),
	with the same figures as a table under it. Plain SVG sized to its box. Hover, tap or the arrow
	keys show one month's split.
-->
<script lang="ts">
	import { fmtMonth, fmtUsd } from './units.ts';

	interface Split {
		hosting: number;
		domains: number;
		storage: number;
		traffic: number;
		total: number;
	}

	interface Props {
		months: { month: string; cost: Split; partial?: boolean }[];
		/** Read as "Cost by month" by a screen reader; the table carries the figures. */
		label?: string;
		/** The kinds to show; each keeps its colour whichever are left out. */
		kinds?: readonly ('hosting' | 'domains' | 'storage' | 'traffic')[];
	}

	let { months, label = 'Estimated cost by month', kinds = ['hosting', 'domains', 'storage', 'traffic'] }: Props = $props();

	const ALL = [
		{ key: 'hosting', name: 'Hosting', color: 'var(--series-1)' },
		{ key: 'domains', name: 'Certificates and domains', color: 'var(--series-2)' },
		{ key: 'storage', name: 'Storage', color: 'var(--series-3)' },
		{ key: 'traffic', name: 'Traffic', color: 'var(--series-4)' }
	] as const;
	const SERIES = $derived(ALL.filter((s) => kinds.includes(s.key)));

	let width = $state(640);
	const height = 220;
	const pad = { top: 12, right: 8, bottom: 28, left: 48 };
	let active = $state<number | null>(null);

	const max = $derived(Math.max(1, ...months.map((m) => m.cost.total)));
	/** A clean top for the axis: 1, 2 or 5 times a power of ten. */
	const top = $derived.by(() => {
		const raw = max / 4;
		const p = 10 ** Math.floor(Math.log10(raw));
		const step = [1, 2, 5, 10].map((k) => k * p).find((s) => s >= raw) ?? raw;
		return { step, top: Math.ceil(max / step) * step };
	});
	const ticks = $derived(Array.from({ length: Math.round(top.top / top.step) + 1 }, (_, i) => i * top.step));
	const plotW = $derived(Math.max(10, width - pad.left - pad.right));
	const plotH = height - pad.top - pad.bottom;
	const slot = $derived(plotW / Math.max(1, months.length));
	const barW = $derived(Math.min(24, slot * 0.6));
	const y = (v: number) => pad.top + plotH - (v / top.top) * plotH;

	/** Each segment from the baseline up, a 2px gap between, the top one rounded. */
	const columns = $derived(
		months.map((m, i) => {
			const x = pad.left + i * slot + (slot - barW) / 2;
			let base = 0;
			const parts = SERIES.map((s) => {
				const v = m.cost[s.key];
				const seg = { key: s.key, color: s.color, v, y0: y(base), y1: y(base + v) };
				base += v;
				return seg;
			}).filter((p) => p.y0 - p.y1 > 0.5);
			return { m, i, x, parts };
		})
	);

	function segPath(x: number, y0: number, y1: number, w: number, roundTop: boolean, gapBelow: boolean): string {
		const bottom = y0 - (gapBelow ? 2 : 0);
		const h = bottom - y1;
		if (h <= 0) return '';
		const r = roundTop ? Math.min(4, h, w / 2) : 0;
		return `M${x},${bottom} V${y1 + r} Q${x},${y1} ${x + r},${y1} H${x + w - r} Q${x + w},${y1} ${x + w},${y1 + r} V${bottom} Z`;
	}

	/** Every other month's label on a narrow chart, so they never collide. */
	const labelEvery = $derived(slot < 34 ? 2 : 1);

	function onKey(event: KeyboardEvent) {
		if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
		event.preventDefault();
		const last = months.length - 1;
		const at = active ?? last;
		active = event.key === 'ArrowLeft' ? Math.max(0, at - 1) : Math.min(last, at + 1);
	}

	function valueText(i: number): string {
		const m = months[i];
		return m ? `${fmtMonth(m.month)}${m.partial ? ' so far' : ''}: ${fmtUsd(m.cost.total)} in all` : '';
	}

	const shown = $derived(active === null ? null : columns[active]);
	const fmtAxis = (v: number) => (v >= 1000 ? `$${(v / 1000).toLocaleString('en-US')}K` : `$${v.toLocaleString('en-US')}`);
</script>

<div class="viz stack" style="--gap: 12px">
	<ul class="legend" aria-hidden="true">
		{#each SERIES as s (s.key)}
			<li><span class="swatch" style="background: {s.color}"></span>{s.name}</li>
		{/each}
	</ul>

	<div class="plot" bind:clientWidth={width}>
		<svg
			{width}
			{height}
			role="slider"
			aria-label="{label}: choose a month with the left and right arrow keys. The figures are also in the table below."
			aria-valuemin={0}
			aria-valuemax={Math.max(0, months.length - 1)}
			aria-valuenow={active ?? months.length - 1}
			aria-valuetext={valueText(active ?? months.length - 1)}
			tabindex="0"
			onkeydown={onKey}
			onfocus={() => (active ??= months.length - 1)}
			onblur={() => (active = null)}
			onpointerleave={() => (active = null)}
		>
			{#each ticks as t (t)}
				<line class="grid" x1={pad.left} x2={width - pad.right} y1={y(t)} y2={y(t)} />
				<text class="tick" x={pad.left - 6} y={y(t)} dy="0.32em" text-anchor="end">{fmtAxis(t)}</text>
			{/each}
			{#each columns as col (col.m.month)}
				<g class={{ dim: active !== null && active !== col.i }}>
					{#each col.parts as p, j (p.key)}
						<path d={segPath(col.x, p.y0, p.y1, barW, j === col.parts.length - 1, j > 0)} fill={p.color} />
					{/each}
				</g>
				{#if col.i % labelEvery === (months.length - 1) % labelEvery}
					<text class="tick" x={col.x + barW / 2} y={height - 8} text-anchor="middle">{fmtMonth(col.m.month, true)}</text>
				{/if}
				<rect
					class="hit"
					x={pad.left + col.i * slot}
					y={pad.top}
					width={slot}
					height={plotH}
					role="presentation"
					onpointerenter={() => (active = col.i)}
					onpointerdown={() => (active = col.i)}
				/>
			{/each}
		</svg>
		{#if shown}
			<div class="tip" style="left: {Math.min(Math.max(shown.x + barW / 2, 90), width - 90)}px" aria-live="polite">
				<strong>{fmtMonth(shown.m.month)}{shown.m.partial ? ' so far' : ''}</strong>
				{#each SERIES as s (s.key)}
					<span class="row-tip"><span class="swatch" style="background: {s.color}"></span>{s.name}<b>{fmtUsd(shown.m.cost[s.key])}</b></span>
				{/each}
				<span class="row-tip total">Total<b>{fmtUsd(shown.m.cost.total)}</b></span>
			</div>
		{/if}
	</div>

	<details>
		<summary>The figures as a table</summary>
		<div class="table-wrap">
			<table class="table">
				<caption class="sr-only">{label}</caption>
				<thead>
					<tr>
						<th scope="col">Month</th>
						{#each SERIES as s (s.key)}<th scope="col" class="num">{s.name}</th>{/each}
						<th scope="col" class="num">Total</th>
					</tr>
				</thead>
				<tbody>
					{#each months as m (m.month)}
						<tr>
							<th scope="row">{fmtMonth(m.month)}{m.partial ? ' (so far)' : ''}</th>
							{#each SERIES as s (s.key)}<td class="num">{fmtUsd(m.cost[s.key])}</td>{/each}
							<td class="num"><strong>{fmtUsd(m.cost.total)}</strong></td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</details>
</div>

<style>
	.viz {
		--series-1: #257de0;
		--series-2: #f47230;
		--series-3: #00b894;
		--series-4: #f2a600;
	}

	@media (prefers-color-scheme: dark) {
		.viz {
			--series-1: #338ced;
			--series-2: #e76624;
			--series-3: #00a888;
			--series-4: #d28e05;
		}
	}

	.legend {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 16px;
		margin: 0;
		padding: 0;
		list-style: none;
		font-size: 0.875rem;
		color: var(--ink-soft);
	}

	.legend li,
	.row-tip {
		display: inline-flex;
		align-items: center;
		gap: 6px;
	}

	.swatch {
		width: 10px;
		height: 10px;
		border-radius: 3px;
		flex: none;
	}

	.plot {
		position: relative;
		width: 100%;
	}

	svg {
		display: block;
		overflow: visible;
	}

	.grid {
		stroke: var(--line);
		stroke-width: 1;
	}

	.tick {
		fill: var(--ink-soft);
		font-size: 12px;
		font-variant-numeric: tabular-nums;
	}

	.dim {
		opacity: 0.35;
	}

	.hit {
		fill: transparent;
		cursor: default;
	}

	.tip {
		position: absolute;
		top: 0;
		transform: translateX(-50%);
		display: grid;
		gap: 2px;
		min-width: 170px;
		padding: 8px 10px;
		border: 1px solid var(--line);
		border-radius: 10px;
		background: var(--surface);
		font-size: 0.8rem;
		pointer-events: none;
	}

	.row-tip b {
		margin-left: auto;
		padding-left: 12px;
		font-variant-numeric: tabular-nums;
	}

	.row-tip.total {
		border-top: 1px solid var(--line);
		padding-top: 2px;
	}

	summary {
		min-height: 44px;
		display: flex;
		align-items: center;
		cursor: pointer;
		color: var(--accent-strong);
		font-weight: 600;
	}

	.num {
		text-align: right;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
</style>
