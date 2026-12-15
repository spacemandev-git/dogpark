<!-- Previous / next links and where you are in a paged list. Plain links, so no JS is needed. -->
<script lang="ts">
	interface Props {
		page: number;
		pages: number;
		total: number;
		noun?: string;
		prevHref: string | null;
		nextHref: string | null;
	}

	let { page, pages, total, noun = 'results', prevHref, nextHref }: Props = $props();
</script>

<nav class="row pager" aria-label="Pages">
	<span class="muted">{total.toLocaleString('en-US')} {noun} · page {page} of {pages}</span>
	{#if prevHref}<a class="btn ghost" href={prevHref} rel="prev">Previous</a>{/if}
	{#if nextHref}<a class="btn ghost" href={nextHref} rel="next">Next</a>{/if}
</nav>

<style>
	.pager {
		justify-content: space-between;
	}
</style>
